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
- 正式运行授权仍需覆盖 `plugin.storage.game.*`。现有插件存储入口只核对插件描述表及客户端给出的安装、玩家、游戏作用域，尚未按正式 Run 绑定核验授权。
- 航拍导出期间 Mac 锁屏，桌面成片结果待核验。按用户要求先推进无需解锁的任务。

## 游戏存储修复续验（2026-12-06）

- 删除保留递增版本的墓碑，阻止旧 revision 重新命中；跨进程锁串行化版本检查。旧数据迁移不会复活已删除记录。损坏信封的条件写入拒绝覆盖，旧的无条件写入保留备份后才能替换。
- CAS 和删除将操作身份、请求摘要、结果与待落盘文档写入本地 SQLite 日志；重复请求返回原结果，同一身份的不同请求被拒绝。下一次访问会完成中断的落盘。进程退出后的恢复、同进程及跨进程竞争、重放和删除均有隔离测试。飞行档案操作 ID 改用 UUID；旧档案迁移也改用 UUID，避免此前操作 ID 含冒号被 Host 拒绝及并发迁移共用同一 ID。
- 日志恢复增加仅包含待落盘操作的 SQLite 部分索引，避免每次读取扫描全部历史回执。查询计划回归确认索引被使用；变更后游戏存储测试 14/14（`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib game_storage::tests`）。这不改变回执上限或解决回收问题。
- 验证：`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib game_storage::tests` 13/13；City UI `npm run typecheck` 通过；`node --experimental-transform-types --import ../../../scripts/mecha-ts-register.mjs --test tests/game-storage-migration.test.ts` 2/2（在 `apps/agent-city/ui` 下执行）。模拟崩溃测试在写入日志后退出子进程，未模拟断电或所有文件系统故障。
- Desktop Host 全量复测：642 通过、2 忽略、1 失败（`overview_memo_concurrency_and_stale_guard`，读取本机数据时超时后两次结果不一致）；日志 `/tmp/oh-city-host-storage-full-recheck.log`。此前进程启动守卫失败已通过使用仓库的启动封装修正，该守卫在复测中通过；全量测试尚不能记为通过。
- 隔离 `AGENT_VITALS_HOME=/tmp/oh-city-host-isolated.wnV2qZ` 重跑桌面 Host 全量：643 通过、2 忽略，日志 `/tmp/oh-city-host-storage-isolated.log`。该结果不消除上一次本机数据条件下的失败，也不替代桌面真机验收。
- Mecha 检查点的第二层旧通道迁移现在识别墓碑，在旧值读取前或并发删除后安全失败，避免复活旧检查点。回放库指针此前仍只读写 `plugin.state`；现改为读写游戏作用域 CAS，首次读取校验并迁移旧指针，墓碑及损坏指针不会触发旧数据复活。回放对象本体仍由 typed object store 管理；旧版本并行写旧指针时不保证双向同步。新的迁移回归已接入 CI，同一 CI 命令 17/17，City UI typecheck 通过；这些是适配器测试，不替代桌面实际回放验收。
- Flight 首次回退到浏览器存储时，空键选择可保存的本地档案，首次保存时才写入；损坏的本地内容不被覆盖。原生读取失败时不再尝试以未知 revision 进行 0 版条件写。`node scripts/verify-city-game-profile.mjs` 和 City UI typecheck 通过，档案守卫已接入 CI。原生层以后恢复时，回退层成绩尚无自动合并方案，需在正式验收前处理。
- SDK 授权对象现在绑定建立时的安装、Run 和玩家身份快照；空安装/Run、畸形玩家对象及替换或修改授权身份均被拒绝。`GameAccessV1` 结构新增安装、Run 和可选玩家字段，是协议类型变更；SDK `npm test` 94/94、typecheck 和 build 通过，City UI typecheck 通过。SDK 校验依赖可信 Host 提供授权数据，本项不构成 Host 授权签发或隔离执行器的实现。
- V2 会话重复启动在复用既有 `launchId` 前复核授权及请求指纹（安装、Run、玩家、清单、世界头、权限、种子和固定步长）；准备期间授权变化时取消并释放资源。原测试夹具此前缺失 `launchId`，现使用有效身份；`node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/code-game-session-v2.test.ts` 9/9，City UI typecheck 通过。该指纹不证明运行字节身份，正式运行仍需 Host 签发授权、提供受信快照并在隔离执行器消费。
- V2 重复请求在等待准备完成后再次检查调用者授权；运行时在下一帧或输入时检查授权变化并释放租约。会话测试现 11/11，City UI typecheck 通过。当前只检查内存授权状态，尚无 Host 撤销通知，停止卸载的跨进程及时性及无帧场景仍待正式接线验证。
- Host 内部增加已安装 Run 的持久身份查询，核对窗口、Run 状态与过期时间、安装状态、城市/游戏/构建一致性及城市未归档；身份从数据库返回而非客户端提供。Run 表新增可空 `city_revision`，新安装 Run 绑定启动时的城市版本；旧行保留为空，不能据此通过正式身份查询。预置安装生命周期测试覆盖正常、跨窗口、过期、停止、构建不一致、城市版本变化和停用；`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib preset_games::tests` 10/10、`... --lib city_runtime::tests` 10/10。隔离 Host 全量在新增最后一项迁移回归前为 644 通过、2 忽略（`/tmp/oh-city-revision-full.log`）；新增回归单独通过。此查询尚无生产调用方，不签发权限；真实写操作必须在同一事务内同时复核身份和权限，隔离运行器仍待接线。回滚代码保留新增可空列和旧行，禁止清库。
- 旧安装库补列、城市 revision 回填和预览补列现在在同一写事务中完成，写锁内重查 schema，健康库无需迁移写锁。故障注入证明回填失败会回滚补列并可重试，两连接竞争迁移后均成功且保留 revision；`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib city_game_install::tests` 12/12。已发生过旧版本半迁移的库仍需单独识别，不能把缺失值猜为可信授权证据。
- 安装确认目前只授权安装，未记录逐项运行能力的用户授权；不得把 manifest 权限或安装回执当作已签发的运行 grant。正式授权须有单独、可撤销的 Host 证据并与隔离运行器接线。
- 安装预检新增有界的 `requestedPermissions` 字段，来自 Host 已核验封存清单；Studio 显示声明的能力并明确说明安装不授予运行能力。旧 Host 不返回字段时显示信息不可用。Host 安装测试 13/13、预置安装 10/10，Studio typecheck、166 项测试和 build 通过。该字段是预检展示合同变更，不签发 grant；Mac 锁屏，UI 真机截图与视觉验收未执行。
- V2 执行器构造时重新校验并冻结游戏清单，要求访问快照中的声明权限与该清单完全一致；每次调用也检查清单声明，防止错误传入更宽的权限快照或后续修改快照扩大权限。SDK 95/95、typecheck/build 通过；City UI typecheck、CI 对应会话/迁移测试 21/21、运行入口及注册表 13/13 通过（日志 `/tmp/oh-city-manifest-bound.log`、`/tmp/oh-city-studio-runtime-recheck.log`、`/tmp/oh-city-registry-runtime-recheck.log`）。这仍是进程内防御，不代表 Host 签发权限或隔离执行已完成。
- Host 内部激活结果持有准备阶段核验的 sealed 快照，并只提供不可变引用；测试在激活前后修改磁盘 bundle，结果持有的原始字节和摘要仍一致。`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib preset_games::tests` 10/10。显式停止会报告持久化错误；对象销毁时只尽力停止，不能保证进程崩溃时回收。没有生产执行器持有或消费快照；权限签发、崩溃回收和隔离消费仍是未完成门禁。
- Unix 封存读取改为以目录句柄逐级 `openat`、禁止跟随符号链接并在文件句柄上检查类型和长度，拒绝反斜杠及冒号路径；并发替换中间目录为指向外部的符号链接时，只返回原目录内容或失败。macOS 本机 `... --lib creator_code_game::tests` 17/17、`... --lib preset_games::tests` 10/10。该防护从已打开的 sealed 根目录开始；根目录上级路径的信任仍需单独审查，Windows 仍用原路径检查且未完成竞态防护与验证。
- 边界：日志最多保留 200,000 条操作回执，达到上限后新 CAS/删除失败，尚无安全的回执回收机制；旧无条件 put 不具备操作重放保证。损坏档案在无法确定旧 revision 时不会自动重置，Flight 会退回本地层，原生修复方案待定。正式 Run 授权、真实游戏链路和桌面成片验收仍未完成，因此不可宣称达到 dev 合入标准。回滚存储实现会失去新的重放及墓碑保护，不得删除现有日志或墓碑来回滚；须先处理正在运行的调用方及其重试。

