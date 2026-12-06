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

## 恢复独立集成与复测（2026-12-06）

- 重新核对后，原 `codex/city-game-integration` 已合入 `claude/city-game-decouple-phase1`（合并提交 `d4dad5cd`），原工作树已移除。按新的 `8768f33e` 创建同名独立分支和工作树。主工作树及 phase1 的本地改动未采纳。复测时 `dev` 和本地 `origin/dev` 仍是 `3928ee49`。
- 已纳入的新能力：`024d1b48` 校验并冻结 Host 预备阶段的 bundle 与资产，绑定安装、City revision、安装更新时间和窗口实例。就绪之前不占 Run 槽。停用、卸载或替换构建时 Host 同事务结束相关 Run 记录，Studio 的确认绑定具体安装及版本。该准备阶段未接通正式游戏运行器。 `f2d95f2a` 补齐 SDK 委托端口授权校验、路由安装绑定、重复启动授权复核，以及 V2 Preview 准备超时和迟到资源回收。
- `6ca7da56` 保存并恢复航拍前相机位置、目标、FOV 和标签。 `338638aa` 修复发布参数未传到 MCP 游戏规则装配的问题。 `d8b4db71` 刷新 Cinema 和 Driving 注册表摘要及已跟踪 Driving 构建。预置清单仍为空，Miami 的封存兼容入口仍是 Preview 壳。目前禁止将这些构建成绩计入正式可玩性。
- 本轮修复管理式 Driving / Cinema 工作区在临时构建目录无法解析共享模块的问题。桌面打包器提供固定来源的 Three.js、类型、共享相机与 Cinema 内容，既不使用项目提供的安装脚本，也不从临时工作区寻找任意依赖。SDK 类型检查及 90 项通过。另用桌面包准备阶段生成的自带 Node 和构建器、无 `package.json` / `node_modules` 的独立工作区，实测 Driving `336311261f61…`、Cinema `21bd42795d25…` 两个可核验 Build。City / Studio 类型检查、Creator 生成合同、内嵌验证器及 City 导入边界检查通过。Preview 轮询保留原始启动异常，并在后续成功接收构建时清除错误。
- 上轮自动化证据见 `/tmp/skill-vitals-game-integration-*.log`。Desktop Host 636 通过、2 项忽略，City SDK 194、City Game Runtime 12、Studio 166、旧入口相关回归 20、Living World 场景与运动 53 通过。City 四组场景 golden 字节一致。Game MCP 的六项失败在 `dev@3928ee49` 和修复前候选同样复现，修复后 11/11。宿主 Clippy 完成并报告未接线的预备阶段代码及旧借用警告。Driving 过桥碰撞守卫通过。Driving 浏览器失焦检查超时，Mecha 浏览器的旧控制器注入点失配。
- 上轮 macOS 26.5.2 debug 兼容验收使用独立安装标识与 `/tmp/oh-city-game-desktop.Q90kzv/data`。窗口确认内置 Flight 自由飞行高度从 85 到 105，退出恢复工具栏；穿环停在场地准备，取消有效。普通汽车速度从 0 到 84.5 km/h，退出有效；城市道路体检报告 1 处桥头阻断。两个空城种子均无可用机坪，另建 Mecha 原生探针在 `formal_settings_click_timeout` 失败。Cinema 实际运行并显示字卡、停止后工具恢复，1920×1080 短片导出到 15% 后取消，未取得成片。Living World Chromium WebGL 测试见 `/tmp/living-world-preview-webgl.png`，三架景观飞机独立移动并释放资源，覆盖的是候选视口。
- phase1 的独立桌面记录另确认 Flight 预览构建安装、卸载及同一隔离目录冷启动恢复。隔离 City revision 保持 0，构建仍可发现。该验收场景没有已提交的动态实体。正式 City 启动须补 Host 授权签发、受信快照消费和隔离运行器，且当前保留的三个游戏预览壳须替换成真实玩法。Cinema 成片、同构建的 Living World 提交/卸载/重启、旧入口完整行为、Windows / Linux 及 CI 均尚未通过本轮验收。状态为 **不可合入 dev**。

- 隔离 macOS 复测使用 `cargo tauri build --ci --debug --bundles app --config '{"identifier":"ai.ohagent.desktop.integration"}'` 构建并用 `open` 打开 `Oh Agent.app`。工作台与 Creator Studio 加载成功，打开同一隔离 City 的只读视口，确认实际加载成功、Host revision 0 和 0 项安装。构建日志 `/tmp/skill-vitals-game-integration-resumed-app.log`。六包重封存后与基线注册表逐字节相同，SHA-256 为 `82a5f6c05c3ec1bb7c594be5871b3eccba6d2121622df3a3ab99d7dbfda832`。指向重封存目录运行 `verify:game-runtime-host` 13/13，`node scripts/verify-city-scene-baseline.mjs` 四组 golden 一致。
- Living World 真机验收尝试使用隔离 City `city-1800ce52062e9d60c3e458402cd52ff8`。`creator_city_scene_preview` 生成含单架官方双翼机及 orbit 运动的候选 revision 1，digest `sha256:ec6be48d08f7f8cda37f4ac41139e965ada21c1ae96e77883056d84ae72429dc`。`creator_task_submit_result` 返回 `pull_result_scope_unsupported`，要求从 Studio 推送执行器提交，候选未进入桌面渲染确认及发布，City revision 仍是 0。命令及日志位于 `/tmp/skill-vitals-game-integration-living-fixture.py` 和同名 `.log`，仅使用隔离数据目录。

