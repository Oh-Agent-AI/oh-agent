export { GameRuntimeError, type GameRuntimeErrorCodeV1 } from "./errors";
export { createGameRuntimeRegistry, GameRuntimeRegistryV1, validateTemplateLink } from "./registry";
export { BUILTIN_ACTIVITY_TEMPLATE_IDS, FLIGHT_CHECKPOINT_GAME_TYPE_V1 } from "./builtin";
export type { GameActivityPortV1, GameAudioPortV1, GameClockPortV1, GameInputPortV1, GameScenePortV1 } from "./ports";
export type {
  GameRuntimeContextV1, GameRuntimeExecutionV1, GameRuntimeFailureV1, GameRuntimeHandleV1,
  GameRuntimeResultV1, GameRuntimeStatusV1, GameRuntimeTelemetryV1, GameRuntimeV1,
  RegisteredGameRuntimeV1,
} from "./types";
export { InstalledGameRegistryV1, InteractionRouter, createAccessForManifest } from "./interaction";
export type { GameLaunchAdapterV1, GameLaunchRequestV1, GameLaunchResultV1, InteractionRouterOptionsV1 } from "./interaction";
