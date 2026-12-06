/**
 * W05.2 — 按内容 digest 共享的 GLB 实例池。
 *
 * 一个 City 里可能有两架引用同一 GLB 的飞机：几何/纹理只应解析、上传一次，
 * 但每架飞机必须有自己的材质实例——否则「把这架改成红色」会连同另一架一起变色。
 * Three.js 的 `scene.clone(true)` 恰好只复制 Object3D，几何与材质仍共享，所以这里
 * 在 clone 之后逐个材质 `clone()`（纹理保持共享，纹理是不可变资源），并由实例
 * lease 计数决定何时 dispose 缓存条目。
 *
 * 失败加载会释放自己的半成品；`Scene.remove()` 不等于资源释放，释放权只在这里。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { inspectGlbBytes, type CityProjectAssetCatalogV1, type ModelAssetRefV1 } from "@oh-agent/city-sdk";

type LoadedGltf = Awaited<ReturnType<GLTFLoader["loadAsync"]>>;
type GltfParser = (buffer: ArrayBuffer) => Promise<LoadedGltf>;

export type GltfInstance = Readonly<{
  root: THREE.Group;
  materials: readonly THREE.Material[];
  release(): void;
}>;

export type GltfPoolStats = Readonly<{
  cachedAssets: number;
  activeLeases: number;
  pendingLoads: number;
  loadedAssets: number;
}>;

type Entry = {
  gltf: LoadedGltf;
  refs: number;
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
  textures: THREE.Texture[];
  disposed: boolean;
};

const sha256 = async (bytes: Uint8Array): Promise<string> => {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return `sha256:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
};

function resourcesOf(root: THREE.Object3D): Pick<Entry, "geometries" | "materials" | "textures"> {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const list = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of list) {
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    }
  });
  return { geometries: [...geometries], materials: [...materials], textures: [...textures] };
}

/** 每实例复制材质、共享纹理；返回的数组由实例 lease 负责 dispose。 */
function cloneInstanceMaterials(root: THREE.Object3D): THREE.Material[] {
  const clones: THREE.Material[] = [];
  root.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (!mesh.material) return;
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map(material => { const clone = material.clone(); clones.push(clone); return clone; })
      : (() => { const clone = mesh.material.clone(); clones.push(clone); return clone; })();
  });
  return clones;
}

function disposeEntry(entry: Entry): void {
  if (entry.disposed) return;
  entry.disposed = true;
  for (const texture of entry.textures) texture.dispose();
  for (const material of entry.materials) material.dispose();
  for (const geometry of entry.geometries) geometry.dispose();
}

/**
 * 内容寻址的 GLB 缓存。`catalog + files` 来自项目资产快照；调用方只能传已校验的
 * `ModelAssetRefV1`，本类会再做字节长度、GLB 头和 SHA-256 三重校验——Host 校验
 * 与渲染器读到的必须是同一份字节。
 */
export class GltfAssetPool {
  private readonly catalog: CityProjectAssetCatalogV1;
  private readonly files: ReadonlyMap<string, Uint8Array>;
  private readonly parse: GltfParser;
  private readonly entries = new Map<string, Entry>();
  private readonly loading = new Map<string, Promise<Entry>>();
  private leases = 0;
  private loadedAssets = 0;
  private disposed = false;

  constructor(catalog: CityProjectAssetCatalogV1, files: ReadonlyMap<string, Uint8Array>, parse?: GltfParser) {
    this.catalog = catalog;
    this.files = files;
    this.parse = parse ?? (buffer => new GLTFLoader().parseAsync(buffer, ""));
  }

  private entryFor(ref: ModelAssetRefV1): { entry: Readonly<{ relativePath: string; bytes: Uint8Array }> } | { error: string } {
    const entry = this.catalog.entries.find(item => item.assetId === ref.assetId && item.sha256 === ref.digest);
    if (!entry) return { error: "creator_scene_asset_ref_invalid" };
    const bytes = this.files.get(entry.relativePath);
    if (!bytes || bytes.length !== entry.byteLength || !inspectGlbBytes(bytes).ok) return { error: "creator_scene_asset_ref_invalid" };
    return { entry: { relativePath: entry.relativePath, bytes } };
  }

  private async load(ref: ModelAssetRefV1): Promise<Entry> {
    const resolved = this.entryFor(ref);
    if ("error" in resolved) throw new Error(resolved.error);
    const actual = await sha256(resolved.entry.bytes);
    if (actual !== ref.digest) throw new Error("creator_scene_asset_ref_invalid");
    const buffer = resolved.entry.bytes.buffer.slice(
      resolved.entry.bytes.byteOffset, resolved.entry.bytes.byteOffset + resolved.entry.bytes.byteLength,
    ) as ArrayBuffer;
    const gltf = await this.parse(buffer);
    const entry: Entry = { gltf, refs: 0, disposed: false, ...resourcesOf(gltf.scene) };
    this.loadedAssets += 1;
    return entry;
  }

  /** 取一个实例 lease；同一 digest 的第一个调用解析，其余等待同一个 Promise。 */
  async acquire(ref: ModelAssetRefV1): Promise<GltfInstance> {
    if (this.disposed) throw new Error("scene_asset_pool_disposed");
    // A cached digest must not authorize a different asset ID in the catalog.
    // Check every request, including those joining an in-flight load.
    const resolved = this.entryFor(ref);
    if ("error" in resolved) throw new Error(resolved.error);
    let entry = this.entries.get(ref.digest);
    if (!entry) {
      let pending = this.loading.get(ref.digest);
      if (!pending) {
        pending = this.load(ref);
        this.loading.set(ref.digest, pending);
      }
      try {
        entry = await pending;
      } catch (error) {
        this.loading.delete(ref.digest);
        throw error;
      }
      this.loading.delete(ref.digest);
      if (this.disposed) {
        disposeEntry(entry);
        throw new Error("scene_asset_pool_disposed");
      }
      this.entries.set(ref.digest, entry);
    }
    entry.refs += 1;
    this.leases += 1;
    const root = entry.gltf.scene.clone(true) as THREE.Group;
    const materials = cloneInstanceMaterials(root);
    let released = false;
    return Object.freeze({
      root,
      materials,
      release: () => {
        if (released) return;
        released = true;
        for (const material of materials) material.dispose();
        entry!.refs -= 1;
        this.leases -= 1;
        if (entry!.refs === 0) {
          disposeEntry(entry!);
          this.entries.delete(ref.digest);
        }
      },
    });
  }

  stats(): GltfPoolStats {
    return Object.freeze({
      cachedAssets: this.entries.size,
      activeLeases: this.leases,
      pendingLoads: this.loading.size,
      loadedAssets: this.loadedAssets,
    });
  }

  /** Scope 结束时释放所有缓存；仍被持有的 lease 之后 release 也保持幂等。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.entries.values()) disposeEntry(entry);
    this.entries.clear();
  }
}
