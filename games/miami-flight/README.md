# Miami Flight（miami.flight）飞行玩法内容包

确定性固定步飞行物理内核、穿环赛道生成、碰撞检测与档案端口（迁移 SPEC PR-06；
§7.2 三层表中的「玩法引擎（领域内核）」）。

## 归属边界

- **包内**：`FlightSimulation`（纯函数物理内核）、`FlightCollision`（扫掠碰撞）、
  `RaceCourse`/`RaceMission`（确定性赛道与任务）、`world.ts`（FlightWorld 结构化
  port 数据）、`types.ts`（输入词表）、`profilePort.ts`（档案契约与宽容校验）。
- **留应用**：`FlightVisuals`（2D 视觉走引擎 renderCanvas 画布工厂）、`FlightInput`
  （输入桥）、`FlightCamera*`（PR-03 相机注入实现）、`GameSession`（会话循环宿主）、
  `GameAudio`（BGM 资产）、`FlightWorld` 类（port 的真实实现）。

## 剩余接线项（登记）

1. **storage.game 宿主实现**（Rust，R5）：`profilePort` 的原生 tier 由宿主
   `plugin.state` 适配（应用侧 `data/profile.ts`），落地后旧 `flight-profile:v1`
   stateKeys 做一次性迁移读取。
2. **ornithopter 原型**（§7.2）：`creator.flight-ornithopter-prototype-v1` 仍是应用侧
   legacy adapter（miamiLegacyAdapters），复用本包迁移后的飞行内核；按 §7.2 在 PR-08
   删除 Miami 目录时降级为 planned 或由 Creator 按 `FLIGHT_CHECKPOINT_GAME_TYPE_V1` +
   VehicleProfileV1 preset 重建——包内不含任何 ornithopter/Miami 别名内容。
3. **HUD/render 接线**：玩法渲染仍由应用经 renderCanvas port 组装；包 bundle 化
   （sealed build）随 PR-08 打包流水线。