## 2026-12-06 收尾整合复核

- 本地 `dev` 已快进到 `f02b6eda`，其中包含 Preview 相关集成和四个 followup 提交。本轮新增修复以该提交为基线，原有工作树和用户的未提交验收材料保留。
- `f02b6eda` 的安装激活将 manifest 声明直接作为运行授权，字节接口每次重新打开构建路径，不能证明用户逐项授权或提供已冻结的同一份字节。整合结果不再自动签发该 grant，`city.game.run.bytes` 一律返回 `game_run_authorization_required`，直到有独立可撤销的授权证据、绑定 Run 的快照 broker 和隔离运行器。这是有意的功能降级，不能作为正式启动完成的证据。
- 自由 Run 的构建 ID 除封存验证外也必须匹配 manifest 的 gameId；启动路由对空权限集合仍核验玩家及安装身份，导航权限按可用 surface/volume 能力检查。隔离工作树验证：SDK 95/95 和 typecheck；运行路由包 16/16 和 typecheck；City 会话及迁移 17/17；Studio 库测试 8/8；City 与 Studio typecheck；Rust 安装 15/15、运行 10/10、预置 10/10、存储 14/14、封存构建 17/17。日志分别位于 `/tmp/oh-finalize-sdk.log`、`/tmp/oh-finalize-ui.log`、`/tmp/oh-finalize-studio.log`、`/tmp/oh-finalize-install.log` 和 `/tmp/oh-finalize-rust.log`。
- 在 `f02b6eda` 的 macOS 隔离环境中，使用 CLI `agent-vitals data-mcp serve` 完成四模板的 create/build/preview 并由实际 WKWebView 消费；四项均 `finished/success`，Build ID 与请求一致。早先握手失败来自把 menubar GUI 当成 MCP 服务端，已用 CLI 复跑排除。桌面航拍成片、正式游戏的实际操作、Living World 跨停止/卸载/重启和完整生成物及 golden 验收仍待完成。

