# City / Game 集成记录（2026-12-05）

按 [执行 SPEC](CITY_GAME_DECOUPLING_EXECUTION_SPEC_2026-12-05.md) 在独立 `codex/city-game-integration` 工作树推进；原 `claude/city-game-decouple-phase1` 工作树的暂存及未暂存改动未应用，也未清理。

- 基线为 `d565be49`；从 `9b3a8d4a` 摘取 Host 预置安装，在插件描述和请求分派冲突中同时保留 game storage 与 preset games 的独立授权；集成提交 `c37a20c9`。
- 从 `f83c9c5b` 摘取 probe 环境清理，集成提交 `9ed44e90`。
- 修复预置安装方法递归锁死、CAS 复制使用错误资源根、竞争时删除其他进程的暂存目录，以及对已有 CAS 目录仅核对内容摘要而未核对 build ID 的问题。新暂存目录使用随机 ID 和独占创建；现有其他进程的目录不被清除。崩溃遗留目录目前不会自动回收，后续需设计可证明不属于活动进程的安全清理策略。
- 验证：Desktop Rust `cargo test --lib preset_games` 10 项通过（含预置包经 CAS 进入 City 安装预览、确认、列表的跨模块测试）、`cargo test --lib game_storage` 7 项、`cargo test --lib city_game_install` 9 项、`cargo test --lib creator_code_game` 16 项通过；`cargo test -p agent-vitals-probe` 16 项通过。以上使用本地 debug 构建和隔离临时目录，不是桌面产品验收。
- 新增预置资源准备流程：从摘要验证通过的封装注册表与显式 `apps/desktop/preset-games.selection.json` 选择生成 Host 清单及精确构建资源，并接到 Desktop 打包准备。构建身份不符、损坏、符号链接和只有 preview 入口的包会拒绝；不会自动选择已有包。共享封装校验也补上 Host 已要求的游戏版本与记录资产摘要检查。相关脚本测试 5 项通过，Host 预置安装测试重新运行 10 项通过。预览入口命名检查不是玩法或信任的证明；选择任何游戏前仍须审查并实际验收。
- 未完成：当前显式选择为空，尚未把任何四游戏装进产品；隔离测试包曾临时选入 community.hello-city，macOS debug app 打包后启动，内容进入 CAS 且隔离数据库记录为 installed；再次启动日志显示 preset_installed 并跳过，数据库仍仅有一条记录（证据：隔离目录 /tmp/oh-preset-app-V4pmZldg/logs/app.log 与 state/creator/projects.sqlite，临时目录可能被系统清理）；该包并非四款正式游戏，不能证明实际游玩。当前选择已恢复为空；预置安装记录尚未证明可被实际 City/Game 启动链消费。四个游戏的独立玩法接线、预览壳替换、真实桌面运行、Living World 卸载隔离和完整回归仍未完成。旧路径不得据此删除。

- CAP 相机边界：将 `VehicleChaseCamera` 原样移入私有共享包 `@agent-vitals/camera-runtime`，City 飞行直接引用该包，Driving 旧路径保留兼容 re-export。迁移前后源码 SHA-256 均为 `9c2d8414ccf2561680ddee6a043cdf756d00c9ae242781d0896b0da69335f816`；Driving 包测试 14 项（含 GR-04 物理/连续碰撞/相机 digest）、Flight 包测试 3 项、City typecheck 和 Vite build、`node scripts/verify-city-game-session.mjs` 通过。会话验证出现多个 Three.js 实例与 CJS 弃用提示；本次未核查真实 Desktop 行为或证明最终打包只有一份 Three.js。Camera clearance 的 CollisionIndex 仍在 Driving 包，迁移不代表 Flight 已完全解除对 Driving 的间接依赖。

- 共享相机净空：`cameraCollisionQuery` 迁至 camera runtime 的 `./clearance`，碰撞索引与可承托策略类型直接来自 Game SDK；FlightWorld 不再通过 Driving shim 引用这两项，旧 Driving 导出保留。Driving 14 项测试（包括 GR-04 相机摘要）、City typecheck/build、`verify-city-game-session.mjs` 与 `verify-city-driving-mountable.mjs` 通过；重复 Three.js 与 CJS 弃用提示仍在。该切片未验证真实 Desktop，也不表示所有 Flight/Driving 交叉依赖已消除。

