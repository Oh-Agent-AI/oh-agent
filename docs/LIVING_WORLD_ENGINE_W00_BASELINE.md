# Living World Engine W00 验收记录

基线为 `origin/dev@2d80be0b1fad9a955cb162d1115a2b2c5d161b9e`。W00 已启动，基线待冻结。W01、W02 可以准备独立合同和工厂代码。共享链路验收通过后进入 W03–W06 集成。实施范围和验收编号沿用 [RFC v1.1](OH_AGENT_LIVING_WORLD_ENGINE_REFACTOR_RFC_V1.1_2026-11-28.md)。

## 当前调用路径

| 环节 | 当前入口与限制 |
| --- | --- |
| Studio Task 确认 | `useStudioTasks.ts` 调用 `creator.task.confirm_save`。Host 在 `creator_projects.rs` 调用 `creator_session::confirm_task_save`，按工件种类提交，并校验数值 revision、Preview 和操作回执。Code Game 通过独立候选提交使用内容摘要作为 CAS。 |
| 独立 City 编辑 | `creator_city_edit_preview` 支持 name/seed/profile 或 `world.set`。独立路网补丁通过 `creator_city_patch_preview`。MCP 和已注册的 Studio descriptor 经 Host 路由到 `creator_cities.rs`，共享 `creator.city.edit.commit`。这里还没有持久化动态实体的操作。 |
| Scene V1 | City SDK 的 `types.ts` 与 `validate.ts` 定义并验证现有场景合同。Host 的可信校验继续由 `creator_projects.rs` 和嵌入 City SDK 守门。W01 要保留 V1 读取和 V4 City Snapshot 摘要合同。 |
| 渲染与 Flight | Studio 临时预览通过 `useAgentScenePreview.ts` 和 City viewport。现有模型适配器是 `game/activity/creatorSceneModels.ts`。Flight 飞机资产的基线来自 `game/FlightVisuals.ts`，City 环境动画由 `engine/cityAmbient.ts` 持有。 |

## 开放门禁

| RFC 项 | 核对结果 |
| --- | --- |
| B01 | Code Game 候选提交已有数据面记录。真机仍需验证 Studio Task 的确认、重试、终态回执及工作区 revision 刷新。 |
| B02 | 驱动要求 City ID、revision 和预先取得的 Host 快照 digest。裁决、运行器回显与落盘记录须关联同一候选构建，错误计数须等于零。真实 City 重跑待完成。 |
| B03 | Tower Defense 为 Code Game，按 capability-based 协议核验真实 City 选择、快照及安装。声明式 Game 的 Mount 验收单独保留。 |
| B04 | 同一构建的真实 Desktop Task、Preview、Host 确认、持久化与恢复待跑。还需验证双 Preview 隔离，以及关闭重开、无活动会话时的基础世界。 |
| B05 | 已有 holdMs 与跨进程写锁修复。真机的 0/500/5000 ms、切换 Run、并发停止和回执仍待验证。 |
| B06–B07 | 自动修复与成本统计、Code Game scope 跨重启、Gallery Remix 等仍按 [Studio 台账](CREATOR_STUDIO_REFACTOR_EXECUTION_PLAN_2026-11-27.md) 和 RFC 跟踪。 |

## 回归证据

- `2d80be0b` 的启动前预检通过 Studio UI 141 项、City SDK 171 项、Game SDK 87 项、Studio/City 类型检查及合成浏览器导航、补丁确认和草稿切换。测试的 Host 回执来自合成 fixture。
- `node scripts/verify-city-migration.mjs` 通过。整城 `node scripts/verify-city-scene-baseline.mjs` 在 W02 改动前已出现 380/1600 会话 × 日夜四组哈希差异。在同一台 macOS 机器用 Node 22 复跑，写入 golden 的 `0bc34b02` 和 City SDK 迁移合并前的 `77107fde` 均通过四组检查。合并 `e37ffe3b` 起首次出现当前逐分区差异，`4f60665f`、`d25baaec`、`2d80be0b` 与 W02 worktree 也复现同一输出。四组差异行的 SHA-256 为 `0f2a9b129f48865ee39c31c43d972d177478e8d0468417352e08faad88acd151`。冻结前需审核该迁移引入的道路、屋顶及网格变化。现有 golden 保留。
- Flight 基线取 `flightParamsFor(600)`。静态场景哈希为 `cee4abf8b1628871`，指定姿态和 0.1 秒动画步进后的哈希为 `aba5fe89bf9a8fcd`，两者均为 11 个网格。每架飞机有 11 个几何体、7 个材质、2 张纹理。W02 在 `scripts/verify-city-game-session.mjs` 固定这些基线，并验证独立实例和释放事件。哈希覆盖网格几何、变换和材质属性，贴图像素和真实 GPU 资源计数待验。
- W02 提取后通过 City 和 Studio 类型检查、Studio UI 141 项、City SDK 171 项、嵌入 City SDK 产物一致性，以及 Flight 运动、竞速和 Game Session 守卫。
- City planner 次数、真机帧时间、纹理和 GPU 资源回落、真实工作区驱动重跑均待记录。

