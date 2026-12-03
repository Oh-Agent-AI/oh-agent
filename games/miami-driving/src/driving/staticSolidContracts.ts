/** PR-07（迁移 SPEC §6.2 首片）：确定性静态固体编译的共享版本身份单源在
 * `@oh-agent/city-game-sdk/surface`；本文件 re-export 保持包内既有导入兼容。 */
export {
  CITY_SOLID_COMPILER_VERSION,
  CITY_SOLID_QUERY_CANDIDATE_BUDGET,
  conservativeVehicleVerticalRadius,
  isValidMountableHeight,
  MOUNTABLE_POLICY_VERSION,
} from "@oh-agent/city-game-sdk/surface";
export type { MountablePolicy } from "@oh-agent/city-game-sdk/surface";
