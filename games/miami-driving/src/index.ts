import { defineGameV2 } from "@oh-agent/city-game-sdk";

export * from "./carDimensions";
export * from "./DrivingSimulation";
export * from "./DrivingWorld";
export * from "./CarCamera";
export * from "./StreetLights";
export * from "./CarVisuals";
export * from "./VehicleChaseCamera";
export * from "./driving/DrivingKernel";
export * from "./driving/createContinuousDrivingKernel";
export * from "./driving/vtolDriving";
export * from "./driving/DrivingCollision";
export * from "./driving/DrivingCollisionSolver";
export * from "./driving/ContinuousDrivingEnvironment";
export * from "./driving/VtolDrivingEnvironment";
export * from "./driving/SurfaceDrivingWorld";
export * from "./driving/SafeRecovery";
export * from "./driving/ContinuousWorldValidator";
export * from "./driving/surfaceFootprint";
export * from "./driving/vehicleFootprint";
export * from "./driving/citySolids";
export * from "./driving/cameraCollisionQuery";
export * from "./driving/CollisionIndex";
export * from "./driving/staticSolidContracts";
export * from "./driving/audit/contracts";

// ── Sealed build 预览入口（manifest entries "driving-preview"）───────────────
// 驾驶会话 UI 与宿主活动入口按 PR-08 接线（README 剩余接线项 4）。这里只提供
// 诚实的最小预览壳（miami-cinema 同款先例）：setup 即收束，不冒充驾驶行为，
// 让 `npm run build` 的 sealed build 出口与 manifest 声明一致。
export default defineGameV2({
  id: "miami.driving",
  setup(context) {
    context.finish("success", "driving_preview_shell: driving kernel shipped; interactive shell is PR-08 wiring");
  },
});