本批次无持久化 schema 变更。W02 的工厂先由原 Flight 入口调用，目录注册、精确资产版本、Host/MCP 发现和 City 接入属于后续工作。回退工厂提取可恢复原 Flight 模型构造，无数据迁移。

## B02 验收驱动

为验收工作区设置 `AGENT_VITALS_ACCEPTANCE_HOME`、`AGENT_VITALS_ACCEPTANCE_WORKSPACE`、`AGENT_VITALS_ACCEPTANCE_CITY_ID`、`AGENT_VITALS_ACCEPTANCE_CITY_REVISION` 与 `AGENT_VITALS_ACCEPTANCE_SNAPSHOT_DIGEST`。快照摘要预先从同一 Host 对应 City 版本的冻结回执取得。运行 `cargo test --locked -p agent-vitals-mcp --test acceptance_candidate_chain acceptance_candidate_chain_round1 -- --exact --nocapture`。驱动读回该 build 的已持久化裁决，记入本地验收证据后停在 awaiting-review。旧的接受步骤改为显式使用人工确认的候选 ID，普通候选验证不写入工作区基线。

未设置真实验收环境时，测试验证证据规则，并跳过两个工作区用例。本轮已验证会拒绝合成来源、错误快照、缺少运行器回显、错误候选、空断言和非零错误计数。本次变更只涉及验收驱动，无产品 schema 迁移。

## macOS 原生包验证

`scripts/build-macos-app.sh` 从 Living World worktree 构建了 arm64 诊断包，内置 CLI 为 1.4.0，authority schema 为 v33。应用可执行文件 SHA-256 为 `25d645e3b8424535a1f8c51b37b63613c0b3cfb517ce7d9a9f57f4b919f49785`。

通过 `open` 在独立数据目录启动应用，并用包内 CLI 的 MCP 连接真实 Headless Host。City 创建、相同 operationId 重放、不同输入复用 operationId 的拒绝，以及按 revision 0 回读均通过。结构化证据的 SHA-256 为 `515b90131680ff0e9874a9098c61b726602ec5600e3a7b0cbb3938413ffaf0f0`。Mac 锁屏阻止原生窗口操作，Studio WebView 流程与真实 City 快照场景尚未运行。

## W00 补验与 W01/W02 代码复核

使用同一 arm64 诊断包的 MCP 新建独立 Tower Defense 工作区，成功生成密封构建。120 tick 合成场景的运行回执为 `executionOk=true`、`verdict=inconclusive`，真实 City 绑定和 Tower Defense 桌面流程仍待验。包内 MCP 同次返回官方双翼飞机的精确资产 pin，公开目录未返回构建输入路径。上述预检证据 SHA-256 为 `4e0f72ede93b740c5061817f31de189566ab454123afbdc21dc1ac81eff772e4`。

在 `c9bd7e5d` 复跑通过 City SDK 177 项、Desktop 嵌入校验器 9 项（含 27 个锁步向量）、City 和 Studio 类型检查、能力目录与嵌入产物一致性，以及 `scripts/verify-city-game-session.mjs`。后者覆盖官方 Flight 外观和动画对照、独立工厂实例、参数绑定以及资源释放事件。原生 GPU 资源计数和 Studio 窗口验收待补。

## V1 预览快照修复与真机验收（2026-11-29）

W00 真机链路在 V1 Tower Defense 上暴露了一个证据阻塞：Game V1 的 `useCodeGamePreview` 只构造 `createCityEngineWorldSourceV1`，从未物化 `CityWorldSnapshotV4`；真实 City 快照只在 V2 的 `startCodeGamePreviewV2` 上报。于是独立 Preview 可以显示真实 City、也能启动 Tower Defense，但 Host 缓存没有运行时快照，验收驱动只能得到 `creator_city_snapshot_not_cached`。布局快照（`creator_city_layout_save`）与运行时世界快照是两种证据，不能互相顶替。

修复（独立 worktree `fix/living-world-v1-snapshot`，基于 `d7b7aae3`）：

- 新增纯判定 `citySnapshotExport.ts`：`shouldExportCitySnapshot` 只在宿主注入 previewId 且 `boot.source` 非 synthetic 时为真；`previewSnapshotIdentity` 按“启动请求 > boot source > 兜底”取 cityId/revision，非法值不会写进 header。
- `codeGamePreviewV2.ts` 导出 `canExportCitySnapshot` / `exportCitySnapshotOnce`，V2 行为不变。
- `useCodeGamePreview.ts` 在 V2 早退之后、V1 world 构造之前，用同一 layout/view 物化并上报一次快照；V1 运行世界复用同一身份，避免 header 与 game run 不一致。合成 fixture 与主 City 窗口仍不上报。
- 单测 `apps/agent-city/ui/tests/city-snapshot-export.test.ts` 覆盖 synthetic、缺 previewId、缺 boot、非法 revision 与身份优先级。

