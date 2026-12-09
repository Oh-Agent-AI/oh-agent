# City / Game 解耦与重构执行 SPEC

> 版本：v1.0 · 2026-12-05  
> 状态：实施规格；下列现状为本地提交树及工作区静态核查，不是本次重跑测试报告。  
> 基线：`origin/dev@3928ee49`；`claude/city-game-decouple-phase1@d565be49`；本地 `feat/pr08-preset-install@9b3a8d4a`；`origin/fix/probe-env-scrub@f83c9c5b`。实施前重新比较 HEAD。  
> 关联：[内置游戏 SDK 迁移](CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC_2026-11-19.md)、[拆仓时序](CITY_REPO_SPLIT_PRIORITY_SPEC_2026-11-19.md)、[Living World RFC](OH_AGENT_LIVING_WORLD_ENGINE_REFACTOR_RFC_V1.1_2026-11-28.md)、[数据处理策略](DATA_HANDLING_POLICY.md)。本 SPEC 细化当前集成顺序，不以新文档宣称历史验收已通过。

## 1. 目标与完成定义

在一个可回滚的集成线上，让 City 通过公开 SDK、受信安装和通用运行接口使用游戏内容，保留 Living World 的独立生命周期。用户仍能启动、操作和退出现有 Flight、Driving、Mecha、Cinema；官方资源和 Creator 自由 Code Game 均能按各自权限使用。完成条件包括：

1. 独立包的安装、发现、授权、启动、实际玩法、停止、重启和卸载形成真实 Desktop 闭环。构建成功或入口立即返回成功不等于可玩。
2. 城市拥有的实体、运动、保存和恢复不依赖任何 Game Run 或游戏安装；卸载 Flight 不删除景观飞机。
3. 旧活动路径仅在对应游戏的新路径通过同构建行为与桌面回归后移除。每个游戏可单独启用、回滚和诊断。
4. Scene V2、Host 单一写入面、revision CAS、用户确认、受信渲染回执和候选隔离继续有效；不新增世界数据库或 ECS。
5. 实际通过的版本、命令、平台和证据可追溯；阻塞、失败、跳过及未执行分开记录。

非目标：一次拆分 Git 仓库、建设 Mod 市场、重写 CityEngine/Three.js、强制自由 Code Game 只能使用模板，或把 City 景观当成游戏临时对象。

## 2. 现状与必须纠正的事实

| 对象 | 已核实情况 | 处置 |
|---|---|---|
| `dev@3928ee49` | 已有 Living World、模型视图取景及四组 golden 修复；主工作树另有未提交文件 | 不把未提交文件混入集成 |
| `claude/city-game-decouple-phase1@d565be49` | 已推送；含包抽取、游戏内核、注册表和封装等大量提交，约 453 文件变化 | 在独立 worktree 分段审查；报告中的测试须绑定实际提交 |
| phase1 工作树 | 14 项在途变更：7 个暂存删除，另 7 个文件未暂存；其中包括旧运行路径和测试 | 保留原始状态；盘点依赖和测试覆盖，未经替代路径验收不得直接提交删除 |
| `feat/pr08-preset-install@9b3a8d4a` | 本地有 `preset_games.rs` 等 Host 代码；不是 `d565be49` 祖先，未查到同名远端分支 | 先保全，再从共同基线审查并集成，不能相信合并标题替代祖先和树检查 |
| `feat/pr08-registry-sealed@c43cf7d7` | 已是 `d565be49` 祖先 | 不重复合并 |
| `fix/probe-env-scrub@f83c9c5b` | 已推送，尚未进入上述两个基线 | 独立 PR 审查、回归并合入；不阻塞纯代码审查 |
| Flight sealed 入口 | 有飞行领域内核；`games/miami-flight/src/index.ts` 的默认入口是立即结束的预览壳 | 保留诚实标记；交互接线和 Desktop 玩法验收前不得宣称封装游戏可玩 |

解耦记录中“预置安装 Host 已合入”的表述须按实际集成提交修正。远端状态、工作树和上述提交可能变化，开始每个 PR 时重新核查。工作树是检出位置；合入对象是经过审查的提交及其依赖，而不是目录本身。

## 3. 目标边界与合同

