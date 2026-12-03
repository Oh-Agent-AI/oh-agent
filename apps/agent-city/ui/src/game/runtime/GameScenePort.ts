/**
 * Host-internal capability contracts, NOT plugin IPC. One CityEngine owns one port.
 * PR-03（§10 引擎反向依赖剪断）：契约单源在 `engine/gamePort.ts`，本文件只做
 * re-export shim，保持 game/ 内既有导入路径兼容。
 */
export type {
  CameraPose,
  GameSceneAcquisition,
  GameSceneLease,
  GameScenePort,
  GameSelection,
  RuntimeSceneLease,
  VehicleAdapter,
} from "../../engine/gamePort";