验证：

- City UI 与 Studio typecheck；新单测 3 项通过；`scripts/verify-city-game-session.mjs` 通过（`verify-city-game-session: ok`）。
- 真机验收：从本 worktree 构建 arm64 `Oh Agent.app`，可执行文件 SHA-256 为 `ba626f281cfa87e71793ac2cd732da51779eefc3582cbb5a6ac7956ea1d0f6b5`。该环境没有屏幕录制/辅助功能权限，无法点按 UI，因此使用 env-scoped 应用副本（`/tmp/oh-agent-w00.app`，`LSEnvironment` 指定 `AGENT_VITALS_HOME` 与 `HOME`；本机 `open --env` 与 `launchctl setenv` 均未生效），把预览请求写入 Host 队列 `state/creator/code-games/previews/<previewId>/request.json`；应用的 500ms tick 自动打开真实独立预览窗口。
- 预览：build `a6b44e2b666f037b52c5fd68750b6a26a1c3c5eb2945e6cb4e7e23813732e722`、City `city-02f1b2289e896a7d144a2c1475b7a1e3` revision 0、seed 20261129。窗口实际渲染并运行 Tower Defense V1，终态 `outcome=success`、tick 1311、entities 0。
- Host 缓存：`state/creator/code-games/city-snapshots/city-02f1b2289e896a7d144a2c1475b7a1e3-0.json`，header `snapshotDigest=sha256:7a663a96aab032e40441c75c5a347a26adbb9cef0d3005376c4b276f51257918`，文件 SHA-256 `024c1daefbe2db746dc3eac649222412e40f648de3b8d702e9f2dd475af5d0b3`。这是运行时快照，不是布局快照。
- 驱动（应用运行，插件调用消费者 `host-headless` ready）：`cargo test --locked -p agent-vitals-mcp --test acceptance_candidate_chain acceptance_candidate_chain_round1 -- --exact --nocapture`，环境变量指向同一 data home、City revision 0 与上述 digest。结果：candidate `candidate-9671988add6bd5ff`、acceptance build `41bc0e9f3fcecc4ceb41e947a08c6993ea1cd3f8062056de6a0ab4ce339756b6`、`executionOk=true`、`verdict=passed`、3 个断言全 passed、`telemetry.counters.errors=0`；持久化记录与运行回执逐字段一致。
- 证据 JSON：`/tmp/living-world-w00-native.ydkfks/evidence-v1-fix/candidate-chain-round1.json`，SHA-256 `8099e5803ca9260b8daad0a52d4d4ab5c58793482ad4a0261d02f31aacd0ff8e`。

未覆盖：本修复只关闭 V1 快照上报；W00 的 golden 漂移、B01–B07 其余真机门禁、GPU/帧时间与 Studio 鼠标级操作仍待验。预览请求通过 Host 队列注入而非 UI 点击，窗口/渲染/Host/驱动都是真实的，但“用户在 UI 里点击打开 Preview”这一步仍需在可交互桌面补一次。

## 整城 golden 漂移归因（2026-11-29）

结论：漂移由 Creator SDK migration slice 引入，不是 W00/V1 快照修复造成；现有 golden 保留，暂不 `--update`。

- 当前 dev（`6e3e55c8`）复跑 `node scripts/verify-city-scene-baseline.mjs`：4 组场景全部失配。380 组额外包含 `city-road-surface`、`city-road-surface-base`、`city-channel-*`、`city-civic-*`、`city-roof-profile-*`、`city-shafts-*`，以及 `city-vice-context-facades` / `city-vice-context-rooftops` 两个 section 消失；1600 组集中在 roofs / shafts / civic / unnamed mesh。
- 回退验证：在 `77107fde`（迁移合并前）同一脚本通过：`4 whole-city scene graphs (380/1600 sessions × day/night) match golden/city-scene-baseline.json`。
- 区间只有两个提交：`ac64abc4 feat(city): add creator sdk migration slice`（149 files / +13,717 −2,295）与 merge `e37ffe3b`。golden 最后更新于 `0bc34b02`，早于该迁移。
- 迁移新增 world-profile / geography generator、theme-aware `CityParts`、条件 ocean 构建与新的 building system；场景图变化与这些有意变更一致。但 380 档 context 背景楼消失需要视觉确认，不能仅凭哈希认定是“预期”。
- 决策：暂不更新 golden。若产品/视觉 owner 在可交互桌面复核 380 的建筑密度与背景楼后接受该基线，运行 `node scripts/verify-city-scene-baseline.mjs --update`，并在本记录补上复核人、截图路径与差异说明；若 context 消失是回归，应在迁移侧修复，不得用 golden 掩盖。
- 复现：`git worktree add ... 77107fde` 后运行同一脚本应通过；当前 `dev` 运行应失败并逐 section 列出差异。

