/**
 * RUN-05 W5-C（C5-05）：`EntryModelPort` 的安装态实现——W5-B 的「读得到 / 解析得出」
 * 接到 W5-C 的「摆得下 / 释放得掉」。
 *
 * 分成三段，每段都能单独换：
 * 1. **来源**（`resolve`）：安装行 + assetId → 共享键 + 一份 W5-B 模型。**哪个资产是入口
 *    模型由 D5-F 判据决定，本文件不猜**：resolve 返回 null 就是「这条入口没有包模型」；
 *    W5-D 接线时把 `installedEntryModelSource({ row, assetId })` 包进 resolve 即可。
 * 2. **池**：同键只解析一次（每城区一台车 / 三台机甲共用一份字节）。
 * 3. **摆放**：fit 到宿主给的目标包围盒 + 机甲 N=3 的既有间距。朝向与最终尺寸的标定属
 *    W5-G（本文件只提供注入点与可解释的默认值）。
 *
 * 尺度不写魔数：车用玩家车长 × `VISUAL_BOOST.parkedCar`，飞机用 `flightParamsFor` 的
 * `planeRadius` × 翼展系数 × `VISUAL_BOOST.parkedPlane`（worldScale 里登记过的既有配额）。
 * 机甲的目标由宿主显式传入——它的「既有配额」是程序化模型的渲染尺寸，W5-F/W5-G 把它
 * 换成真实 GLB 之后才该固定下来；在这里猜一个数就是把未裁定的观感写死。
 */
import type * as THREE from "three";
import { CAR_DIMENSIONS } from "../carDimensions";
import { flightParamsFor } from "../FlightSimulation";
import { VISUAL_BOOST } from "../../engine/worldScale";
import { ENTRY_MODEL_MECHA_COUNT, ENTRY_MODEL_MECHA_SPACING } from "../../engine/render/entryModelSlot";
import { entryModelAsset, installAssetsOf, type CityGameInstallAssetV1, type InstallAssetRangeReaderV1 } from "./installedGameAssets";
import { loadInstalledEntryModel, type EntryModelModelV1, type EntryModelParserV1 } from "./entryModelLoader";
import {
  EntryModelInstancePoolV1, entryModelKeyId, type EntryModelAssetKey, type EntryModelInstance, type EntryModelMetrics,
  type EntryModelPlacement, type EntryModelPoolStats,
} from "./entryModelInstances";
import type { EntryModelKind, EntryModelLoadInput, EntryModelPort } from "./entryModelPort";

/**
 * 翼展 = 系数 × planeRadius（`worldScale.ts` 的 VISUAL_BOOST.plane 注释：4.2 × planeRadius，
 * 与 FlightVisuals 的建模口径同一份）。放在这里命名，是为了让 fit 的换算能追溯到既有公式，
 * 而不是在 fit 里出现一个孤立的 4.2。
 */
const FLIGHT_WINGSPAN_PER_RADIUS = 4.2;

export type EntryModelTargetResolver = (input: EntryModelLoadInput) => number | null;

/**
 * 每类入口的「既有配额」换算（世界单位，最长边）。只收能从现有常量推出来的两类：
 * 机甲与怪兽的目标必须由宿主给（W5-G 标定），缺省即 `entry_model_target_missing`，
 * 不做「差不多大」的兜底。
 */
export const ENTRY_MODEL_FIT_TARGETS: Readonly<Partial<Record<EntryModelKind, EntryModelTargetResolver>>> = Object.freeze({
  car: () => CAR_DIMENSIONS.length * VISUAL_BOOST.parkedCar,
  plane: (input: EntryModelLoadInput) =>
    input.diagonal === undefined
      ? null
      : FLIGHT_WINGSPAN_PER_RADIUS * flightParamsFor(input.diagonal).planeRadius * VISUAL_BOOST.parkedPlane,
});

/** 一次可共享的模型来源：键决定「是不是同一份字节」，load 只在池里第一次用到时调用。 */
export type ResolvedEntryModelSource = Readonly<{
  key: EntryModelAssetKey;
  load(): Promise<EntryModelModelV1>;
}>;

export type EntryModelResolver = (input: EntryModelLoadInput) => Promise<ResolvedEntryModelSource | null>;

/**
 * 把一个安装行 + assetId 包成来源。**assetId 由调用方给**：D5-F 尚未裁定「哪个资产是
 * 入口模型」，这里只保证「给一个 assetId，就按安装作用域那一份字节取它」。
 * 清单缺失/不是 model/glb 会在 load 时以 `entry_model_asset_missing` 失败。
 */
