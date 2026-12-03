/** PR-03：宿主租约机器（§6.1 实现侧归引擎）单源在 `engine/gamePort.ts`；本文件只做 re-export shim。 */
export type {
  CapturedStaticScene,
  HostAvailability,
  HostCaptureResult,
  HostGameScenePortOptions,
  HostReturnState,
} from "../../engine/gamePort";
export { HostGameScenePort } from "../../engine/gamePort";