V1 快照修复与真机验收见 PR #58（`7cf96035`），与本归因独立。

## Living World 隔离桌面复测（2026-12-01）

- 基线为 `codex/living-world-comm-integration@1155b8c3`，另包含本工作树的视口及资产来源修复；使用 macOS debug app 和隔离数据目录 `/tmp/oh-agent-live-acceptance.p3nSUa`，不代表已发布构建。
- City `city-ed049bf2873e8e1d4e4bf8a92ab803c3`：Agent 使用官方双翼机工厂创建航线候选；Host 记录匹配的真实渲染回执，界面确认保存后 revision 0 → 1。候选过期确认失败后可取消，未改写 City。
- 重开后，普通语言修改速度；一次候选未取得渲染回执，确认以 `creator_render_receipt_required` 拒绝，退回后 revision 1、速度 5 保持不变。随后另一候选取得渲染回执并确认保存，revision 1 → 2、速度 5 → 10；再次重启并重新打开后，下一候选取得回执并确认保存，revision 2 → 3、速度 10 → 12。City 的游戏安装数为 0。
- 恢复时曾出现已保存实体加载失败；卸载时误报已修正，视口切换增加 scope 检查并暴露诊断代码。当前重启与编辑复测成功不证明间歇性回执缺失已彻底消除；尚缺真实运动轨迹、GPU、完整多候选和 GLB 真机证据。
- 复测：Studio 单元测试 160 passed；City Scene Overlay Host 测试 21 passed；运动、reconciler、preview 和资源生命周期测试 44 passed；`node scripts/verify-city-game-session.mjs` 通过。`node scripts/verify-city-scene-baseline.mjs` 四组仍与 golden 不符，未更新 golden。GLB 加载器及 City/revision 资产快照匹配通过自动测试，尚无端到端桌面验收。

### 后续 P0 批量修复复测

- 针对桌面观察到的 `scene_frame_unavailable`，实体装配在等待帧时请求 CityEngine 真实绘制，只有绘制成功才向帧观察器报告；WebView 不调度动画帧时不再仅等待 rAF。基线/候选切换增加 scope 守卫，并区分正常卸载与加载失败。
- 隔离 Desktop 重启后版本 3 的已保存实体报告已加载并渲染。Agent 用自然语言追加两架飞机和不同航线，候选 revision 2 的 Host 渲染证据包含 `test-plane`、`biplane-west`、`biplane-east`；界面确认保存后 City revision 3 → 4。数据库记录三个官方工厂实体、三条闭合路径、不同速度，安装游戏数为 0。再次重启后，版本 4 重新打开并报告实体已加载并渲染。
- 候选有效期改为 30 分钟：自动测试覆盖 6 分钟可确认和 31 分钟安全过期。修复同一 grant 内超过 100 条工具记录导致早期候选证据不可查，并限制只使用 Host 观察到的证据。
- 此轮回归：Creator MCP 257 项单测通过；3 项集成测试中 2 项因未配置验收环境而跳过、1 项通过。Studio 160 项测试、City Scene Overlay Host 22 项测试通过，City / Studio 类型检查通过。测试环境为隔离 debug build，尚非发布包。
- 尚未取得真实设备上三架飞机持续飞行的时间序列、视觉可辨性、GPU 资源回落与完整 W00 基线证据；本次结果不构成 W00/W06 全部门禁通过。

### 编辑、重启与 WebGL 补充验收（2026-12-01）

