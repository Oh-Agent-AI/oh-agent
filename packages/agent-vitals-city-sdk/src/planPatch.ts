/**
 * 规划修复补丁（PlanPatchV1）的中立类型契约。这里只定义补丁的纯数据形状与版本常量，
 * 不包含套用、宽容校验或几何重放逻辑——applyPlanPatch / coercePlanPatch / emptyPlanPatch /
 * planRemap 等实现仍归 City Engine（apps/agent-city/ui/src/engine/planPatch.ts 等，
 * 从本入口 re-export 同名符号保持兼容）。Studio 与 agent-city 必须消费同一份类型，
 * 禁止在应用之间互相 import 这些定义。补丁的结构校验便携版见 worldPlanPatch.ts。
 * 补丁坐标与引擎 cityLayout 的 Vec2 同形（{x,z} 米），结构兼容、互不需要转型。
 */

/** 补丁坐标的点（米）：与引擎 cityLayout 的 Vec2 同形。 */
export type Vec2 = { x: number; z: number };

export const PLAN_PATCH_VERSION = 1;

/** 道路操作日志的一项。node/edge 是**执行当时**的当前 id。 */
export type RoadOp =
  /** anchor：写下时被引用对象的位置（路段折线中点 / 路口坐标），跨档重定位用（路线图 SPEC P0-2）。旧存档没有，按 id 里的坐标推。 */
  | { t: "drop"; edge: string; anchor?: Vec2 }
  | { t: "move"; node: string; to: Vec2; anchor?: Vec2 }
  /** 新增一段直路。端点吸附规则见引擎的 resolveEndpoint：靠近路口 → 接到路口；落在路段中间 → 把该路段拆成两半；否则新建路口。
   *  purpose=waterfront：滨海大道（与生成器的环岛滨海路同级，沿它铺滨海景观带）。
   *  起点是一条路的尽头且新路拐弯时，重放会在拐角处自动倒圆（filletAt，SPEC §17.3）。 */
  /** via：弧线经过点（二次贝塞尔，planGeometry.curvePoints）；缺省是直路。弧线不倒圆、不架桥（过河用直线）。 */
  | { t: "add"; from: Vec2; to: Vec2; width: number; purpose?: "waterfront"; via?: Vec2 }
  /** 改已有路段的路型（路线图 P1-4）：宽度 5/8/12 与用途（purpose 缺省 = 普通路，写了 waterfront = 滨海大道）。
   *  记的是**目标状态**不是增量，重放幂等；同一条路的一整段（run）在编辑器里一步写成几条、同一步撤销。桥面不能改。 */
  | { t: "restyle"; edge: string; width: number; purpose?: "waterfront"; anchor?: Vec2 };

/**
 * 高架操作日志（SPEC §17.2）。高架（layout.highways）是独立于地面路网的折线：渲染层两端各 90 平滑落地成匝道、
 * 中段架在 8.2 高，桥墩可以立在河里——所以它也是本期唯一能过河的路。
 *   add：一条新高架（≥ 2 点）；首/尾点落在已有高架的开口端附近就接上去，接缝处不会凭空多出两段匝道。
 *   cut：在 at 处切掉一截（最长 VIADUCT_CUT），一条高架断成两条，各自在断口落地成匝道。
 */
export type HighwayOp = { t: "add"; points: Vec2[] } | { t: "cut"; at: Vec2 };

/** cls：写下时设施的类别（引擎的 siteClassOf，如 "civic/school"）。公共设施的 id 是序号（civic:0），跨档后序号对应的可能已是
 *  另一种设施——重定位按类别找（路线图 SPEC P0-2）。 */
export type SiteOp =
  | { t: "remove"; id: string; at?: Vec2; cls?: string }
  /** toAnchor：目标街区/地块写下时的中心（跨档重定位用，路线图 SPEC P0-2）；自由级目标 "@x,z" 自带坐标，不需要。 */
  | { t: "move"; id: string; at?: Vec2; to: string; toAnchor?: Vec2; cls?: string };

/** 平台：圆心 at、半径 radius 内拉到 height，外圈 falloff 内平滑过渡回下层地形。 */
export type TerrainPadOp = { t: "pad"; at: Vec2; radius: number; falloff: number; height: number };
/** 坡道：沿 from→to、宽 width 的带子拉成从 from.h 到 to.h 的直线坡，两侧与两端 falloff 内过渡。 */
export type TerrainRampOp = { t: "ramp"; from: Vec2 & { h: number }; to: Vec2 & { h: number }; width: number; falloff: number };
export type TerrainOp = TerrainPadOp | TerrainRampOp;

export type PlanPatchV1 = {
  version: 1;
  seed: number;
  /** 补丁写下时的规模档位。跨档（岛放大、地块与节点重排）后按坐标重定位到新档（引擎的 planRemap，路线图 SPEC P0-2）；
   *  未重定位前套用时整份报 tier-changed。 */
  scaleTier: number;
  /** 写下时的生成器版本（generator-version）。路口/路段/地块 id 是「某版生成器在某档」的产物，版本不符同跨档：
   *  先重定位再套用。旧存档没有，按 1 读（引擎的 patchGeneratorVersion）。 */
  generatorVersion?: number;
  /** 写下时的岛半径（重定位的缩放比 = 新半径 / 旧半径）。旧存档没有，退回 √(新档/旧档)。 */
  islandRadius?: number;
  updatedAt: number;
  /** 道路操作日志，按顺序重放。 */
  roadOps: RoadOp[];
  /** 高架操作日志（可缺省，旧存档没有这一项）。 */
  highwayOps?: HighwayOp[];
  /** 设施（公共设施/花园/城区地标/背景楼）操作日志，按顺序重放，带位置校验（docs/…SPEC §14）。 */
  siteOps: SiteOp[];
  /** 会话楼 id（session_ref）→ 新地块 id（Parcel.id）。 */
  buildingMoves: Record<string, string>;
  /** 移楼目标地块写下时的中心（跨档重定位用）。不进指纹——锚点不影响重放。 */
  moveAnchors?: Record<string, Vec2>;
  /** 压制的背景楼 id（"context:<parcelId>"，M3）。 */
  suppressedContext: string[];
  /** 玩家土方（docs/CITY_REPAIR_TERRAIN_GRADING_SPEC.md），按顺序叠加；可缺省，旧存档没有这一项。 */
  terrainOps?: TerrainOp[];
};

/** 条目无法套用的原因——诚实降级：丢弃 + 上报，绝不猜测替代目标。 */
export type PatchStaleEntry = {
  kind: "building-move" | "road-drop" | "road-move" | "road-add" | "road-restyle" | "site-remove" | "site-move" | "context-suppress" | "highway-add" | "highway-cut" | "terrain-op";
  id: string;
  reason: "non-standard-width" | "missing-node" | "missing-edge" | "missing-parcel" | "unknown-building" | "missing-context" | "locked-edge" | "parcel-occupied" | "node-collision" | "tier-changed" | "generator-changed" | "edge-exists" | "degenerate" | "unknown-site" | "site-changed" | "missing-target" | "target-occupied" | "site-blocked" | "missing-highway" | "road-in-water"
    | "terrain-invalid" | "terrain-too-large" | "terrain-ramp-too-short" | "terrain-ramp-too-steep" | "terrain-on-water" | "terrain-too-many";
  detail: string;
};
