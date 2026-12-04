export * from "./types";
export * from "./world";
export * from "./profilePort";
export * from "./FlightSimulation";
export * from "./FlightCollision";
export * from "./RaceCourse";
export * from "./RaceMission";

// Sealed-bundle default entry（迁移 SPEC PR-08 注册表/封存刀）：把包公开内核面
// 收进一个冻结命名空间，使 manifest 声明的 `default` 入口导出真实存在，sealed
// build 才能落地。真正的 defineGameV2 运行时入口随预置安装刀接入；这里不冒充
// 运行时游戏——消费方仍按具名导出使用本包。
import * as FlightSimulation from "./FlightSimulation";
import * as FlightCollision from "./FlightCollision";
import * as RaceCourse from "./RaceCourse";
import * as RaceMission from "./RaceMission";

export default Object.freeze({ FlightSimulation, FlightCollision, RaceCourse, RaceMission });