- 隔离测试城市 revision 4 中，真实 Agent 生成修改 `biplane-west` 的候选，先通过 Studio 退回，核对持久版本仍为 4；再次生成同一修改并通过 Studio 确认保存，界面显示版本 5。对比 Host 持久化的 revision 4、5，仅目标实体颜色由 `#2c77b8` 改为 `#0000ff`、速度由 13 改为 20 米/秒，另有 revision 与 scene digest 的预期变化；其余实体及航线无差异。
- 重启隔离 debug Desktop 应用后，重新打开该城市，Studio 显示 revision 5 及“已保存的城市实体已加载并渲染”，游戏安装数为 0。用户先前确认真实桌面候选中可见一架蓝紫色飞机运动；仍缺重启后三架飞机逐一可辨识的时间序列，不能将单张截图或加载提示视为完整动态验收。
- 在 City Vite 服务上运行 `npm run verify:world-preview-browser`：headless Chromium / SwiftShader 的 WebGL 测试中，三个工厂飞机的世界坐标均随帧改变，更新一个实例外观后对象身份和相机保持不变，释放后三个租约归零、几何资源从 33 归零，未捕获页面错误。截图为本机临时文件 `/tmp/living-world-preview-webgl.png`；此结果是浏览器夹具证据，不是原生 GPU 或 Desktop E2E 证据。
- `world-scene-models.test.ts` 与 `world-asset-lifecycle.test.ts` 共 9 项通过，覆盖 GLB 完整性、实例材质隔离和资源租约释放；受授权 GLB 的真实 Desktop 导入、预览、确认和重启仍待验收。
- 复跑 `CREATOR_ASSET_STAGE_CAPTURE=/tmp/oh-agent-asset-stage-acceptance.png node scripts/verify-asset-stage.mjs` 通过：独立舞台在 Chromium 软件 WebGL 中覆盖五视角、确定性截图与 seek、颜色隔离、错误 pin、授权 GLB、陈旧加载和资源计数；不代表 Studio 中已存在模型视图或原生 GPU 验收通过。
- 在隔离 Desktop 的已保存城市依次切换“玩法 → 剧情 → 城市”，城市仍显示版本 5，创作会话历史重新出现。此次未打开实际 Game Run 或 Story 播放，未测未确认候选、相机状态及资源隔离；当前界面是“城市 / 玩法 / 剧情 / 测试”，缺少要求的模型视图。
- 隔离 Desktop Flight 探查：项目库创建菜单列出“扑翼飞行检查点”，`flight-checkpoint` 代码模板被新建表单显式过滤；可选择的布局只有“内置 City · 64 个锚点”。以扑翼模板创建隔离项目后，玩法面板报告缺少具备 `fly` 能力的区域锚点（0 个候选），保存场地与创建试玩候选按钮禁用；点击校验返回 `Mount fields, references or identifiers do not match version 1.`。这证明当前测试环境的该入口无法直接试玩，不证明所有 City 布局均不支持飞行，也不等价于官方双翼 Flight Template 或五分钟目标验收。
- `npm test --prefix packages/agent-vitals-city-game-runtime`：18 项通过，覆盖通用飞行检查点描述符注册、载具配置与兼容项合同。测试标明旧 `creator.flight-ornithopter-v1` 描述符在新注册表不可注册且为 preset-backed 兼容项；实际桌面项目是否走旧运行路径尚未验证，不能据此断言本次场地错误的根因。
- 对上述通用错误进行修复并在同一隔离 Desktop 项目重测：校验前先呈现已有槽位诊断和兼容起点要求，再执行 SDK/Host 正式校验；点击“校验场地”现显示“空中检查点……0 个候选”，不再显示泛化的 Mount 字段错误。Studio 全套 162 项测试、类型检查和 Vite 构建通过；无可用飞行锚点的实际阻塞仍未解决。
- 通过真实隔离 Desktop 的 `creator_city_layout_save` 为验收 City revision 5 捕获并保存 v3 布局，返回 64 个几何锚点。随后调用公开 MCP `creator_city_anchor_upsert`，同批请求新增一个 fly 起点及三个自带几何的 fly zone，Host 拒绝并报告 `creator_city_anchor_budget_exceeded`；查询确认城市仍为 revision 5。原因是当前 Creator 布局默认采样 64 个道路锚点，而 Host 合并布局总数上限亦为 64；未删除道路锚点或直接改数据库来规避。现有空域锚点 Host 单元测试 7 项通过，`airspace_anchors_bind_publish_and_start_a_flight_playtest` 单元测试 1 项通过（后者直接构造测试数据，试玩仅到 pending，不代表 Desktop 可玩）。
- 修复容量后，在同一隔离 Desktop Host 复测：revision 5 的 v3 布局保留原 64 个道路锚点与全部原链接，新增一个 fly 起点及三个带几何的 fly zone 成功，城市生成 revision 6、共 68 个锚点和 68 条几何；revision 5/6 的 Scene Overlay 一致且仍有三架飞机。Host 布局总上限现为 128（单次变更仍限 64，链接和快照体积限制不变），边界回归验证达到 128、拒绝第 129 个且不推进 revision。
- 通过真实 Host/MCP 在该 City 创建 `flight-checkpoint` 测试项目、定义固定翼参数并绑定三个空中检查点，绑定回执覆盖 3 个目标；发布在缺少真实预览证据时正确拒绝 `creator_release_evidence_required`。这仅证明 Host 创建和绑定，不证明已发布、真实试玩、共享飞机外观或五分钟体验。
- 真实 Desktop 启动 Flight 候选曾失败：Host 持续返回 pending，City 入口使用旧 `validateCityInstance` 拒绝含 `sceneOverlay` 的城市，最终显示无法连接。修复入口为 overlay-aware 校验并保留 digest 检验，同时在试玩 City 使用既有世界场景层加载并渲染持久 Overlay，成功后才认领试玩。相关解析、启动与场景层测试 12 项及 City 类型检查通过。
- 用更新后的隔离 debug Desktop 重启并进入 City：已越过原启动错误，看到 Creator 试玩中的双翼飞机与速度、高度 UI，暂停并退出后返回 Studio，Host 记录该试玩为 `cancelled`、无完成证据。运行开始说明加载门槛已跨过，不代表已完成赛道、通过键控、取得可发布证据、原生 GPU 指标或五分钟验收。
- 重新启动真实桌面 Flight 候选，Host 将新运行标记为 `claimed`，City 显示飞机、飞行遥测及空中检查点；在隔离自动操作中出现暂停且倒计时推进缓慢，未取得可靠的键控或完赛证据，不能标作通过。独立查询确认 City 仍为 revision 6 且持久 Overlay 仍包含 3 个实体。本次试玩尚未结束，未将截图当成成功回执。
- 焦点回归（2026-12-01）：在隔离 debug Desktop 启动飞行候选后使用 Cmd-Tab 切换焦点，再观察 City；未出现暂停面板，速度读数从 15 变为 14。按 Escape 仍可打开手动暂停，退出后返回 Studio。该检查针对窗口焦点切换；隐藏页面或挂起应用仍受原运行时限制，未证明后台持续运行或赛道完赛。
- 旧的隔离试玩运行曾过期但 Studio 持续显示进行中：取消请求事务内先更新过期状态，却在终态返回时未提交，导致更新被回滚。修复终态返回前提交后，11 项飞行交接测试通过；真实 Host 的取消请求返回 expired，数据库确认活动槽已释放，Studio 恢复“重新试玩”。
- 后续真实 Desktop 飞行候选运行到 3600 tick，客户端回报 `outcome: failure`、`next: 0`，Host 记录 `creator_minigame_failed`；没有穿越检查点或完赛证据。此为真实失败结果，不作为通关或可发布证明。复跑 City Scene Overlay Host 测试 22 项和 Studio 候选/回执/恢复测试 9 项通过，覆盖并发、过期、跨 City、精确回执、幂等、拒绝与恢复；这些仍不能代替对应的桌面交互验收。
- 复查飞行判定发现帧循环与 Creator 适配器重复将世界坐标换算成米，造成检查点判定与可见位置不一致；已改为仅由适配器换算。帧循环坐标回归、穿环计分及相关测试通过；这能解释潜在误判，但上述失败没有穿环证据，不能确认是该缺陷导致。修复后的真实桌面穿环及完整通关仍待复验。
- 在 `dev@3d2dfad6` 再次运行 `node scripts/verify-city-scene-baseline.mjs`，380/1600 × day/night 四组仍失败；380 档 `city-vice-context-facades` 与 `city-vice-context-rooftops` 仍缺失。没有更新 golden；完整输出位于本机临时文件 `/tmp/oh-agent-scene-golden-current.log`。