| 层 | 负责 | 不负责 |
|---|---|---|
| Studio | Project / Candidate / Release、Agent 任务、人工确认、预览与安装协调 | 绕过 Host 直接写 City 或伪造渲染证据 |
| City Engine / TypeScript | 持久世界实体的运行投影、渲染、输入、帧循环、场景/相机租约；作为可信宿主实现通用能力 | 反向依赖某游戏的玩法规则或使用 Game Run 管理 City 所有实体 |
| SDK / shared runtime | 版本化 DTO、权限、manifest、公开接口与共享纯算法 | 绑定具体 Miami 游戏内容、读取宿主私有数据 |
| Game package | 游戏规则、资源、配置、输入映射及经 SDK 请求的运行行为 | 直接操作 Host 私有存储、任意绕过授权或删除 City 所有实体 |
| Rust Host | 包校验、授权、安装、持久事务、CAS、幂等和可信证据判断 | 实现游戏玩法或渲染 |

官方包与自由 Code Game 使用同一声明能力与权限边界；官方身份仅影响既有信任与分发策略。City/Game/Story 是内容，Asset Stage 和 Studio 模型是工具视图。遵循仓库数据策略：原始日志、本地数据和密钥不因包迁移而暴露或外传。

## 4. 队列与依赖

### D0 — 冻结与保全（阻塞后续合并）

- [ ] 记录目标 `dev`、phase1、Host、probe 的 HEAD、merge-base、远端追踪状态、工具链与锁文件；重新做 ancestor 和提交树检查。
- [ ] 对 phase1 同时保存 staged、unstaged 和 untracked 清单、差异及 hash；不 reset、clean、stash 或切换原工作树。含敏感数据的补丁不上传。
- [ ] 在新的隔离 worktree 建立集成分支；对 `9b3a8d4a` 建可达的本地备份引用，确认对象可读。按需要经独立 PR 推送，不把补丁误当成已交付。
- [ ] 按模块拆分 phase1 约 453 文件：合同/资产、四游戏、Host/storage、注册表/构建、测试/生成物。生成依赖矩阵和可回滚顺序；不要把未提交删除隐式纳入已验证提交。
- [ ] 建验收账本：构建 ID = 提交 SHA + dirty diff digest + 平台/依赖版本；记录结果、日志、截图/回执位置与失败项。

DoD：原工作树状态不变；四个基线均可定位；未提交删除有文件级替代映射；集成分支可重建。

### D1 — 独立 probe 修复（可并行）

- [ ] 单独审查 `f83c9c5b`，验证派生进程按既有策略清除所有 `ANTHROPIC_*` 环境变量，同时保留允许的非敏感变量；不打印环境值。
- [ ] 在注入模拟变量与空环境两种情况下运行 probe 测试、相关 Rust 检查；审查 diff 和回滚。
- [ ] 独立合入 `dev` 后把该提交纳入解耦集成线；若 `dev` 已前进，先重比对。

DoD：独立可回滚提交，测试覆盖前缀新增项；不声称它已修复其他 Agent 通信问题。

### D2 — 解耦基线与保护网（依赖 D0）

- [ ] 在干净集成线验证 phase1 的公开入口、包依赖、生成物来源与平台能力；将 90 个新增提交按职责切分或建立可回滚的依赖链，避免一次性合并未审查大改动。
- [ ] 基准：City `380/1600 × day/night` 原 golden；Scene V2/Host parity；Agent 候选/确认/撤销/CAS；Asset Stage 和 Studio 模型视图；Flight、Driving、Mecha、Cinema 入口。
- [ ] 对已有红项（包括记录中的 `city-game-mcp` 六项）在干净 `dev` 与候选提交分别复现、逐项归因；同名旧失败不能自动视为新分支无影响。
- [ ] 公共接口变动声明版本与兼容策略；既有自由 Code Game 的构建/执行不能因内容包迁移失效。

DoD：基线与候选使用明确 SHA；新增失败必须修复；对遗留失败列出精确测试、对照和影响，不靠更新 golden 掩盖。

### D3 — 合入 Host 预置安装（D0、D2；不删除旧路径）