- 本地 `dev@6c7c08be` 重封六包，注册表与已跟踪封存产物无变化。City 场景四组 golden（380/1600 × 日夜）全部匹配，未更新基线。预置选择仍为空，四个 Miami 预览壳不满足预置安装的正式入口检查。
- Host 的 Run 状态读取在事务内复核已安装 Run 的城市版本与安装身份。绑定失效时保存 `stopped` 并释放活动槽；恢复旧绑定不会复活该 Run，其他窗口无法触发该 Run 的状态变更。正式 runner 仍需接入该状态面并释放渲染、输入等资源。
- 激活句柄现在通过 Host 内部的分块方法提供冻结的 bundle 和资产。每次读取复核窗口、Run、安装、构建、玩家和城市版本，拒绝已撤销或过期的 Run。预置回归在激活后替换磁盘 bundle，确认仍读到原字节，并覆盖错误身份、路径和偏移。此方法仍需受信 runner 通道和独立用户授权后才能接入生产；普通 City IPC 继续拒绝读取。
- 已安装 Run 的 Host 激活现在要求同一准备句柄获得一次明确批准，批准范围须与该冻结清单的启动权限一致。取消、少批或多批都不创建 Run。激活后，授权仅在 Host 内部向匹配且有效的 Run 交付一次。真实用户决策仍需由原生确认界面取得，普通 City IPC 不能提交批准或读取授权。
- Host 已具备原生确认实现，弹窗由已认证 City WebView 的父窗口承载，展示已核验的游戏、城市、版本、构建和权限。仅原生 Yes 可以生成批准，窗口消失或超时会取消。直接注入批准结果仅供测试使用。正式启动入口尚未调用此实现，原生弹窗与隔离运行器还未进行桌面联调。
- Flight 兼容入口修正比赛碰撞计分：只计算撞击前、按顺序通过的门，安全重置不参与计分，固定帧只推进一次任务时钟。六包重新封存，只有 Flight 的构建及 Creator 模板源摘要变化；正式封存入口仍为 preview。City 全量首次停在增量挂载脚本，原因为验证脚本仍按旧构造签名创建场景。增量挂载和回放都已改用生产停驻载具工厂。
- Host 关闭或替换 City 实例时，现在同时结束该实例的 Game Run 和试玩认领。Run 记录释放活动槽，保留终态。暂时挂起继续保留实例身份。隔离测试检查同一个城市的其他实例和独立 Preview 都保持运行；整进程失常退出和正式 runner 的桌面资源释放仍待验证。
- 正式启动准备现在从已核验的 V2 清单锁定请求的入口、导出符号和展示方式，并把这些信息绑定到原生确认和激活句柄。当前四个 Miami 清单的 preview 入口及其导出别名都不能走正式启动准备。Flight 比赛和会话守卫已通过。City 后续复跑已通过增量挂载与五种子航拍规划；成片导出和相机恢复仍待真机验证。