## Flight / Living World 六组验收执行（2026-12-01 22:43–23:10，`8b25dcc1`）

- 执行方式：Codex Desktop 会话 `01a2320f…`（`gpt-6.2-sol`）在隔离 release 包上脚本驾驶，AX/CGEvent 输入 + ScreenCaptureKit 录像；证据根 `artifacts/acceptance-2026-12-01/8b25dcc1-round1/`，含 `manifest.md` / `results.csv` / `metrics.csv` / `checksums.txt`。脚本驾驶不等于人工操作，不构成人工易用性结论。
- 构建：`8b25dcc1`（`dev`，领先 `origin/dev` 1 个未推送提交）；release 包源码二进制 SHA-256 `bad6c36e…`，隔离副本 ad-hoc 重签后为 `e25a95a1…`；macOS 26.5.2 / M3 Pro / 1512×982@2；Node 22.23.1；隔离数据目录 `/tmp/oh-agent-acceptance-8b25dcc1.KA3e4v`。
- 预检 17 项：15 通过；`golden-current` 与 `golden-e37ffe3b` 失败（即下条 G 组，不是预检缺陷）。
- F：F01/F02 通过（三轮 Host trace 均在 tick 154 计首环；round1/2 最终 `counters.next=3`）。F05 未通过：3 轮 2 次完赛（tick 1516、2731）1 次 3600 tick 超时（`next=1`，trace 仅 gate0），未达连续三次；用户在对话中同意进入下一组，F05 保留 FAIL。F06 取得 failure 与 cancelled（23:00:43→23:02:51），取消后新 run 回执未取证。F07 焦点探针记录 `changed_focus=false`，Cmd-Tab 未产生真实失焦，失焦释放未验证，需复测。F03/F04/F08 未执行。`flight-checkpoint` 仍不在「新建 Game 项目」模板列表（复现既有记录）。
- L：L3 通过——三次冷启动（23:07:29 / 23:08:40 / 23:09:55）均回到 revision 6、三实体、`sceneDigest sha256:27d2e0ed…` 一致，City revision 未推进。L2 未定论——warm 与三次冷启动各约 60s 录像齐全，但跟踪点几乎恒在投影航迹上（`path_distance_px ≤3 px`），不构成运动证据。L1 复用基线 rev6 城市（干净样本 23:10:15 才创建、未应用），L4/L5 未执行。
- G：仍失败。`77107fde` 四组通过；当前与 `e37ffe3b` 的 66 条逐区差异完全一致（规范化输出 SHA-256 `292fbc8b…`），合并后无新增漂移；380 档 `contextBuildings 3→0`、`roadEdges 550→552`、道路连通分量均为 1（端点 448→449，桥 8），1600 档三版一致（1377/1021/28/9）。golden 未更新，待产品/视觉裁决。
- A/V/T 未执行；T 仍受「F 未达三次完赛」阻塞（官方模板入口 D2 已于当日 23:26 修复，见下条）。
- 中断：23:10:51 `usage_limit_exceeded`（12/2 02:56 恢复），会话在 L2 判读与 L5 探查中终止；验收期间无代码改动，23:26 后仅做 D2 入口修复（见下条）。证据 397 MB、隔离环境 760 MB 仍在本机。
- 逐项状态与证据见 `artifacts/acceptance-2026-12-01/8b25dcc1-round1/results.csv` 与同目录 `manifest.md`。
- 2026-12-01 23:26 追加（D2）：用户裁决官方飞行模板**应出现在「新建 Game 项目」**。已移除 `GameStartForm` 对 `flight-checkpoint` 的过滤，新增组件渲染守卫（esbuild + `react-dom/server` 断言 4 个模板按目录顺序出现，恢复旧过滤时该测试失败）。验证：Studio 165 项测试、`typecheck`、`vite build` 均通过。桌面截图未复验——当前 shell 没有 Screen Recording / Accessibility 权限（`screencapture` 报 `could not create image from display`，System Events 报权限违例 -10004）。已用 `bash scripts/build-macos-app.sh` 于 23:36 重建（exit 0），新 app 二进制 SHA-256 `d7438635…`；打包进 Tauri 的 `CreatorStudio.plugin` bundle 含 4 个模板标签且不含旧过滤。因此该修复目前是组件级 + 打包级证据，仍不算桌面交互验收。可见不等于可玩：布局缺 `fly` 锚点时仍按正常链路报错，不用隐藏入口掩盖。

