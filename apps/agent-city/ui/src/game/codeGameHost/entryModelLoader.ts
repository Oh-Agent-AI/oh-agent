/**
 * RUN-05 W5-B：安装态入口模型的「解析得出」这一半。
 *
 * 输入是已经取回并复核过的 GLB 字节（`installedGameAssets.ts` 负责取字节与摘要），
 * 输出是一个 `THREE.Group` + 一个 dispose。**不摆位、不 fit、不起拾取名**——那些是
 * W5-C 的 `EntryModelPort` / `replacePlayableEntry`（C5-05）：本文件只回答
 * 「这份字节是不是一个能用的模型」。
 *
 * 为什么用 `GLTFLoader` 而不是自己解 GLB：仓内已有同一形态
 * （`game/activity/creatorSceneModels.ts:16-28` 的 `ohcityasset` + `GLTFLoader`），
 * 第二个解析器就是第二份预算与第二套兼容性（SPEC §10）。解析前的结构复核用
 * `inspectGlbBytes`（city-sdk）——它给出可解释的失败，而不是让 loader 抛个字符串。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { inspectGlbBytes } from "@oh-agent/city-sdk";
import {
  entryModelAsset, installAssetsOf, readInstalledAssetBytes,
  type InstallAssetRangeReaderV1,
} from "./installedGameAssets";

/** 解析产物：`root` 是可供引擎摆放/替换的空壳组，释放权在 `dispose`。 */
export type EntryModelModelV1 = Readonly<{ root: THREE.Group; dispose(): void }>;

/** 注入点：测试用它替换 GLTFLoader（坏 GLB 的「结构合法但 loader 失败」路径）。 */
export type EntryModelParserV1 = (buffer: ArrayBuffer) => Promise<THREE.Object3D>;

/**
 * 释放一棵模型树的 GPU 资源。`scene.remove()` 不等于释放（`gltfAssetPool.ts` 的既有
 * 教训）：几何/材质/贴图必须逐个 dispose，否则卸载后显存不回收（I5-05 的资源侧）。
 */
export function disposeEntryModel(root: THREE.Object3D): void {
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
  textures.forEach(texture => texture.dispose());
  materials.forEach(material => material.dispose());
  geometries.forEach(geometry => geometry.dispose());
}

/**
 * 字节 → 模型。两级失败分开报，因为它们的处置不同：
 * - `entry_model_glb_invalid`：容器/JSON 结构就不对（截断、坏 magic、非 GLB），换台机器也一样；
 * - `entry_model_parse_failed`：结构过得了 `inspectGlbBytes`，但 GLTFLoader 解不出来
 *   （缺扩展、引用了不存在的 buffer 等）。
 */
export async function parseEntryModelGlb(bytes: Uint8Array, parse?: EntryModelParserV1): Promise<EntryModelModelV1> {
  if (!inspectGlbBytes(bytes).ok) throw new Error("entry_model_glb_invalid");
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let parsed: THREE.Object3D;
  try {
    parsed = parse ? await parse(buffer) : (await new GLTFLoader().parseAsync(buffer, "")).scene;
  } catch {
    throw new Error("entry_model_parse_failed");
  }
  const root = new THREE.Group();
  // 名字故意留空：F5-07 的拾取名契约（city-playable-car:<district> / city-playable-plane /
  // city-playable-mecha / city-monster:<shape>）由引擎在挂载时给，解析层不替它起名。
  root.add(parsed);
  return {
    root,
    dispose() {
      disposeEntryModel(root);
      root.clear();
    },
  };
}

/**
 * 一条龙：安装行 → 清单里的那条 model/glb → 分块取字节（分块/预算/摘要复核）→ 模型。
 *
 * `assetId` 由调用方给，本函数**不猜**：D5-F 的「哪个资产是入口模型」尚未裁定，
 * 这里只保证「给一个 assetId 就能拿到那个模型，拿不到就说清是哪一步不合格」。
 */
export async function loadInstalledEntryModel(input: Readonly<{
  row: Readonly<{ installationId: string; buildId: string; assets?: unknown }>;
  assetId: string;
  readRange?: InstallAssetRangeReaderV1;
  parse?: EntryModelParserV1;
}>): Promise<EntryModelModelV1> {
  const asset = entryModelAsset(installAssetsOf(input.row), input.assetId);
  const bytes = await readInstalledAssetBytes({
    scope: { installationId: input.row.installationId, buildId: input.row.buildId },
    asset,
    ...(input.readRange ? { readRange: input.readRange } : {}),
  });
  return parseEntryModelGlb(bytes, input.parse);
}
