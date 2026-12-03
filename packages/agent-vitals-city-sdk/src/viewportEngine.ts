/**
 * Studio 视口的中立引擎宿主契约（viewport host port）。这里只声明 Studio 宿主对
 * City Engine 视口实例的最小结构依赖；真实渲染实现（CityEngine / CityViewport）仍归
 * apps/agent-city——CityEngine 以结构兼容直接满足本接口，本契约不反向依赖任何应用类型。
 * `copyOrbitViewFrom` 的参数按本 port 声明：方法签名双变（method bivariance）允许真实引擎
 * （参数收窄为 CityEngine）继续满足契约；调用方拿到的实例只会来自 CityViewport 实际构造的
 * 真实引擎，不会出现仅满足本 port 的第三方实现。
 */
import type { CityLayoutSdkViewV1 } from "./layoutAdapter";

/** 视口捕获结果：不可用与超预算必须可区分，调用方按 code 映射 MCP 错误。 */
export type CaptureFrameResult =
  | { ok: true; dataUrl: string; width: number; height: number; downscaled: boolean;
      camera: Readonly<{ position: readonly number[]; target: readonly number[] }> }
  | { ok: false; code: "creator_capture_unavailable" | "creator_capture_budget_exceeded" | "creator_capture_focus_unavailable" };

/**
 * 捕获时的临时相机（2026-12-01）：只在取帧的这一帧生效，取完恢复原相机，
 * 不劫持用户视口。`focusObjectId` 按对象包围盒对焦（与 UI「定位」同一套几何），
 * `target + distanceM` 用于对准场景里的点；两者互斥。
 */
export type CaptureCameraRequest = Readonly<{
  focusObjectId?: string;
  target?: readonly [number, number, number];
  distanceM?: number;
  azimuthDeg?: number;
  elevationDeg?: number;
}>;

/** 修复/拾取手势的一帧：引擎把一次选取手势翻成「点中的对象 id + 地面点 + 射线」交给宿主钩子。 */
export type ViewportRepairClick = Readonly<{
  pickedId: string | null;
  ground: Readonly<{ x: number; z: number }> | null;
  ray: Readonly<{
    origin: Readonly<{ x: number; y: number; z: number }>;
    direction: Readonly<{ x: number; y: number; z: number }>;
  }>;
}>;

/** 宿主挂给引擎的拾取/修复手势钩子（SceneTargetPicker 的点选用）；真实引擎的 RepairHook 以结构兼容满足。 */
export type ViewportRepairHook = Readonly<{
  onClick(click: ViewportRepairClick): void;
  /** 右键轻点：取消进行中的选取（与引擎侧 RepairHook.onSecondary 同义）。 */
  onSecondary?(): void;
}>;

/**
 * Studio 宿主视角的视口引擎最小面。`Layout` 泛型保留真实布局类型（约束带 seed，默认实例
 * 即 `{ readonly seed: number }`）；`Model` / `Backdrop` / `SceneNode` 默认 unknown：只透传
 * 不读字段的宿主（useCreatorHostBridge）不关心引擎形状。真实引擎以 CityLayout / CityModel /
 * BackdropMode / THREE.Object3D 满足契约，Studio 侧经 CityViewport 的 `PreparedCityBase`
 * 默认实例取真实类型实例化，预览基线与拾取 face 的保真链路不经过 unknown 或类型断言。
 */
export interface ViewportEngine<
  Layout extends { readonly seed: number } = { readonly seed: number },
  Model = unknown,
  Backdrop = unknown,
  SceneNode = unknown,
> {
  /** 当前整城布局；引擎在布局就绪前返回 null。 */
  get currentLayout(): Layout | null;
  /** 当前布局绑定的种子；与项目快照 seed 对账（matchesPreviewBase / 预览基线）。 */
  get currentSeed(): number | null;
  /** 当前城市模型；模型就绪前为 null，预览基线（PreparedCityBase.model）从这里取真实类型。 */
  get currentModel(): Model | null;
  /** 当前背景模式；预览基线（PreparedCityBase.backdrop）从这里取真实类型。 */
  get currentBackdrop(): Backdrop;
  /** 按实体 id 对焦（与 UI「定位」同一套几何）；找不到返回 false。 */
  focusEntity(objectId: string): boolean;
  /** 把相机飞到地面一点（体检「定位」用）。 */
  focusPoint(x: number, z: number): void;
  /** 画布光标样式（拾取模式用十字）；空串恢复默认。 */
  setCursor(cursor: string): void;
  /** 挂拾取/修复手势钩子；null 恢复引擎默认行为。 */
  setRepairHook(hook: ViewportRepairHook | null): void;
  /** 叠加层（碰撞体预览等）：挂在场景根上，不随场景重建而销毁。 */
  addOverlay(object: SceneNode): void;
  /** 摘下 addOverlay 挂上的叠加层。 */
  removeOverlay(object: SceneNode): void;
  /** 场景快照（occupancy/相机/编辑状态等）；宿主只读 camera 字段，其余引擎形状不进契约。 */
  inspectScene(): { readonly camera: unknown };
  /** 地面接触检查（证据中心/遥测）；返回值由宿主侧 parseGroundInspection 解析，引擎形状不进契约。 */
  inspectGroundContact(input: Readonly<{ x: number; z: number; heading: number; regionId?: string }>): Promise<unknown>;
  /** SDK 布局投影视图（layout-adapter）；worldRevision 一致性校验用。 */
  getCitySdkLayoutView(): CityLayoutSdkViewV1 | null;
  /** 原生视口抓帧：不可用与超预算返回不同 code（见 CaptureFrameResult）。 */
  captureFrame(maxChars?: number, request?: CaptureCameraRequest): CaptureFrameResult;
  /** 从另一个视口实例拷贝轨道相机；只在真实引擎实例之间调用（见头部说明）。 */
  copyOrbitViewFrom(source: ViewportEngine<Layout, Model, Backdrop, SceneNode>): void;
}