- 2026-12-01 23:44 追加（A 组）：真实 GLB 导入**未执行、记 BLOCKED（无权限）**。唯一公开入口是 Studio「导入模型」→ `rfd::FileDialog` 原生选择器（MCP 的 76 个 `creator_*` 工具里没有导入），当前 shell 没有 Screen Recording / Accessibility（`screencapture` 与 System Events 均被拒）。已备资产包 `artifacts/acceptance-2026-12-01/8b25dcc1-round1/input/a-kit/`：CC BY 4.0 的 `DamagedHelmet.glb`（3,773,916 B，bounds 1.89×2.00×1.80 m，5 纹理）、CC0 的 `BoomBox.glb`、三个负例，以及复刻 `creator_assets.rs::inspect_glb` 的 `check_glb.py` 和 A01–A05 执行手册。资产与负例已按宿主规则预检（wedge 通过、坏容器拒绝），但 A 组在此之前不产生任何 PASS。

- 2026-12-02 00:14 追加（A01/A03 + 工具）：辅助功能已生效（`AXIsProcessTrusted=true`），用 AX 驱动隔离 app 完成真实 GLB 导入：`DamagedHelmet.glb`（3,773,916 B，`sha256:a1e3b04d…`）经 Studio「导入模型」+ 原生选择器进入项目，rev 3→4→5（预览通过 → 提交），冷启动后 rev 5、资产条目与场景对象恢复，模型在视口中可见。为判读材质新增 `creator_scene_capture` 的可选 `camera`（capture-time 对焦、取帧后恢复，非法请求显式拒绝），实测近景帧可见直立头盔与 PBR 金属材质（`artifacts/acceptance-2026-12-01/8b25dcc1-round1/screenshots/a01-model-closeup-rev5.jpg`）。A02/A04/A05 仍未做；A01 的渲染回执以 Studio 场景预览通过 + 提交后真实视口帧为证，previewId 短生命周期未单独留存。

- 2026-12-02 00:35 追加（A04 工具与宿主校验）：`creator_assets.rs` 新增 GLB 校验单测，固定坏容器/截断/外部 URI/缺 bounds/超大 bounds/多 buffer/扩展 7 个负例的错误码（desktop workspace `cargo test … creator_asset` 3 passed）。桌面导入负例仍卡在原生 NSOpenPanel：Go-to-folder sheet 无法被脚本提交（Return 无效、AXPress row `-25206`、坐标点击不选中），`creator_operations` 无新记录、revision 仍 5，故 A04 保持 BLOCKED，缺口记 GAP-02。

时间核对。提交 `e515ff51` 的作者和提交者时间均为北京时间 2026-12-02 00:38:48。A02/A04 的原记录标注 00:50、01:05，本轮未找到可核对这两处分钟数的逐操作回执，暂保留原标签并标记待核。L2 原标注 01:15，取证时段已按回执校正为 00:34:20–00:37:21。

