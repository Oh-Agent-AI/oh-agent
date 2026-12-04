export * from "./carDimensions";
export * from "./DrivingSimulation";
export * from "./DrivingWorld";
export * from "./CarCamera";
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

// Sealed-bundle default entry（迁移 SPEC PR-08 注册表/封存刀）：把连续驾驶与
// VTOL 两个内核入口收进一个冻结命名空间，使 manifest 声明的 `default` 入口导出
// 真实存在，sealed build 才能落地。真正的 defineGameV2 运行时入口随预置安装刀
// 接入；这里不冒充运行时游戏——消费方仍按具名导出使用本包。
import * as DrivingSimulation from "./DrivingSimulation";
import * as DrivingKernel from "./driving/DrivingKernel";

export default Object.freeze({ DrivingSimulation, DrivingKernel });
