/** RUN-03 W3-D（D3-12 路线 B）：扫掠碰撞已上收 SDK surface（载具无关纯几何）；
 * 此壳保持既有相对导入与包导出路径不变，GR-04 digest 基线钉死行为等价。 */
export {
  DRIVING_COLLISION_VERSION, DEFAULT_SWEEP_LIMITS, interpolateBody, sweepBody,
} from "@oh-agent/city-game-sdk/surface";
export type {
  BodyPose, BodySweep, SweepContact, SweepLimits, SweepOptions,
} from "@oh-agent/city-game-sdk/surface";