## 2026-12-06 发布门禁复核（DSH 接手）

- `da325731` 的远端 Verify 已在 21:58 全绿（此前 `5f1c6853` 的四个依赖/路径失败、`8fee9f47` 的 Mecha 构建顺序失败均已修复），说明“合入 dev 的 CI 门禁”本身已经通过；这不等同于发布验收。
- 本轮新增并推送 `dev`（`da325731` → `1d24ea74`）：
  - `3f31588e`：历史失败回合显示失败码与「恢复指令」，MCP `failureCode` 只放行标识符形态（Studio 168/168、typecheck 通过）。
  - `1e917040`：预览画布宽度撑满预览栏（修复真机截图里 3D 画面只占左半边）。
  - `27040a94` → `6dba56d3`：V2 注入式 `storage` 端口，宿主在每次异步调用前后复核 grant；SDK 96/96、V2 会话 12/12、City UI typecheck 通过。
  - `a48de8ee`：F04 重入已计分检查点不重复加分、F08 pending 试玩过期释放活动槽的回归。
  - `3c5871c4` / `1d24ea74`：窗口失焦/页面隐藏释放按键的 WebView 守卫，并接入 City 快速检查（3/3）。
- 本地复核通过：`verify-desktop-platforms.mjs`（F8）、City i18n 目录（F4）、Flight 档案、场景租约、共享游戏 UX、`verify-city-game-profile`；Studio 构建通过。
- 仍未完成（发布门禁，按阻塞度）：
  1. 四个 Miami 清单只有 `*-preview` 入口，`preset-games.selection.json` 的 `games` 仍为空；正式玩法入口/预置安装尚不存在。
  2. RUN-01 A1–A17 未执行（原生确认、拒绝、撤销、过期、双实例、60s 清扫都需要真机交互）。
  3. Host 逐次签发的 Run grant、冻结快照 broker、隔离执行器仍未接通；`city.game.run.bytes` 继续返回 `game_run_authorization_required`。`storage.game` 本轮只落 SDK 端口，Host 侧签发与注入未做。
  4. Cinema 成片导出/相机恢复、Living World 带动态实体的停止/卸载/重启、Linux WebView 数据隔离（改动仍在 `codex/release-readiness` 工作树未提交）以及 Windows/Linux 验收未完成。
- 主工作树仍有未提交的审计/SPEC 文档修订与历史验收 artifact；本次未纳入提交。

## 2026-12-06 正式游戏入口第一片：Flight `flight-run`

- `games/miami-flight` 新增正式 V2 入口 `flight-run`（导出 `flightRun`），保留 `flight-preview` / `default` 供 Studio 预览。正式入口在 `setup` 里读取 City 锚点质心，建立确定性的 8 环航线，生成 `plane`/`gate` 两个 `model/glb` 实体，逐固定步推进既有 `FlightSimulation` + `RaceMission`，并把速度/环数/倒计时写入 HUD；完成或超时调用 `finish`。占位 GLB 由 `scripts/make-placeholder-assets.py` 生成（纸飞机 21 顶点、环 256 顶点），构建摘要可复现。
- 边界如实记录：本片没有障碍物碰撞、没有电影相机，追尾相机由渲染端跟随第一个实体、偏移固定；`storage.game` 仍未接入。它不是完整 Miami Flight，但已经是可操作、可计分、可结束的固定步游戏，不再是 preview 壳。
- 封存与注册：`games/miami-flight/dist/59498598…`（bundle `sha256:667bb8dd…`，content `sha256:cbaaa5e4…`）已纳入仓库；`builtin-games.json` 的 Flight 条目改为正式入口，预置选择器已实测接受该构建（此前 preview-only 会被 `preset_preview_only` 拒绝）。默认 `preset-games.selection.json` 仍为空，未把原型当发布内容装进产品。
- 启动链路：`InstalledGamesShelf` 改为只选非 `*preview` 的 exclusive 入口（`pickLaunchEntry`），没有正式入口时明确报 `game_entry_preview_only`，不再悄悄启动 preview 壳。
- 验证：Flight 包 8/8（含纯内核自动飞完、真实 V2 Host 由输入飞完、**封存 bundle** 逐字节校验后由输入飞完）；注册表 10/10；Creator 模板 `--check` 通过；City UI typecheck、Studio 168/168 通过。
- 仍未完成：RUN-01 A1–A17 真机验收；Driving/Mecha/Cinema 三款正式入口；真实障碍/相机与美术资产；`storage.game` Host 签发与注入；Cinema 成片、Living World 生命周期、Linux/Windows。
