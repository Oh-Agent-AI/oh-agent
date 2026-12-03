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

/**
 * Studio 宿主视角的视口引擎最小面。`Layout` 泛型保留真实布局类型（默认 unknown）：
 * 宿主只透传 `currentLayout` 时不读其字段，真实引擎以 `CityLayout` 满足而不丢失引擎侧类型。
 */
export interface ViewportEngine<Layout = unknown> {
  /** 当前整城布局；引擎在布局就绪前返回 null。 */
  get currentLayout(): Layout | null;
  /** 按实体 id 对焦（与 UI「定位」同一套几何）；找不到返回 false。 */
  focusEntity(objectId: string): boolean;
  /** 场景快照（occupancy/相机/编辑状态等）；宿主只读 camera 字段，其余引擎形状不进契约。 */
  inspectScene(): { readonly camera: unknown };
  /** 地面接触检查（证据中心/遥测）；返回值由宿主侧 parseGroundInspection 解析，引擎形状不进契约。 */
  inspectGroundContact(input: Readonly<{ x: number; z: number; heading: number; regionId?: string }>): Promise<unknown>;
  /** SDK 布局投影视图（layout-adapter）；worldRevision 一致性校验用。 */
  getCitySdkLayoutView(): CityLayoutSdkViewV1 | null;
  /** 原生视口抓帧：不可用与超预算返回不同 code（见 CaptureFrameResult）。 */
  captureFrame(maxChars?: number, request?: CaptureCameraRequest): CaptureFrameResult;
  /** 从另一个视口实例拷贝轨道相机；只在真实引擎实例之间调用（见头部说明）。 */
  copyOrbitViewFrom(source: ViewportEngine): void;
}