模块：`apps/desktop/src-tauri/src/preset_games.rs`、`plugin_host.rs`、`creator_code_game.rs`、`creator_store.rs`、`lib.rs`、`tauri.conf.json`、`apps/desktop/plugins.json`；注册表与封装脚本 `scripts/{builtin-games-lib,build-builtin-games-registry,seal-builtin-games}.mjs`。

- [ ] 在隔离分支集成 `9b3a8d4a` 的必要提交；基于共同祖先比较 phase1 和 Host 两侧的注册表 schema、路径与 bundle 布局，不用直接复制同名 JSON 冒充一致。
- [ ] 为 game ID、entry、版本、build/content/manifest digest、文件路径建立唯一规范来源；验证生成产物、打包资源和 Host 读取的字节一致，六包实际 build 逐包报告。
- [ ] 校验签名/既有信任策略、digest、大小、路径、symlink 和资源范围；损坏/缺失/非法输入明确 fail closed，不能授予额外权限。
- [ ] 安装使用暂存、验证、原子发布及持久回执；定义进程中断、并发、重试、CAS 冲突与失败清理。已安装用户版本不可静默覆盖；卸载只清除对应授权范围。
- [ ] `storage.game` 明确 game、用户/工作区和 City 的作用域与迁移边界，验证跨游戏、跨 City 的权限隔离与注销；不把敏感 Host 状态暴露到包或网页。
- [ ] 使用隔离 HOME/数据库与正式构建的 `.app`，验证首次安装、再次启动幂等、用户版本保留、缺失注册表、digest 错误、损坏 CAS、并发与中断恢复；再确认真实运行时可发现安装。

DoD：Host 提交实际可由集成分支追溯；安装回执可对应包和 digest；Host 单测与真实 Desktop 证据均通过。仅 Rust 单测或 build 不算关闭。

### D4 — 四游戏可玩接线（D2、D3；逐游戏推进）

建议顺序 Flight → Driving → Mecha → Cinema；每个游戏各有独立提交、运行回执和回滚开关，不因一个包完成就删除其他旧路径。

- [ ] 对每包核实 entry 是实际玩法而非 preview shell；经通用安装注册表 → 权限校验 → 场景/相机/输入租约 → 启动 → 运行 → 停止路径接入。入口、错误、暂停/恢复和退出均可见。
- [ ] Flight：操作飞机通过检查点、计分、失败/成功、重试与结果隔离；复验失焦行为、过期 run 恢复；同一构建连续三次成功或由产品明确修改验收标准并记录。
- [ ] Driving：实际驾驶、转向、道路和桥面碰撞/通行、恢复与退出；Mecha：进入、选择、至少一个合法行动与回合结束；Cinema：启动、相机轨迹、暂停及退出后恢复城市相机。逐项记录包身份与租约释放。
- [ ] 对照旧实现核验配置、存档迁移、音频、输入、相机和玩法；不允许用模拟回执替代真实用户交互或可玩证据。
- [ ] 用户卸载/停用 Flight 后，城市景观飞机继续运动，城市 revision 与实体不被改写；Game 临时对象、相机和音频结束并释放。

DoD：四游戏各自取得真实 Desktop 证据；Flight 约五分钟 Agent 创建/个性化试玩作为单独计时目标，不能用内核单测替代。

### D5 — 受控删除旧路径（D4 对应游戏通过后）

- [ ] 为当前暂存删除的每个生产文件列出接入替代、权限等价、生命周期和调用点；为每个删除测试列出覆盖相同用户行为的替代测试及运行结果。
- [ ] 检查 CityApp 直接闭包、legacy registry/adapter、旧目录及 capability catalog；逐游戏删除后运行接口、包边界、各玩法和 Studio 回归。
- [ ] 禁止仅为满足“零 Miami 字符串”删除仍在使用的安全检查、安装记录或体验；检查语义与运行行为，不只做字符串计数。
- [ ] 老安装/存档按已声明迁移策略处理；错误可恢复；每次删除可通过独立提交回退。

DoD：替代路径真实可用且权限不弱化，旧入口/测试无孤儿，四游戏与 Living World 验收不倒退。

### D6 — 发布前集成门禁与文档（D3–D5）

