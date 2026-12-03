/** PR-03（§10 引擎反向依赖剪断）：载具无关的冻结固体查询纯库单源在
 * `engine/surface/collisionIndex.ts`（引擎 surface 编译与 driving 共用同一份字节，
 * SPEC §6.2 将来整体下沉 SDK）。本文件保留车辆特定的 carBody 并 re-export 其余全部
 * 导出，保持 game/driving 既有导入兼容。 */
export * from "../../engine/surface/collisionIndex";
import { boxPoly, type CollisionPoly, type V3 } from "../../engine/surface/collisionIndex";

/** Vehicle body: bottom clearance and roof above the support plane, footprint margins horizontally. */
export type BodyParams = Readonly<{ bottom: number; top: number }>;
/** bottom 0.1 ≈ 0.4 × wheel radius (road paint 0.025–0.05 and the 0.04 road lift never reach it);
 *  top = car height 1.15 + 0.1 vertical margin. */
export const DEFAULT_BODY_PARAMS: BodyParams = Object.freeze({ bottom: 0.1, top: 1.25 });

/** The car's oriented body box at a support pose; `grow` widens it horizontally (swept sample) and
 * `lift` extends it vertically both ways (height change across the sample). */
export function carBody(pose: Readonly<{ x: number; z: number; heading: number }>, support: Readonly<{ y: number; pitch: number; roll: number }>,
  halfLength: number, halfWidth: number, body: BodyParams = DEFAULT_BODY_PARAMS, grow = 0, lift = 0): CollisionPoly {
  const ch = Math.cos(pose.heading), sh = Math.sin(pose.heading);
  const cp = Math.cos(support.pitch), sp = Math.sin(support.pitch), cr = Math.cos(support.roll), sr = Math.sin(support.roll);
  const f0 = { x: ch, y: 0, z: sh }; const l0 = { x: -sh, y: 0, z: ch }; const up = { x: 0, y: 1, z: 0 };
  // Pitch > 0: front higher; roll > 0: left (+l, the footprint's w = +1 side) higher.
  const f = { x: f0.x * cp + up.x * sp, y: f0.y * cp + up.y * sp, z: f0.z * cp + up.z * sp };
  const u1 = { x: up.x * cp - f0.x * sp, y: up.y * cp - f0.y * sp, z: up.z * cp - f0.z * sp };
  const l = { x: l0.x * cr + u1.x * sr, y: l0.y * cr + u1.y * sr, z: l0.z * cr + u1.z * sr };
  const u = { x: u1.x * cr - l0.x * sr, y: u1.y * cr - l0.y * sr, z: u1.z * cr - l0.z * sr };
  const mid = (body.bottom + body.top) / 2; const hh = (body.top - body.bottom) / 2 + lift;
  const center = { x: pose.x + u.x * mid, y: support.y + u.y * mid, z: pose.z + u.z * mid };
  const scale = (v: V3, k: number): V3 => ({ x: v.x * k, y: v.y * k, z: v.z * k });
  return boxPoly(center, [scale(f, halfLength + grow), scale(l, halfWidth + grow), scale(u, hh)]);
}
