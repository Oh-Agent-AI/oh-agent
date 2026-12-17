/**
 * RUN-05 W5-C（C5-05 第 4/6 条）：入口模型的共享实例池。
 *
 * 同一个安装包的同一个资产会被多个入口同时用（每城区一台车、三台机甲、怪兽），
 * 所以：**字节只解析一次，实例各自独立**。实例的材质逐个 clone（否则「把这台改色」
 * 会连带另一台），几何与贴图共享；引用计数归零才 dispose 模板——`scene.remove()`
 * 不等于释放，显存回收只在这里。
 *
 * 为什么不复用 `GltfAssetPool`（`engine/world/gltfAssetPool.ts` → `@oh-agent/asset-runtime`）：
 * 那个池的输入是 `ModelAssetRefV1` + `CityProjectAssetCatalogV1`，并且它的 `ContentKind`
 * 词表里没有「安装态入口模型」这一档；硬塞进去等于在类型上说这是一份 creator/project
 * 资产。本池的键是安装作用域四元组 `(installationId, buildId, assetId, sha256)`
 * （W5-B 的建议），未来若 SDK 扩了 `ContentKind`，两者可以合并——但现在不是。
 */
import * as THREE from "three";
import type { EntryModelModelV1 } from "./entryModelLoader";

/** 共享缓存键：同一安装、同一 build、同一资产、同一摘要才是同一份字节。 */
export type EntryModelAssetKey = Readonly<{
  installationId: string;
  buildId: string;
  assetId: string;
  sha256: string;
}>;

/** 模板的量化信息：fit 只需要最长边与脚底高度，不把包围盒当契约传出去。 */
export type EntryModelMetrics = Readonly<{
  maxDimension: number;
  minY: number;
  size: Readonly<{ x: number; y: number; z: number }>;
}>;

/** 一个实例在世界里的摆放（相对插槽原点，插槽负责名字与总位姿）。 */
export type EntryModelPlacement = Readonly<{
  scale: number;
  position: readonly [number, number, number];
  rotationY?: number;
}>;

export type EntryModelInstance = Readonly<{ root: THREE.Group; release(): void }>;

export type EntryModelPoolStats = Readonly<{
  cachedAssets: number;
  activeInstances: number;
  parses: number;
}>;

export type EntryModelTemplateLoader = (key: EntryModelAssetKey) => Promise<EntryModelModelV1>;

type Entry = {
  model: EntryModelModelV1;
  metrics: EntryModelMetrics;
  refs: number;
  disposed: boolean;
};

/** 键的稳定字符串形：四段都参与，缺一段就是不同的资产（也直接拒绝）。 */
export function entryModelKeyId(key: EntryModelAssetKey): string {
  const parts = [key.installationId, key.buildId, key.assetId, key.sha256];
  if (parts.some(part => typeof part !== "string" || part.length === 0)) throw new Error("entry_model_key_invalid");
  return parts.join("\u0000");
}

function metricsOf(root: THREE.Object3D): EntryModelMetrics {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty() || !Number.isFinite(box.min.y) || !Number.isFinite(box.max.y)) throw new Error("entry_model_geometry_invalid");
  const size = box.getSize(new THREE.Vector3());
  const maxDimension = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(maxDimension) || maxDimension <= 0) throw new Error("entry_model_geometry_invalid");
  return { maxDimension, minY: box.min.y, size: { x: size.x, y: size.y, z: size.z } };
}

/** 每实例复制材质、共享几何与贴图；返回的材质由实例释放时 dispose。 */
function cloneInstanceMaterials(root: THREE.Object3D): THREE.Material[] {
  const clones: THREE.Material[] = [];
  const cloneOne = (material: THREE.Material): THREE.Material => {
    const clone = material.clone();
    clones.push(clone);
    return clone;
  };
  root.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (!mesh.material) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(cloneOne) : cloneOne(mesh.material);
  });
  return clones;
}

export class EntryModelInstancePoolV1 {
  private readonly entries = new Map<string, Entry>();
  private readonly loading = new Map<string, Promise<Entry>>();
  private activeInstances = 0;
  private parses = 0;
  private disposed = false;

  private readonly loadTemplate: EntryModelTemplateLoader;

  constructor(loadTemplate: EntryModelTemplateLoader) {
    this.loadTemplate = loadTemplate;
  }

  private async entryFor(id: string, key: EntryModelAssetKey): Promise<Entry> {
    const cached = this.entries.get(id);
    if (cached && !cached.disposed) return cached;
    let pending = this.loading.get(id);
    if (!pending) {
      this.parses += 1;
      pending = (async () => {
        const model = await this.loadTemplate(key);
        return { model, metrics: metricsOf(model.root), refs: 0, disposed: false } satisfies Entry;
      })();
      this.loading.set(id, pending);
    }
    try {
      const entry = await pending;
      if (this.disposed) {
        if (!entry.disposed) { entry.disposed = true; entry.model.dispose(); }
        throw new Error("entry_model_pool_disposed");
      }
      this.entries.set(id, entry);
      return entry;
    } catch (error) {
      // 失败不缓存：下一次点击要能重试（与 GltfAssetPool 的失败释放同一条纪律）。
      this.loading.delete(id);
      throw error;
    } finally {
      this.loading.delete(id);
    }
  }

  /**
   * 取一个实例。`plan` 拿到模板度量后给出 N 份摆放——fit 与「三台机甲并排」都在那里，
   * 池只管共享与释放，不猜尺寸。
   */
  async acquire(
    key: EntryModelAssetKey, plan: (metrics: EntryModelMetrics) => readonly EntryModelPlacement[],
  ): Promise<EntryModelInstance> {
    if (this.disposed) throw new Error("entry_model_pool_disposed");
    const id = entryModelKeyId(key);
    const entry = await this.entryFor(id, key);
    const placements = plan(entry.metrics);
    if (placements.length === 0) throw new Error("entry_model_placement_invalid");
    // 摆放先全量校验，再动引用计数：半路抛错不能留下一个「已租用但没实例」的计数。
    if (placements.some(placement => !Number.isFinite(placement.scale) || placement.scale <= 0)) {
      throw new Error("entry_model_placement_invalid");
    }
    entry.refs += 1;
    this.activeInstances += 1;
    const root = new THREE.Group();
    const materials: THREE.Material[] = [];
    for (const placement of placements) {
      const clone = entry.model.root.clone(true);
      materials.push(...cloneInstanceMaterials(clone));
      clone.scale.setScalar(placement.scale);
      clone.position.set(placement.position[0], placement.position[1], placement.position[2]);
      if (placement.rotationY !== undefined) clone.rotation.y = placement.rotationY;
      root.add(clone);
    }
    let released = false;
    return Object.freeze({
      root,
      release: () => {
        if (released) return;
        released = true;
        for (const material of materials) material.dispose();
        this.activeInstances -= 1;
        entry.refs -= 1;
        if (entry.refs <= 0 && !entry.disposed) {
          entry.disposed = true;
          entry.model.dispose();
          this.entries.delete(id);
        }
      },
    });
  }

  stats(): EntryModelPoolStats {
    return Object.freeze({ cachedAssets: this.entries.size, activeInstances: this.activeInstances, parses: this.parses });
  }

  /** 场景整体销毁（换城/退出）时回收；仍被持有的实例之后 release 保持幂等。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.entries.values()) {
      if (entry.disposed) continue;
      entry.disposed = true;
      entry.model.dispose();
    }
    this.entries.clear();
  }
}