- `6dcfd955` 修复归档后仍可安装或使用既有预备快照激活 Run 的问题。安装和启动事务均检查 City 归档状态。使用官方双翼机测试夹具提交带 orbit 的 City revision 1，经停止、归档/恢复、停用、卸载及关闭数据库连接后重新读取，场景和 City revision 完全一致。回归通过，命令为 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib preset_games::tests::preset_build_can_be_confirmed_as_a_city_scoped_installation`。该用例使用测试渲染回执，只证明 Host 持久层隔离。本轮随后重跑 Desktop Host 全量库测试，636 通过、2 项真机用量测试按配置忽略，日志 `/tmp/skill-vitals-game-integration-resumed-host.log`。

回滚按变更提交处理。Host 安装生命周期和 Studio 按钮须一起回滚。Run 身份列可空，历史数据迁移保留。已卸载记录的保留标记和历史回执不得通过清库回滚。SDK 与 Preview 适配可一起回退，Cinema 和 MCP 修复可单独回退。注册表 JSON、TypeScript 与 Driving 封存产物须一起回退。默认预置清单应保持当前选择，直到正式玩法验收。

管理式模板构建与干净检出依赖准备应一起回退；归档限制可独立回退且不涉及 schema。

## 合入门禁续验（2026-12-06）

- `738e216f` 修复四个 Preview 壳的启动时序、Studio 管理式模块解析和 sourcemap 白名单。SDK 保留能放入宿主上限的完整调试图，只在超限时移除可选的 `sourcesContent`。Driving 封存 `12e415f95211…` sourcemap 从 5,665,410 降到 670,862 字节，`game.js` 为 1,413,800 字节。封存摘要和注册表核验通过。把该 build 单独送入预置选择器时返回 `preset_preview_only`，通过体积检查后的玩法门禁仍然有效。回退该提交时一起回退模板索引、注册表和 Driving 封存目录。
- `873f5b84` 将安装兼容性检查绑定到目标 City revision。预备 Run 在准备及激活事务中均复核，当前布局缺失不再沿用旧 revision 能力。用例验证移除布局后没有活动槽或残留 Run。此提交可以独立回退，无 schema 迁移。
- macOS 26.5.2（25F84）隔离 debug `.app` 成功构建。调用 MCP `creator_code_project_create` → `creator_code_build` → `creator_code_preview`，四个模板都通过实际 WKWebView 窗口回报 `finished/success`，记录各自的 Build、Preview 和 Run。Flight `a74152948440…`，Driving `01287808bc62…`，Mecha `453a6c1ec96e…`，Cinema `638fc2d964ab…`。四项都在 tick 0 结束，覆盖 Studio 到独立 Preview 的启动和回收。可复跑脚本 `/tmp/oh-city-merge-desktop-smoke.py`，每个预览的回执见 `/tmp/oh-city-merge-desktop.l6IkA1/data/state/creator/code-games/previews/<previewId>/state.json`，构建日志 `/tmp/oh-city-merge-app.log`。
- SDK 91/91，Desktop Host 637 通过、2 项忽略，Studio 166/166，City 运行入口和注册表 13/13，Cinema/场景选择性回归 10/10，轮询 4/4，集成测试执行分支的 Creator MCP 260/260（此前变更后验证）。Flight 物理与会话、Driving 过桥碰撞、电影后端任务、嵌入校验器、Creator 生成物、GR-01、导入边界及四组整城 golden 通过。以 `git merge-tree --write-tree dev HEAD` 核对，结果与候选树相同（`dev@3928ee49` 是祖先）。

## 后续审查（2026-12-06）

- `npm run typecheck --prefix packages/agent-vitals-city-game-runtime` 与该包 12 项测试通过。`node scripts/verify-city-driving-collision-differential.mjs` 通过。日志分别为 `/tmp/city-integration-runtime-recheck.log` 和 `/tmp/city-integration-driving-differential.log`。
- 正式运行授权仍需覆盖 `plugin.storage.game.*`。现有插件存储入口只核对插件描述表及客户端给出的安装、玩家、游戏作用域，尚未按正式 Run 绑定核验授权。当前 CAS 的 `operationId` 只验证格式，没有持久重放记录；删除文件后 revision 重置为 0，存在旧 revision 再次命中的 ABA 情况。正式 GameStorage 接线前须设计事务性版本和重放记录，覆盖重试、删除重建、并发及旧文件迁移。原有插件调用方和已存文档需保留兼容。
- 航拍导出期间 Mac 锁屏，桌面成片结果待核验。按用户要求先推进无需解锁的任务。
