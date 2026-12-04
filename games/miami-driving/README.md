# Miami Driving（miami.driving）驾车玩法内容包

确定性固定步街机驾车物理内核、连续扫掠碰撞环境、VTOL 物理、追逐相机安全核心与
surface/固体 port 契约（迁移 SPEC PR-07；§7.2 三层表中的「玩法引擎（领域内核）」）。
四游戏最后一个迁移包，surface 依赖最深：内核消费的确定性 surface 纯库
（collisionIndex / staticSolidContracts / SurfaceIndex / surfaceRegions / 地表契约类型）
已随本 PR 首片下沉 `@oh-agent/city-game-sdk/surface`，引擎与本包取同一份字节。

## 归属边界

- **包内（逐字节迁移，仅 import 坐标改为 SDK 公共入口）**：
  `DrivingSimulation`（街机自行车模型物理 v3）、`DrivingWorld`（合成环境）、
  `carDimensions`、`driving/DrivingKernel`（步进包装与不变式）、
  `driving/createContinuousDrivingKernel`、`driving/DrivingCollision(+Solver)`
  （扫掠 OBB CCD）、`driving/ContinuousDrivingEnvironment`（连续运动内核 C）、
  `driving/VtolDrivingEnvironment` + `driving/vtolDriving`（VTOL 物理）、
  `driving/SurfaceDrivingWorld`（整步拒绝环境 + 独立复核）、`driving/SafeRecovery`、
  `driving/ContinuousWorldValidator`、`driving/surfaceFootprint`（整车支撑/覆盖）、
  `driving/vehicleFootprint`、`driving/citySolids`（结构固体输入 + solidsOnRoad 报告）、
  `driving/cameraCollisionQuery`（相机净空查询）、`driving/CollisionIndex`（车辆 carBody）、
  `driving/staticSolidContracts`（re-export）、`driving/audit/contracts`（审计契约类型）、
  `CarCamera` + `VehicleChaseCamera`（追逐相机阻尼/收缩/held 安全核心，确定性可重放）。
- **留应用**：`spawnPoints` / `diagnosticSpawn`（出生点派生消费引擎 surface 捕获）、
  `SpawnConfirmation`、`DrivingHud` / `DrivingInput` / `useCityDriving(.Play)`（React hooks）、
  `CarVisuals`（three 模型工厂）、`driving/DrivingSfx`（WebAudio）、
  `driving/audit/*` 其余（RoadAudit 规划/执行/证据工具层）、`useRoadAudit` / `RoadAudit*`、
  `roadValidation`（HUD 布局规则检查）、`assaultCityGround`（mecha 攻坚地面）、
  `runtime/*`（CarAdapter / createCityCarSession / DrivingEventLog / 引擎注入装配）。

## surface 依赖处理（§6.2）

本刀下沉 **首片**：`collisionIndex` / `staticSolidContracts` / `SurfaceIndex` /
`surfaceRegions` / 地表 CPU 契约类型 / 相机净空契约 → `@oh-agent/city-game-sdk/surface`
（`StructureObstacle` 的角色并集留在引擎编译器侧，结构可赋值到 SDK 形状）。
**剩余 §6.2 模块**（`compileSurface` / `groundRoadCompiler` / `terrainSampling` /
`terrainClip` / `terrainOps` / `surfaceDigest` / `buildGroundSnapshot` / `structure*` /
`landing*` / `landmarkPlatforms` / `meshBoundaries` / `rendered*` / `sceneSolids` 及
capture port `citySurfacePort` / `cityStaticWorldPort`）因依赖 `engine/cityLayout` /
planner 词表，留引擎，登记为 §6.2 后续下沉项——下沉后 `spawnPoints` 等出生点管线可随包。

## 剩余接线项（登记）

1. **~~drivingStreetLights 随包（SPEC §3.3 #7）~~ → PR-08 已随包**：车灯通道自
   `engine/render/drivingStreetLights` 迁入本包 `src/StreetLights.ts`（蝙蝠翼光度学形状、
   钠灯 warm-up 曲线、GLSL 求值块、最近灯选取、贴纸交叉淡化；`CarVisuals` 因其消费面
   就是该通道注出物，同刀迁入 `src/CarVisuals.ts`，app 留同名 shim）。引擎侧收敛为通用
   注入通道 port（`engine/gamePort.DrivingStreetLightChannel`），引擎消费方
   （roadSurfaceSystem / terrainSystem / nightLighting / cityParts）只调接口，宿主经
   `CityEngineOptions.streetLights`（CITY_ENGINE_PORTS）注入本包实现——注入方向
   宿主→包→接口回填，引擎不 import games、包不 import apps。**强度数值留引擎**：
   analyticCd 与 warm-up 端点是 N4 预算锚点（标定锚 = 交叉带里被替换的贴纸光斑，
   `LIGHT_BUDGET.street` 单源），随 `update()` 每帧注入；SPEC 终态的「scene.attach
   自渲染」渲染管线改造仍留 PR-08 主体。曲线性质由 `tests/streetlights.test.ts` 钉住。
2. **§6.2 surface 纯库整体下沉**（见上节清单）：完成后 `spawnPoints` 出生点派生
   可随包，`surface.read` 权限面随之闭合。（2026-12-04 manifest 对齐：SDK
   `GAME_PERMISSIONS_V2` 词表尚无 `surface.read` / `scene.attach` / `scene.camera`，
   manifest 先收回这三条词表外权限（补上必需的 `citySdk` pin），权限测试钉住
   词表内集合；surface/scene 权限随本项与 scene 端口按词表扩展恢复。）
3. **storage.game / 安装资产 / UI 组件闭包删除**：随 PR-08 / R5（本包无 stateKeys，
   无玩家档案存储面；manifest 未声明 storage.game）。
4. **sealed build / 打包流水线**（PR-08）：`npm run build` 产出 sealed build；
   bundle 预算按 §7.2 计入内联 three（渲染件随包后核算）。
5. **flight 相机壳归属**：`FlightCamera` / `FlightWorld` 仍经应用侧 shim 消费本包的
   `VehicleChaseCamera` / `cameraCollisionQuery`；SPEC §7.2 的仓内共享包（game-kit）
   落地时上移，本包不新增 flight 别名。

## GR-04 等价性证据

`tests/gr04-equivalence.test.ts`：基线 digest 由 `git show 7be23ce7:` 逐字节副本
（21 个原实现文件，原相对结构）实测——同一份 `tests/gr04-harness.ts` 分别驱动
基线实现与本包实现，三段固定步轨迹 canonical sha256 必须全等：
固定步街机物理（dt=1/60 × 900 tick，30 采样）、连续 C 内核（600 tick + motion 记账，
30 采样）、追逐相机安全（600 帧 + 净空收缩，60 采样）。
`tests/miami-driving-ports.test.ts` 钉住端口/预算 fail-closed 契约；
`tests/miami-driving-manifest.test.ts` 钉住 manifest V2 声明。