- 2026-12-02 00:50［原记录，时间待核］（A02 通过、A04 四项负例）：原生 NSOpenPanel 这次用 AX 行选中（`AXSelected=true`）+ Open 打通。导入第二个模型 `BoomBox.glb`（rev 5→6）→ 场景预览（提交态仍 rev 6、`scene.objects=1`，预览不写入）→ 保存（rev 7、objects 2）→ 再次保存（rev 7 不变，重复确认幂等）→ 冷启动后 rev 7 两模型恢复，A02 通过。导入负例 `invalid-container` / `truncated` / `external-uri` / 重复导入分别得到 `creator_asset_glb_invalid`、`creator_asset_glb_invalid`、`creator_asset_external_resource_denied`、`creator_asset_already_imported`，revision/assets 均不变；错误 pin 与未授权引用仍未覆盖，A04 保持 BLOCKED。A05 两个模型共存但都在原点，切换/载入中关闭/20 次装卸未做。

- 2026-12-02 01:05［原记录，时间待核］（A04 通过）：MCP 错误映射改为原样透出稳定码（`Creator payload failed schema or budget validation (creator_scene_…)`），用 release CLI 驱动 `creator_scene_preview` 补齐场景级负例。7 类负例全部拿到确切码——导入面 `creator_asset_glb_invalid` / `creator_asset_external_resource_denied` / `creator_asset_already_imported`；场景面 `creator_scene_asset_not_found`（未授权引用、错误 pin）与 `creator_scene_asset_digest_mismatch`（篡改已存字节，探测后已还原）。事后 revision 7 / assets 2 / objects 2 不变，A04 通过。

- 2026-12-02 00:34:20–00:37:21 取证（L2/L4 通过）：用 `creator_scene_capture` 的 `camera.focusObjectId` 取渲染器授权诊断坐标（`camera.target` = 对象包围盒中心），三架飞机各占一个连续的 60 秒采样窗，依次记录各自的 0/5/10/30/60s。test-plane y=49.946、biplane-west y=52.946、biplane-east y=61.446，各 5 个互不重合位置、步长符合 12/20/16 m/s 的闭合航线周期运动，L2 通过。同期 `creator_experience_list=[]`、最新 playtest 为 cancelled/failed/completed（无 claimed），三个采样窗均观察到目标飞机运动，L4 通过；“安装 Flight 后退出仍运动”因无可安装 experience 未做。像素跟踪法（`path_distance_px ≤3px`）不再作为证据。

- 2026-12-02 01:30 追加（L5 退回腿）：用 `creator_city_scene_preview` 只改 `biplane-west` 颜色生成候选（`693cd3c9…`，sceneDigest `743ad706…`），`creator_city_scene_discard` 后退回为 `discarded:true`，City 仍 revision 6、digest `27d2e0ed…`，证明退回不写入。`creator_city_scene_commit` 被拒：“live Studio renderer receipt is missing…”——确认必须有真实渲染回执。重做并确认与重启保持仍未做，L5 保持 BLOCKED。

### 2026-12-02 补充验收（进行中）

基于 `e515ff51` 的隔离应用继续验证，详细步骤、范围与回执见 [补充验收记录](../artifacts/acceptance-2026-12-02/e515ff51-round2/REPORT.md)。Studio Agent 已生成并确认保存三架不同颜色、不同闭合航线和速度的飞机；Host 读取到 City r1 的预期对象和路径，逐机运动及三轮冷启动尚未完成。另验证一架飞机局部改色确认后仅目标属性变化，冷启动后仍为 r7；未验证未变实例和相机是否重建，L5 仍未关闭。两个授权 GLB 的交替聚焦各 20 次成功，不能代替装卸和资源释放测试。四个现有视图间的未确认候选保留以及独立 Story 试玩已观察，但尚未在同一候选期间运行 Game，模型视图仍缺失。F、A05、V、T 和 G 的未决项保持开放，不改变此前失败或阻塞结论。

补充：第二个隔离 Studio 实例完成 20 轮 BoomBox 场景移除与重新加入，Host r8–r47 共 40 条连续提交回执，最终 r47 原生视口可抓帧；未对每轮渲染完成和资源释放取证，不能据此关闭 A05。另一次 F08 试玩在到期前以 `creator_minigame_failed` 结束并释放活动槽，自然过期仍未验证；当前工作树 golden 复验依旧失败且四组差异与首轮一致。详见上述补充验收记录。

A05 进一步在并行隔离 Studio 完成 20 轮 BoomBox 场景移除/重新挂载并保存（Host r8–r47 连续记录），最终视口能渲染；但缺少每轮加载完成证据、载入中关闭、租约释放及 GPU 指标，A05 仍未通过。F08 首次真实试玩在过期前失败；第二次真实试玩已在 City UI 暂停并等待至 expiresAt（2026-12-02 11:26:30.347 +08:00），自然过期后的 Host/UI 恢复尚待验证。证据见 [补充验收记录](../artifacts/acceptance-2026-12-02/e515ff51-round2/REPORT.md)。