export function installedEntryModelSource(input: Readonly<{
  row: Readonly<{ installationId: string; buildId: string; assets?: unknown }>;
  assetId: string;
  readRange?: InstallAssetRangeReaderV1;
  parse?: EntryModelParserV1;
}>): ResolvedEntryModelSource {
  const assets: readonly CityGameInstallAssetV1[] = installAssetsOf(input.row);
  const asset = entryModelAsset(assets, input.assetId);
  return Object.freeze({
    key: Object.freeze({
      installationId: input.row.installationId,
      buildId: input.row.buildId,
      assetId: asset.assetId,
      sha256: asset.sha256,
    }),
    load: () => loadInstalledEntryModel(input),
  });
}

export type InstalledEntryModelPort = EntryModelPort & Readonly<{
  pool: EntryModelInstancePoolV1;
  stats(): EntryModelPoolStats;
  /** 端口整体销毁（换城/退出）：释放仍在挂的实例并回收池。 */
  dispose(): void;
}>;

export type InstalledEntryModelPortOptions = Readonly<{
  resolve: EntryModelResolver;
  /** 覆盖/补充每类的目标包围盒换算（机甲必须在这里或`load`的 input 里给）。 */
  targets?: Readonly<Partial<Record<EntryModelKind, EntryModelTargetResolver>>>;
  /** 朝向（弧度）。外部 GLB 的建模朝向不统一，由接线方按 W5-G 的约定注入。 */
  orientation?: (input: EntryModelLoadInput) => number;
  pool?: EntryModelInstancePoolV1;
}>;

function targetFor(options: InstalledEntryModelPortOptions, input: EntryModelLoadInput): number {
  const explicit = input.targetMaxUnits;
  if (explicit !== undefined) {
    if (!Number.isFinite(explicit) || explicit <= 0) throw new Error("entry_model_target_missing");
    return explicit;
  }
  const resolver = options.targets?.[input.kind] ?? ENTRY_MODEL_FIT_TARGETS[input.kind];
  const target = resolver ? resolver(input) : null;
  if (target === null || !Number.isFinite(target) || target <= 0) throw new Error("entry_model_target_missing");
  return target;
}

/**
 * N 份摆放：fit 用最长边（三类载具的长/翼展/高恰好都是各自最长边），脚底落到插槽原点高度；
 * 机甲按 C5-05 第 3 条做成 N = 3 个 child，间距沿用 `ENTRY_MODEL_MECHA_SPACING` 不变。
 */
function placementsFor(input: EntryModelLoadInput, metrics: EntryModelMetrics, target: number): readonly EntryModelPlacement[] {
  const scale = target / metrics.maxDimension;
  const groundY = -metrics.minY * scale;
  const count = input.kind === "mecha" ? ENTRY_MODEL_MECHA_COUNT : 1;
  return Array.from({ length: count }, (_, index) => ({
    scale,
    // 机甲面朝局部 −Z（与战棋模型同一约定）：沿 x 排开，居中。
    position: [(index - (count - 1) / 2) * (input.kind === "mecha" ? ENTRY_MODEL_MECHA_SPACING : 0), groundY, 0] as const,
  }));
}

export function createInstalledEntryModelPort(options: InstalledEntryModelPortOptions): InstalledEntryModelPort {
  // 池的 loader 只收 key；来源对象才是带 load 的那个，所以用一张「键 → 来源」簿记。
  // 外部注入池时必须由注入方提供自己的 loader——这里只保证自建池能取到本次 resolve 的来源。
  const sources = new Map<string, ResolvedEntryModelSource>();
  const pool = options.pool ?? new EntryModelInstancePoolV1(key => {
    const source = sources.get(entryModelKeyId(key));
    return source ? source.load() : Promise.reject(new Error("entry_model_source_invalid"));
  });
  const lease = new Map<THREE.Group, EntryModelInstance>();

  const load = async (input: EntryModelLoadInput): Promise<THREE.Group | null> => {
    const resolved = await options.resolve(input);
    if (!resolved) return null;
    const target = targetFor(options, input);
    const yaw = options.orientation?.(input) ?? 0;
    if (!Number.isFinite(yaw)) throw new Error("entry_model_orientation_invalid");
    sources.set(entryModelKeyId(resolved.key), resolved);
    const instance = await pool.acquire(resolved.key, metrics =>
      placementsFor(input, metrics, target).map(placement => (yaw === 0 ? placement : { ...placement, rotationY: yaw })));
    lease.set(instance.root, instance);
    return instance.root;
  };

  return Object.freeze({
    pool,
    load,
    release(root: THREE.Group) {
      const instance = lease.get(root);
      if (!instance) return;
      lease.delete(root);
      instance.release();
    },
    stats: () => pool.stats(),
    dispose() {
      for (const instance of lease.values()) instance.release();
      lease.clear();
      sources.clear();
      pool.dispose();
    },
  });
}
