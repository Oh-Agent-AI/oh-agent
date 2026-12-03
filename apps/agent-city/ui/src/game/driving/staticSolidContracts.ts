/** PR-03（§10 引擎反向依赖剪断）：确定性静态固体编译的共享版本身份单源在
 * `engine/surface/staticSolidContracts.ts`；本文件只做 re-export shim，保持
 * game/driving 既有导入兼容。 */
export {
  CITY_SOLID_COMPILER_VERSION,
  CITY_SOLID_QUERY_CANDIDATE_BUDGET,
  conservativeVehicleVerticalRadius,
  isValidMountableHeight,
  MOUNTABLE_POLICY_VERSION,
} from "../../engine/surface/staticSolidContracts";
export type { MountablePolicy } from "../../engine/surface/staticSolidContracts";