- [ ] 自动化：受影响包的 typecheck、build、单测；Host 相关 Rust 测试、clippy；边界守卫；SDK/Host parity；Scene 四组 golden；代码游戏、world scene、生命周期、Flight 与驱动规则测试。
- [ ] 真机：同一构建中完成 Studio Agent → 候选 → 真实渲染 → 确认/拒绝 → CAS/回执 → 冷启动恢复；GLB/工厂模型、视图切换和资源释放；四游戏与卸载隔离。固定平台、City ID、revision、digest、时间及证据路径。
- [ ] 与 `dev` 重新比较，运行合入后的校验；明确未覆盖的 OS、GPU 和联网权限。GitHub CI 的缺席不得标为通过。
- [ ] 修正解耦审计报告中 Host 现状、sealed 壳与实际玩法、覆盖范围；保留旧失败记录，新增构建和复测结果。

DoD：所有必需门禁通过，或有明确的产品决策及其影响；不得将测试截图或无头测试单独当作闭环通过。

## 5. PR、依赖和回滚

| PR | 内容 | 前置 | 合入/回滚单位 |
|---|---|---|---|
| D1 | probe 前缀清理 | 独立 | 独立补丁 |
| D2-a | shared asset / SDK / 公开合同 | D0 | 包及适配器同批，保留旧入口 |
| D2-b | Game 领域包与边界守卫 | D2-a | 按游戏拆分 |
| D3 | sealed registry + Host 预置安装对齐 | D2 | Host/registry/打包合同同批 |
| D4-F/D/M/C | 四游戏实际接线 | D3 | 各游戏独立，可退回旧实现 |
| D5 | 删除对应 legacy | 对应 D4 真机通过 | 各游戏独立删除 |
| D6 | 集成回归与验收记录 | 前述 PR | 不将文档绿勾当作测试 |

现有分支可先作为审查来源；实施时不要求人为重写已共享历史。每个 PR 说明旧/新合同、依赖、命令、成功和失败证据、未覆盖范围、回滚方法，以及涉及的 schema、生成文件、golden 和资源变化。

## 6. 交付给开发 Agent 的执行指令

以本 SPEC 与仓库当前 `AGENTS.md` 为准，先执行 D0；保留所有用户工作树，查验分支与未提交状态。独立处理 D1；建立 D2 集成线；逐项核对 `d565be49` 的提交树与报告，并把 `9b3a8d4a` 的 Host 能力安全集成。以真实 sealed 包、授权与 Desktop 试玩完成 D3/D4，再分游戏删除旧路径。不要把 preview shell、假数据、单张截图、未运行的 CI 或构建成功视为验收通过。对无法执行的检查记录实际原因与可复现命令；遇到新的重大行为变化先提供可审查的具体证据与选择。

## 7. 进度与后续路线（2026-12-09）

> **RUN-01 未完整验收通过，未达正式发布标准。**

| 阶段 | 状态 |
|---|---|
| #71 fix(run01): Linux 正式 Flight 运行 | ✅ 已合入 dev（merge `b1d436d1`） |
| #72 City Onboarding（F16） | ✅ 已合入 dev（merge `172700c9`） |
| #73 RUN-01 未结发现（F25–F44 等） | ✅ 已合入 dev（merge `02a61196`） |

后续顺序：
1. **RUN-02 规格审查**（Flight 正式玩法、世界快照、真实通关）——下一阶段，暂不开始实现。
2. **W00**：Living World 持久化和重启恢复。
3. **W06 / COMM-02**：可信 Agent 创作与用户确认。
4. **Alpha Release**：完成目标平台发布验收。

并行推进（不阻塞 RUN-02 开发）：
- F43 Linux 网络进程累积（Linux Release Blocker）→ [#74](https://github.com/Oh-Agent-AI/oh-agent/issues/74)
- 跨平台真机验收（macOS / Windows）→ [#77](https://github.com/Oh-Agent-AI/oh-agent/issues/77)
- F42 Mecha 真机对战 → [#75](https://github.com/Oh-Agent-AI/oh-agent/issues/75)；F16 B1–B6 → [#76](https://github.com/Oh-Agent-AI/oh-agent/issues/76)；F31 诊断 → [#78](https://github.com/Oh-Agent-AI/oh-agent/issues/78)

RUN-01 Release Gate：9/12。详见 [RUN-01 验收记录 2026-12-09](RUN01_ACCEPTANCE_RECORD_2026-12-09.md)。