- Three.js 构建去重：City Vite 配置对 `three` 启用 dedupe。相同本地依赖安装状态下，production build 中主场景 chunk 和独立 film worker 的 `WARNING: Multiple instances of Three.js` 标记各由 4 处降为 1 处；两个不同执行上下文各自保留一份。Vite build 通过；Node 会话守卫使用多次隔离打包和 vm，上述配置不覆盖该守卫，警告仍需另行解释，真实 Desktop/GPU 仍待验证。

- Cinema 内容单源：新增私有 `@agent-vitals/miami-content/cinema`，City 与原 Cinema 预览包通过兼容导出消费同一份运行时参数；保留旧 JSON 清单并通过原 digest 对照。Cinema 包 5 项、City 侧内容/长短航线 7 项、City typecheck 和 Vite build、Cinema 预览包构建通过。真实航拍、导出及相机 lease 尚未迁移验收；本切片不删除活动入口。

- 预置发现接线：Studio `creator.code.builds.list` 合并已安装预置构建的只读投影，按 buildId 去重、时间排序并限制总量；每次投影前复核 CAS 内容和预置记录的 game/build/digest，损坏或身份不符不列出，不暴露路径。隔离 Host 测试覆盖预置→构建列表→City preview/commit/list 及篡改后不展示；`preset_games` 10 项、`creator_code_game` 16 项、`city_game_install` 9 项通过。预置列表默认为空，实际桌面和可玩游戏仍需验收；MCP 的普通构建索引未改。

## PR-08 清理合并（2026-12-05）

- `claude/city-game-decouple-phase1@5bafe7db` 已合入集成分支，形成 `b36dabc6`：旧 runtime 适配器与双轨入口删除，`miamiCatalog.ts` 更名为 `builtinActivityCatalog.ts`，Creator capability 与生成产物同步；`enterVehiclePractice` 现在返回明确成功/失败，扑翼入口不再把拒绝显示为已进入。官方飞机 digest 仍为 `sha256:8ea07e4ab470…`，未修改测试 pin。
- 合并后验证通过：City/Studio typecheck 与构建、runtime 12/12、city-sdk 194/194、asset-runtime 16/16、Studio 166/166、City fast 34 项、四组整城 golden（逐字节一致）、飞行会话、Asset Stage WebGL、games 纵向切片 4/4；Host `preset_games` 10 项、`creator_code_game` 16 项、`city_game_install` 9 项、`game_storage` 7 项、`embedded_city_sdk` 9 项；边界守卫 0 新增。两个分支已推送到 origin。
- 后续修复 `f9221202`：在合并结果上重算 Cinema/Driving 模板摘要，`generate-creator-capabilities.mjs --check` 通过，SDK 194/194、Studio 166/166 通过；这次只修复生成合同，不把它当作独立玩法验收。
- **仍未完成**：真实桌面四游戏运行与 Living World 卸载隔离验收、Workspace WS01/WS02、PROC-03+，以及最终 dev 合并。当前默认预置列表仍为空，不能用本次合并与测试通过替代正式可玩性验收。

- 正式安装 Run 身份准备：Host 内部新增基于安装记录解析 game/build 并核验 sealed 构建、城市 revision 与安装状态的路径，Run 记录新增可空 installation_id（旧数据迁移保留）；隔离测试覆盖跨 City、revision 冲突、禁用、篡改与正常停止。`city_runtime` 11 项、`preset_games` 10 项、`city_game_install` 9 项、`creator_code_game` 16 项通过（最终禁用路径另重跑关联测试通过）。这是未接入 IPC/UI 的准备代码，不签发权限或冻结可执行字节；旧 run 入口仍存在，不构成生产安全门禁或完整玩法。后续必须设计授权与运行快照后接线，并复核迁移并发、失败恢复及正式构建。
