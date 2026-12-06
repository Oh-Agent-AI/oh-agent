# Oh Agent Creator Studio UI/UX 2.0
## 组件迁移与工程实施规范

**版本：** V1.0（Proposed） · 2026-11-28  
**审查基线：** [`b4dd09e46e101168cd909aaca5a3af5f81a34de2`](https://github.com/Oh-Agent-AI/oh-agent/commit/b4dd09e46e101168cd909aaca5a3af5f81a34de2)，北京时间 22:48:23。  
**范围：** `apps/creator-studio/ui`、必要的 Host/MCP 合同补齐、桌面端交互验收。  
**性质：** 对固定 GitHub 源码快照的重点静态审查与迁移设计；非已实施代码。未在本地 pull、编译、运行测试或操作真机；未修改仓库。新增文件名、类型、视觉参数和测试均为建议。

---

## 0. 执行摘要

### 0.1 核心结论

当前 Studio 并不缺少三栏编辑器、会话、Agent 时间线、Preview 和决策卡；这些能力已经存在。不能把 UI/UX 2.0 做成重新搭建一套编辑器。真正问题是组件已有初步分层，但状态和动作过度集中在 `CreatorStudioApp.tsx`（1,643 行、约 122 KB 源码），多个面板通过 `activePanel`、`contentOpen`、旧 project/city scope 和额外 Story/Code Game 状态拼接，导致导航、任务、作品与预览身份容易错位。

**重构目标：保留底层 Host 权威、SDK 校验、Task/Job、Candidate、Evidence、Preview 隔离；提炼统一的工作区 Shell、作品上下文、会话上下文及预览控制器。** 先迁移现有组件，再改善视觉和交互。不能为了减少面板而删除实际能力，也不能把未实现的 Living World 功能作为可操作按钮。

### 0.2 产品体验

Session 是连续创作上下文，作品是实际被修改的对象，Task 是一次可追踪执行，Preview 是对某个基线/候选的观察，Playtest 是真实运行，Release 是独立发布物。用户默认只需：提出需求 → 查看改动 → 试玩（可用时） → 确认或退回。

### 0.3 范围和前置条件

- 以 PR01–14 已交付的实现为基础，保留 2026-11-28 后续真机 bugfix。
- 与 Living World RFC V1.1 协同，但本阶段不新增 Scene V2、动态行为、通用资产工厂，不提前拆仓或更换引擎。
- 必须修复阻碍实际 UI 的作用域、确认回执、异步切换问题；涉及后端变化时单独提交和验收，不能用前端模拟通过。
- 不采用大爆炸改造；每个 PR 都能独立运行和回滚。当前完整 Desktop E2E 尚无充分证据，不宣称已全部验收。

## 1. 实际源码盘点

下列路径除特别标注外均相对于 `apps/creator-studio/ui/src/`。行号以本 RFC 的固定 SHA 为准；实施前重新定位符号。

| 真实文件/范围 | 已有能力 | 迁移必要性 |
|---|---|---|
| `app/CreatorStudioApp.tsx` 1–1643 | 页面路由、项目草稿、City 生命周期、会话、任务、发布、选择、Preview、Host 顶栏和桥接的总装 | 高：逐职责提取，不能先删除根组件 |
| `app/useCreatorHostBridge.ts` 418 行 | Host 转发方法、校验、截图、审批、活动证据、City 诊断；通过 refs 读取现役对象 | 高：保留单实例，随后减少对具体 UI setter 的依赖 |
| `app/studioRoute.ts` | home/projects/explore/releases/evidence/workspace 六个 section | 高：保留外层 route，增设明确工作区文档身份 |
| `features/workspace/` | 分栏宽度/拖动/记忆/F6 键盘焦点；已有 16/34/50 比例 | 低：复用，不重造 |
| `features/session/` | 查询、新建、选择、重命名、归档/恢复、草稿/首选执行器 | 高：现有 scope 仅 project/city |
| `features/agent/` | Agent 选择器、Goal 输入、任务计划、执行、决策、时间线、终止、事件/证据 | 中：拆展示，保留 controller 合同 |
| `features/preview/` | WorkspacePreview、内容抽屉、场景/资产准备、Code Game 独立 Preview、对象证据 | 高：统一预览状态与入口，保持隔离 |
| `features/city/` | City 视口、草稿、归档、目标拾取 | 中：保留渲染组件并绑定作品身份 |
| `features/project/` | 项目库、Game 模板、场地/规则/场景/皮肤编辑、Candidate 发布 | 中：拆开内容导航与编辑职责 |
| `features/story/` | Story registry、剧情文档、节点/边、角色、JSON、Actor/Playtest；通过 portal 放置 Agent 区域 | 高：避免工具可见性控制任务作用域 |
| `features/library/`、`features/distribution/` | City/Build/Installation/Story 库和体验分发 | 中：保留不可变 Build 与可编辑 Project 的区别 |
| `features/evidence/` | Candidate/Build/Run/Trace/Ground 证据 | 低：复用数据模型，嵌入调试视图 |
| `contracts/`、`adapters/` 与 `sdkValidation.ts` 等 | 跨边界解析/校验/请求/安全门禁 | 高重要性、低重写必要性：不因 UI 改造改变契约 |

### 1.1 现有真实组件树（简化，非 DOM 全量）

```text
CreatorStudioApp
├─ Host toolbar/commands（connect / publishToolbar）
├─ route=home: WorkbenchHome
├─ route=projects: ProjectsPage → CatalogDetails / CatalogStart / GameStartForm / CityArchivePanel
├─ route=explore|releases: CityGameLibraryPanel
├─ route=evidence: EvidenceCenterPanel
└─ route=workspace
   ├─ SessionSidebar
   ├─ WorkspaceSplitter(sessions)
   ├─ WorkspacePreview → CityViewportPanel
   │  ├─ 正式/独立草稿/世界包/Agent 候选 CityViewport
   │  ├─ SceneTargetPicker / PreviewEntityDiagnosticCard
   │  ├─ WorkspaceContentDrawer
   │  │  ├─ ProjectPanel
   │  │  ├─ GameEditorPanel (+ CandidatePanel)
   │  │  ├─ CodeGamePreviewPanel
   │  │  └─ StoryEditorPanel（hidden 保留，内部 Agent portal）
   │  └─ CandidatePanel / EvidenceCenterPanel（反馈抽屉）
   ├─ WorkspaceSplitter(agent)
   └─ Agent aside → AgentWorkspace → AgentSelector / StudioTaskPanel
      └─ story-agent-slot（StoryEditorPanel portal）
```

当前 JSX 的 DOM 顺序是 Session → Preview → Agent，但 CSS grid 显示 Session → Agent → Preview；已有 F6 区域焦点模型。迁移时同步 DOM、视觉、键盘顺序，不能仅换 CSS。Story 工具目前有保留挂载的设计，迁移时必须先保护未保存草稿。

### 1.2 主要 UX 与代码问题（源代码可见）

| 编号 | 问题及源码证据 | 影响/建议 |
|---|---|---|
| UX01 | App L155–176：`route`、`activePanel`、`contentOpen`、`storyTool`、`codePreviewBuildId` 分别控制入口 | 同一次打开可能需要改多个状态；用明确导航动作原子更新 |
| UX02 | App L231–266：`sessionScope` 仅从 project/city 派生；`activeTaskScope` 则由 Story 工具和 Code Game workspace 另行覆盖 | 会话、任务、作品标题与 Preview 可能不一致；不能以打开抽屉决定 artifact |
| UX03 | App L280：布局记忆 key 只用 draft City/project ID；`SessionSidebar` 与 Agent props 仍以 `taskScope` 及 project/city 标题为主（L1550–1570、L1620+） | Code Game/Story 可能复用错误布局/会话显示；统一身份后再派生标题 |
| UX04 | `WorkspacePreview` 内部另有 `open: playtest|diagnostics|null` 与父层 `contentOpen/contentTab`；选中标签由多个分支推导 | 统一工具面板状态；保留同一个真实 canvas 与原有四标签回归 |
| UX05 | `StudioTaskPanel` 对非 Preview 证据提供 `acceptReview`；`useStudioTasks.confirmSave` 只接受数字 revision；Host 统一 confirm 明确不支持 code-game | Code Game 确认候选与 Task 终态不能靠文案或按钮替代；需域适配 |
| UX06 | `CodeGamePreviewPanel` 读取全局 builds.list(limit 50)，可从工作区/外部 build 打开，按 buildId 绑定 preview；查询和轮询与面板生命周期耦合 | 建立工作区/Build 浏览两种上下文；防异步旧响应覆盖当前状态 |
| UX07 | `StoryEditorPanel` 内部拥有草稿、角色、诊断与 `agentSlot` portal；App 用 `activePanel === story` 控制 scope | 关闭工具后 Agent 不能无意切回其他作品；先提取 controller/脏状态，再移除 portal |
| UX08 | `CityViewportPanel` 使用 `agentPreviewId` 作为候选视口 key；`PreparedCityBase` 仅复用布局，非实体级热更新 | UI 只保持已实现的隔离和对比；W05 才改动态实体协调 |
| UX09 | `ProjectPanel` 同时列 City、创建、导入/导出、安装/卸载；`CityGameLibraryPanel` 也查 City/Build/Installation | 按作品上下文/全局库分职责，复用读模型而非把所有数据合并成 project |
| UX10 | App 的 `guardDrafts` 用 5s 内再次点击确认丢弃；Story 脏状态另行处理 | 用明确的保存/放弃/取消对话框；每个域保留独立写入契约 |
| UX11 | CSS 由 `style.css`、`studioWorkspace.css`、`agentConversation.css` 等叠加；宽度模型 220+360+420+12=1012px，窄屏规则还涉及 1050/800/700 | 建立 Shell 统一断点与 token，先检查实际容器宽而非只看窗口宽 |
| UX12 | `hasLayout` 查任意 City revision 的 EXISTS | UI 可过滤无布局项，但不能声称当前版本可用；Host 仍需按实际 source revision 校验 |

这些是静态审查结论；UX02/03/06/07 的具体错位频率、布局溢出、GPU 性能等须通过真实桌面场景复现，不是已测得的故障率。

## 2. 目标信息架构

### 2.1 外层页面与编辑器

保留 home、projects、explore、releases、evidence、workspace 的兼容路由和 Host 顶栏命令。默认仍以项目库进入，项目库可筛选 City / Game / Story / Code Game（后者需要真实 workspace 列表能力才显示可编辑实例）。不可变 Build、Installation、Release 不能伪装为源码工程。用户看到的入口简化为「项目」「探索」「发布与安装」；证据中心可由调试或导航进入，旧深链保留。

工作区以作品身份作为主键，而非工具标签。默认左 Sessions、中 Chat、右 Preview。宽窗口保持已有 16/34/50；工作区内容宽至少 1012 CSS px 时启用完整三栏，建议 800–1011 采用折叠 Session 的双栏，<800 单栏焦点切换。实际断点以容器尺寸和真机验证为准，不硬编码成设备类型。

### 2.2 布局和交互

```text
┌ Host 顶栏：返回项目库 / 作品名+草稿状态 / 可用的试玩 / 发布 ┐
│ Sessions  │ Agent Chat                  │ Preview           │
│ 搜索/新建 │ 作品范围 + Agent 连接        │ 世界/玩法/剧情/测试│
│ 最近任务  │ 消息、进度、计划与确认卡      │ 版本/锁定/前后对比 │
│ 归档历史  │                              │ 真实画布           │
│           │ 对象引用、截图附件、输入、发送 │ 按需 Inspector   │
└───────────┴──────────────────────────────┴──────────────────┘
```

保持 11-25 已有设计中的 City/Game/Story/Tests 语义标签。标签只决定右侧显示内容，不隐式修改作品身份；如果用户确实想编辑另一作品，走显式「打开作品」事务。改动列表和代码放在当前作品的上下文工具/Debug 中，避免再建第二排主标签。

建议 Create、Play、Debug 三个体验模式，不是三套路由或数据库。Create 默认；Play 进入现有独立 Run/Preview（Code Game 不强行嵌入 WebView）；Debug 展开代码、证据、对象和技术 ID。退出后恢复会话、未发送输入、镜头和工具状态（不能恢复的 Run 明确说明）。首期可以是现有可用模式的 UI 整理，不保证所有作品均支持实时试玩。

### 2.3 组件树（目标，建议命名）

```text
CreatorStudioApp (composition root)
├─ StudioHostIntegration (唯一 host bridge / toolbar owner)
├─ StudioCatalogRoutes (既有页面)
└─ WorkspaceShell (布局/导航/键盘/响应式，无业务写入)
   ├─ SessionSidebar (纯展示)
   ├─ ConversationPane
   │  ├─ ConversationHeader / AgentSelector
   │  ├─ SessionTimeline
   │  ├─ TaskDecisionView / ReviewDecisionView
   │  └─ TaskComposer (draft + references + attachment)
   └─ PreviewPane
      ├─ PreviewHeader / PreviewCompareControls
      ├─ ArtifactPreviewSurface (city / story / code status adapters)
      ├─ InspectorDrawer (contextual)
      ├─ WorkspaceContentDrawer (已有域工具)
      └─ Evidence / Playtest drawer
```

保留 `features/` 域划分，不创建第二套 UI 包，不引入新全局状态库作为前置。先使用现有 React hooks + reducer + 窄类型 controller；同一状态只允许一个写入者。避免 context 传入超大对象导致所有画布重渲染。

## 3. 状态架构与身份合同

### 3.1 建议的最小类型（不是当前已实现合同）

```ts
type ArtifactRef =
  | { kind: 'creator-project'; projectId: string; revision: number }
  | { kind: 'creator-city'; cityId: string; revision: number }
  | { kind: 'creator-story'; storyId: string; revision: number }
  | { kind: 'code-game'; workspaceId: string; revision: string }; // 64-hex

type PreviewRef =
  | { kind: 'scene'; projectId: string; revision: number; previewId: string; worldRevision: string }
  | { kind: 'code'; buildId: string; previewId: string; runId?: string; sourceCity?: {cityId:string; revision:number} }
  | { kind: 'story'; storyId: string; revision: number; runId?: string }; // 按实际能力细化

type WorkspaceUiState = {
  artifact: ArtifactRef | null;
  mode: 'create' | 'play' | 'debug';
  tool: 'none' | 'city' | 'game' | 'story' | 'tests' | 'inspector' | 'code';
  sessionId: string | null;
  previewLock: PreviewRef | null;
  compare: 'base' | 'candidate';
};
```

`ArtifactRef` 映射现有 `TaskScope`/StudioTask artifact 合同；不要创建平行网络协议。实际 Host 使用 `expectedRevision` 与按域 ID 字段，映射层保持校验。`revision` 不进入稳定布局/会话选择 key；建议 `kind:id`（避免不同域同名 ID）。Preview 具体类型随已有实际协议，示意类型不可直接假定 story run 或 scene worldRevision 总可得。

### 3.2 状态所有权

| 状态 | 唯一 owner / 来源 | 禁止 |
|---|---|---|
| route / artifact / mode / tool | `useWorkspaceNavigation`（新，reducer） | 组件自行拼 setRoute/setActivePanel/setProject |
| Project 手动编辑草稿与 dirty | `useProjectDraftController`（新，迁移现有 applyProject/savedForms/dirtyRegions） | 表单临时挂载状态替代保存事实 |
| City 生命周期与列表 | `useCityController`（新，现有 Host 查询/操作） | 通过 seed 识别 City |
| Story 编辑草稿 | `useStoryEditorController`（新，提取现有 Panel 状态） | 隐藏抽屉自动丢草稿 |
| Code Game workspace/revision | `useCodeWorkspaceController`（新，现有 create/build/read） | 用 gameId 或 buildId 假装 workspaceId |
| Session list/draft/executor | 复用 `useStudioSessions`，扩展域由 Host 支持或兼容适配 | 用 localStorage 伪造 Host 会话 |
| Task phase/evidence/repair | 复用 `useStudioTasks` + `contracts/studioTask` | 前端自行把成功写入 accepted |
| Preview 生命周期 / lock | `useWorkspacePreviewController`（新，现有场景与 code adapter） | 旧 async 结果覆盖新 Preview |
| Entity selection | `usePreviewSelection`（新，复用 previewContext） | 只传对象名或文本引用作为授权 |
| 展开、折叠、分栏 | 复用 `useWorkspaceLayout` | 按布局宽度推断业务 scope |
| 发布/安装与审批 | 现有 Host 回执及域 controller | UI 绕过证据门禁 |

### 3.3 统一打开/切换事务

1. 确定目标 kind/id 与权限；若存在 dirty，明确保存、放弃、取消，不用双击隐式丢弃。保存失败停在当前作品。
2. 读取目标实际 revision（Code Game 为工作区 digest），不可用就显示错误并保留原作品；不以列表陈旧 revision 静默写入。
3. 递增 navigation generation；注销旧订阅或标记 stale，清空仅属旧 scope 的选区/临时预览，不自动停止仍运行的其他独立窗口。
4. 原子切换 artifact、route、默认 tool；按该作品加载 Session。任务与 Preview 各自核对 identity。
5. 恢复同一 Session 的草稿/Agent 偏好；若 revision 已改变，旧候选可查阅但不可直接确认。任务进行中切换须有明确状态提示，不能把任务移到新作品。
6. 关闭工具、切换模式只影响 UI；切换作品或主动取消才触发对应生命周期动作。打开只读世界包不赋予写权限。

### 3.4 Session 的现实边界（必须专门处理）

`studioSessions.ts` 现有 `StudioSessionScope` 只有 project/city；`useStudioTasks.ts` 对 code-game 开无 scope 会话以避开 stale sessionId；Story task 有独立 scope，但 Session 列表仍走 project/city。不能仅把 TS union 增加两个 kind 就声称后端完成。

U02 分两阶段：先让四类 artifact 的 UI 标题、task scope、选区和工作区入口一致，现有无 scope Code Game 使用真实 Host session，若不能列/恢复就明确临时会话；随后审查 `creator_session.rs`、session open/list/profile/recovery 与 Desktop 路由，必要时以独立兼容迁移扩展 typed scope，数据迁移需旧库 fixture、重启/恢复测试。Story 独立会话与 Code Game 持久恢复完成后才标记该能力通过。旧 `latestTask.expectedRevision: number|null` 对 digest 的兼容投影不能作为权威版本。

## 4. 逐组件迁移清单

下表中“目标”是建议落点，未注明新建的文件均保留现有路径（减少 import churn）。优先移逻辑而非全量重命名。所有迁移先做等价测试，再替换调用方。

### 4.1 App / Workspace / Session

| 现有组件/文件 | 操作 | 迁移目标与具体动作 |
|---|---|---|
| `app/CreatorStudioApp.tsx` | 拆分 | 只保留组合根、route dispatch、稳定 controller wiring；先抽纯派生逻辑，再抽 hooks，最后抽 JSX |
| `app/studioRoute.ts` | 保留+扩展 | section 兼容；新增 workspace navigation reducer（独立文件），不让工具面板成为 route |
| `app/useCreatorHostBridge.ts` | 保留+解耦 | 保持唯一注册及 cleanup；以窄 refs/typed actions 代替 `setActivePanel` 等；不得在不同 Pane 重复 connect |
| `features/workspace/useWorkspaceLayout.ts` | 保留 | key 迁移到稳定 artifact ID；旧 v1 布局偏好 fallback 读入，成功后写新 key |
| `workspaceLayout.ts` / `WorkspaceSplitter.tsx` | 保留+增强 | 原有比例、拖拽、双击重置、键盘 nudges；增加折叠和容器断点测试 |
| `workspaceFocus.ts` | 保留 | F6/Shift+F6 逻辑保持，折叠/弹层时跳过不可见区域、关闭恢复焦点 |
| `SessionSidebar.tsx` | 保留+瘦身 | props 改为同一 context 的 title/revision/session rows；搜索、创建、归档、恢复保留；窄屏 drawer |
| `useStudioSessions.ts` / `studioSessions.ts` | 保留+域扩展 | 草稿 debounce/flush、generation、Host 持久化；按 §3.4 做真实 scope 支持，避免新旧 Session 并行所有者 |
| `studioRestore.ts` / `startupLoad.ts` | 保留+迁移 | 旧 project 恢复机制保留；新 artifact 恢复只在 Host 能验证时启用；失败回项目库，不猜 workspace |

### 4.2 Agent Conversation

| 现有组件/文件 | 操作 | 迁移目标与具体动作 |
|---|---|---|
| `AgentWorkspace.tsx` | 保留并演进为 ConversationPane | 抽统一 header；保留浏览器演示分支/真实连接区分；移除重复“当前作品”标题，不能改执行权限 |
| `AgentSelector.tsx` / `agentDirectory.ts` | 保留 | Agent 选择迁到 composer/header；真实 capabilities、restricted 模式、不可用原因继续显示 |
| `StudioTaskPanel.tsx` | 分拆 | 将 312 行中输入/发送/队列/截图、计划卡、验收卡、原始证据抽成子组件；controller 实例不变 |
| `GoalBriefComposer.tsx` | 保留 | 仅外部复制 brief/浏览器演示；正式输入用统一 TaskComposer，不能把复制等同于执行 |
| `SessionTimelineView.tsx` / `sessionTimeline.ts` | 保留 | 继续以真实事件/任务记录渲染，复用折叠活动；不伪造聊天消息或工具成功 |
| `useTimelineFollow.ts` / `threadFind.ts` | 保留 | 跟随滚动、历史搜索、用户手动离开时不强拉回底部 |
| `useStopPhase.ts` / `useLiveRegion.ts` | 保留 | 取消状态与无障碍播报；任务取消必须等 Host terminal，不能只清空 UI |
| `AgentDecisionCard.tsx` / `AgentErrorBanner.tsx` | 保留/视觉统一 | 原子基础卡片及错误组件；错误码与可操作下一步保留 |
| `useStudioTasks.ts` | 保留+修边界 | 只一个活动 controller；订阅 generation、heartbeat 外部新任务、plan/evidence、operationId 等不改语义；新增域确认适配，不另建 task 状态机 |
| `taskCommit.ts` / `agentApproval.ts` / `useAgentActivity.ts` | 保留 | 统一 Review presentation，但外部 Agent proposal 与 Task confirm 的授权/回执分别保留；不能将两者互相替代 |
| `clipboardCopy.ts` | 保留 | 复制独立行为，不记录为创作执行 |

建议抽出的纯展示子组件：`ConversationHeader`、`TaskComposer`、`TaskPlanCard`、`TaskReviewCard`、`TaskRepairCard`、`TaskEvidenceDetails`。首轮从现有 `StudioTaskPanel` 移出 JSX/props，保留其 local state 及 `confirmSaveNow` 等回调；后续稳定后将状态提升至 controller。禁止第一步重写全部任务执行逻辑。

### 4.3 Preview / City / Inspector

| 现有组件/文件 | 操作 | 迁移目标与具体动作 |
|---|---|---|
| `WorkspacePreview.tsx` | 保留+受控化 | `open` 与父 content 状态归一为单一 tool；保留焦点返回、releaseRequest 行为、四个标签和全屏开关 |
| `WorkspaceContentDrawer.tsx` | 保留 | 只负责工具容器、关闭及焦点；域控制器在抽屉之外以免卸载丢草稿 |
| `CityViewportPanel.tsx` | 保留 | 保留 base/draft/installed/agent 渲染及 compare，先迁移到 PreviewPane slot，不触碰引擎创建/销毁时机 |
| `SceneTargetPicker.tsx` | 保留 | 选择现役引擎对象；结果带 scope/revision/previewId；Inspector 引用走结构化 targetRefs |
| `PreviewEntityContext.tsx` | 保留+移动展示 | 将诊断卡放入可折叠 Inspector；区分渲染观察、Host 校验、地面查询与未知状态 |
| `scenePreview.ts` / `sceneColliderPreview.ts` | 保留 | V1 operations 限制、preparedBase、legacy layout drift 提示；不添加 Scene V2 |
| `useAgentScenePreview.ts` / `useProjectSceneAssets.ts` | 保留 | 真实资产 snapshot、异步 cancel、digest 校验；不重复加载由父层控制身份 |
| `useColliderViewport.ts` / `projectAssetSnapshot.ts` / `projectSceneView.ts` | 保留 | 现有临时 collider、资源和场景组合；不把预览 collider 当正式物理事实 |
| `workspaceNextStep.ts` | 保留+拆派生 | 根据 artifact capability/实际数据决定主按钮；Code Game 与声明式 Candidate 分开 |
| `CodeGamePreviewPanel.tsx` | 分拆 | `useCodePreviewController` 管 build 列表、选择、source、start/stop、poll/evidence；展示为 BuildPicker、SourcePicker、PreviewStatus。外部窗口仍由 Host 负责 |
| `codeGamePreview.ts` | 保留+身份加固 | 现有 parse、绑定/清除 previewId；验证同 build 多 Preview 需求；不能退回 legacy last-writer |
| `CityDraftPanel.tsx` / `CityArchivePanel.tsx` | 保留 | 在项目库/City 工具中按需呈现；保留创建确认、archive dependency digest 与 restore |

**关键边界：** `agent-city/ui/src/viewport/CityViewport.tsx` 与 `CityEngine` 不迁入 Studio。已有 `applyPreparedLayout()` 是布局复用，不等于实体增量更新。U04 保留候选与正式世界双实例、现有 `key={agentPreviewId}` 语义；W05 再实施 Reconciler。仅工具、聊天、折叠变化不得使同一现役 viewport 重建。

### 4.4 项目库、玩法、Story、发布与证据

| 现有组件/文件 | 操作 | 迁移目标与具体动作 |
|---|---|---|
| `ProjectsPage.tsx` / `CatalogDetails.tsx` | 保留 | 最近作品、模板创建及打开的唯一主入口；真实列表项与不可编辑内容区分 |
| `CatalogStart.tsx` / `GameStartForm.tsx` | 保留+简化 | 真实模板入口直接进入 typed workspace；已修复路由、localCalls、operationId 词表保持 |
| `ProjectList.tsx` | 审计后复用/退役 | 树中存在，但本轮未全量查调用点；先查 usages，避免删除仍使用的列表 |
| `projectCatalogModel.ts` / `useProjectCatalogData.ts` | 保留 | 使用生成的 Template Registry，不另建硬编码模板数据；Code Game 列表必须有真实数据源 |
| `ProjectPanel.tsx` | 拆职责 | City chooser + City lifecycle → City contextual tools；包导入/检查/安装/导出 → content/library actions；保留原操作回调直至迁移完成 |
| `GameEditorPanel.tsx` | 保留+拆子区 | 场地及绑定为默认手动工具，规则 JSON/scene JSON/skin 放高级区；`VenueMap` 与 `mountEditorModel` 原样复用 |
| `CandidatePanel.tsx` | 保留+单实例 | 宣告式 Game 候选测试与发布；避免同时在 content/feedback 挂两个实例或重复主按钮；保留 `canAcceptCandidate` 与证据闸 |
| `StoryEditorPanel.tsx` | 拆 controller | 先提取 registry/document/dirty/diagnostics/角色选择；保留节点/边/JSON 与 `storyEditorModel`；Agent slot 迁到统一 Conversation 后才移除 portal |
| `StoryActorControls.tsx` / `StoryPlaytestPanel.tsx` / `storyPlaytestModel.ts` | 保留 | Story Actor 与创作 Agent 区分，玩家输入不能发给创作 Agent；仍用已有 Run/Installation 契约 |
| `CityGameLibraryPanel.tsx` / `cityGameLibraryModel.ts` | 拆读与动作 | 现有 city/build/install/story 查询、安装预检/提交控制抽 hook；浏览全局库；不把 Build 变成 Project |
| `ExperienceDistributionPanel.tsx` / `experienceDistributionModel.ts` | 保留 | 分发、安装等已实现入口，保留预检与版本更新确认 |
| `EvidenceCenterPanel.tsx` / `evidenceCenterModel.ts` | 保留 | 作为 Debug/Tests 与独立证据页复用；截图、Headless verdict、Ground/Trace 证据标注来源和置信边界 |
| `WorkbenchHome.tsx` / `workbenchModel.ts` | 保留 | 轻量起点；已有作品优先，保留真实最近项目/目标复制功能 |

### 4.5 不随 UI 搬动的合同及工具

保留 `contracts/{candidate,cityLifecycle,creatorProject,creatorStudio,previewContext,studioTask}.ts`、`adapters/{creatorHost,creatorHostUtils}.ts`、`sdkValidation.ts`、`embeddedGate.ts`、`cityPlanPreflight.ts`、`cityWorldOperations.ts`、`contentSnapshot.ts`、`contentPackageInspect.ts`、`installedContent.ts`、`projectCityScope.ts`、`projectSourceExport.ts`、`exportClick.ts`、`publicationSync.ts`。必要变更遵循原校验、幂等、资源与来源边界。先用依赖图检查，禁止因为新 UI 文件夹而复制这些模块。

## 5. CreatorStudioApp 的具体拆解顺序

| 现有范围（约行） | 迁移职责 | 提取目标 |
|---|---|---|
| 90–143、199–226、502–517、550–668 | City 列表/草稿/归档/打开、包读取与诊断 | `features/city/useCityController.ts` |
| 146–196、435–482、1285–1355 | route、打开工具、目标导航、脏草稿防护、Host toolbar action | `features/workspace/useWorkspaceNavigation.ts` + `app/useStudioToolbar.ts` |
| 231–285 | session/task scope、executor preference、layout key | `features/workspace/workspaceContext.ts`（纯派生）+ `useWorkspaceSession.ts`（协调现有 hooks） |
| 305–346、407–430、767–847、944–1049 | Project 表单、保存态、preview/commit、mount/skin/import | `features/project/useProjectDraftController.ts`（保留 operationId/validation） |
| 518–549、1600 附近相关入口 | Code Game create、Remix、独立 build 上下文 | `features/preview/useCodeWorkspaceController.ts`（创建复用原 Host 行；Remix 属 release controller） |
| 848–943、1212–1284 | 内容包检查/安装/卸载、导出 | `features/library/useContentActions.ts` |
| 1050–1108、322–325 同步 refs | Candidate、publication、playtest | `features/project/useProjectReleaseController.ts` |
| 671–700、1109–1211、1373–1485 | 候选场景/锁定/ready gate/选区、Agent commit | `features/preview/useWorkspacePreviewController.ts` + `usePreviewSelection.ts` |
| 1511–1643 | 页面 JSX、workspace slots、controller props | `app/StudioCatalogRoutes.tsx` + `features/workspace/WorkspaceShell.tsx` |

表中范围交叉属实际耦合（例如发布同步 refs 和 applyProject），不能机械剪切。每次提取前记录调用关系、异步 cleanup、依赖数组与 ref 更新时机；测试通过后再移动下一区块。最终组合根只负责组合与注入，不以硬性行数作为验收。目标约 300–500 行仅是可维护性参考，实际以职责清晰为准。

## 6. 关键数据流与安全边界

```mermaid
flowchart LR
  N[Workspace navigation] --> A[Artifact context]
  A --> S[Session controller]
  A --> P[Preview controller]
  S --> T[Existing Task controller]
  T --> H[Host / MCP authority]
  H --> E[Validated proposal / evidence]
  E --> P
  E --> R[Review card]
  P --> R
  R -->|explicit accept + identity| H
  H -->|receipt + new revision| A
```

### 6.1 Review 统一展示，非统一写入

| 域 | 当前事实/建议适配 | 验收 |
|---|---|---|
| creator-project Scene/Game | 现有 `creator.task.confirm_save`/Preview 校验及 Host receipt；外部 Agent approval 单独保留 | 同一 task/plan/preview/revision，完整实际场景就绪，拒绝不写入 |
| creator-city / creator-story | 复用各自 Host 确认桥和数字 revision；逐域测试实际调用，不假定所有 Preview 等价 | 草稿/正式状态分别核对，拒绝、过期、冲突正确 |
| code-game | 当前通用 confirmSave 仅数字且 Host 显式拒绝 code-game；候选 commit 为独立 CAS 内容摘要 | 通过明确 adapter 绑定 task、candidate、sealed build、tested digest、base digest、operationId；提交回执与 Task accepted/新 digest 同步，失败可恢复 |
| release / install | 独立 Host 流程，接受草稿不等于发布/安装 | 已测试候选/权限/版本/安装预检，不展示无依据成功 |

不得在前端通过 `candidate_commit` 成功后本地直接把任务标为 accepted。Code Game 需在 Host 实现可核对、幂等的 task/candidate commit 桥（或者证明现有独立入口已实现同等语义），涉及文件与 SQLite 两类存储时采用可恢复 intent/receipt，不承诺单一事务跨介质原子。没有该能力时显示明确的受限入口，不伪装完成。保留 plan/criteria freeze、审批、repair 边界；Token 统计未接入，不能展示已硬限制 Token。

### 6.2 Preview 处理规范

- 正式场景与候选场景隔离；用户确认前不能写入。`changedObjects` 来自 Host 校验，截图只作观察证据。
- `PreviewRef` 必须跟随实际 identity；同一 worldRevision 的不同 previewId 不等价。锁定时新任务只能通知有新改动，不偷偷切换；解锁后重新校验选区。
- 异步 read/poll/capture/asset load 绑定 generation + identity，切换时取消或丢弃旧结果。关闭抽屉不等于关闭独立 Preview 窗口；stop 只传确切 previewId。
- `PreparedCityBase` 继续保持独立 City 的 revision 校验、legacy drift 提示；不能扩展同 seed 为任意 City 复用依据。核对 model/layout 共享引用只读约束。
- Code Game 的 source picker 真实 City/合成 fixture 明确区分。`hasLayout` 只能证明存在某版布局，当前 revision 是否 ready 由 Host 确认；需要时独立补 `missing/stale/ready` 读合同。
- 不提前实现 live scene patch 或截屏画圈；未来 W05 或单独功能 RFC 接入同一 Preview surface。

### 6.3 Host 接线与回归

现有 `useCreatorHostBridge` 持有 projectRef/applyRef、base/draft/isolated engine refs、审批 gate、诊断和活动回调；保留一次注册。App 只对 Host 公开已确认的动作。新增或变更 Host method 必须同时核查：MCP spec + 权限、Host dispatch、headless/Studio-present 分支、`apps/desktop/plugins.json` localCalls/预算、UI adapter/parser、真实桌面按钮。PR14 曾出现 localCalls 漏注册和冒号 operationId 被 MCP 拒绝，必须将二者加入 smoke test。Host toolbar command 与页面内操作调用同一 navigation action；不能仅改变 `activePanel` 忘记进入 workspace route。

## 7. 视觉组件与交互规范

### 7.1 视觉系统

现有 CSS 是浅色偏绿（`studioWorkspace.css` 示例：#d8e3de 边框），不在本阶段默认强制切换暗色。建议以当前风格提炼 token，支持已有主题能力时再扩展。使用 `--studio-surface`、`--studio-surface-raised`、`--studio-text`、`--studio-muted`、`--studio-border`、`--studio-accent`、`--studio-focus`、`--studio-danger`；8px 基础间距体系（紧密区 4px）；普通 UI 13–14px、辅助 12px、标题 15–16px，随系统缩放验证；默认控件高度 32px，键盘可达。参数均为待设计验证的起点。

迁移顺序：先在 Shell 范围新增 token，逐步替换 `style.css` 和 `studioWorkspace.css` 的重复选择器；然后整理 `agentConversation.css`、`workspacePreview.css`、`projectsPage.css`，避免全局 `.panel`、`.actions` 等影响其他路由。保持语义状态文本、焦点环、对比度。新增 icon 必须有可访问名称，禁止仅依靠颜色区分已保存/候选/失败。

### 7.2 屏幕级验收状态

| 状态 | 界面行为 |
|---|---|
| 无作品 | 项目库明确创建/打开入口，不显示可发送但无目标的 composer |
| 连接未就绪 | 保留草稿，显示真实原因，禁用执行而非清空输入 |
| executing | 时间线展示已有事件，主输入支持已存在的排队规则；停止后等待 terminal |
| awaiting-review | 单一对应域的确认卡，能查看改动与证据；未 ready/过期/冲突明确禁用原因 |
| Preview locked | 标出锁定 identity、提示新候选，主动解锁才切换 |
| build failed / test failed | 明确失败或 inconclusive，提供恢复原指令/可用修复；不混淆 executionOk 与 verdict |
| Play | 明确 Run/Preview 来源、退出与返回创作，现有独立 Code Game Preview 不冒充嵌入画布 |
| Debug | 原始 ID、JSON、证据来源、Host disagreement、测试记录；不挡住普通用户默认界面 |
| 重启/切换 | 保留已实现的草稿与布局恢复，其他能力标注尚不可恢复，不静默绑定过期对象 |

## 8. 文件结构（建议新增，保留原 feature 目录）

```text
src/
  app/
    CreatorStudioApp.tsx                 # 现有组合根
    StudioCatalogRoutes.tsx              # new
    useStudioToolbar.ts                  # new
    useCreatorHostBridge.ts              # existing, single owner
  features/
    workspace/
      WorkspaceShell.tsx                 # new
      workspaceContext.ts                # new, typed pure selectors
      useWorkspaceNavigation.ts          # new
      useWorkspaceSession.ts             # new coordination, not duplicate ledger
      useWorkspaceLayout.ts              # existing
      WorkspaceSplitter.tsx              # existing
      workspaceLayout.ts / workspaceFocus.ts
    agent/
      AgentWorkspace.tsx                 # existing pane
      TaskComposer.tsx / TaskPlanCard.tsx / TaskReviewCard.tsx  # new extracted views
      StudioTaskPanel.tsx / useStudioTasks.ts                 # existing
    preview/
      WorkspacePreview.tsx / WorkspaceContentDrawer.tsx      # existing
      useWorkspacePreviewController.ts / usePreviewSelection.ts # new
      useCodePreviewController.ts / useCodeWorkspaceController.ts # new
      CodeGamePreviewPanel.tsx           # existing view
    city/useCityController.ts            # new
    project/useProjectDraftController.ts # new
    project/useProjectReleaseController.ts # new
    story/useStoryEditorController.ts    # new
    library/useContentActions.ts         # new
  contracts/ / adapters/                 # existing
  styles/studioTokens.css                # new scoped tokens
```

不要一次性创建所有空文件；随 PR 提取，保持每个 PR 可用。新增 hooks 以实际业务边界命名，若发现已有等价实现先复用。不要引入强制目录层级或把 runtime 逻辑搬进 `ui`。

## 9. U00–U08 实施计划（可直接拆 PR）

| PR | 改造内容/主要文件 | 退出条件 |
|---|---|---|
| U00 | 冻结 SHA；记录真实页面/截图、调用链、组件树、依赖；复跑现有 browser guard 与桌面关键链路；记录 B01–B07、UX01–12 | 基线台账、可复现缺陷、测试与路由矩阵；无新 UI 功能 |
| U01 | `WorkspaceShell` + `workspaceContext` + navigation reducer；提取现有 JSX；`workspaceLayout`/CSS 断点、dirty guard；先等价后改布局 | 三栏/F6/全屏/窄屏无回归，所有打开入口一致；现役 canvas 不因工具开关重建 |
| U02 | `useWorkspaceSession`、`SessionSidebar`、`useStudioSessions`、Host scope 审查；Story/Code Game 明确 artifact context 与恢复 | 4 类作品的标题/任务/Session 正确绑定；若后端未支持某类恢复则显式受限，不能标记完整通过 |
| U03 | 拆 `StudioTaskPanel`、统一 composer/时间线/决策卡；修 Code Game 确认桥及 receipt（单独 Host commit）；取消/外部任务刷新 | 无虚假 accepted，数字/digest 正确分流，候选/任务/回执一致，重试幂等 |
| U04 | `WorkspacePreview` 受控工具状态、场景 controller、Code Preview controller、Create/Play/Debug；保留布局复用/对比/锁定 | 工具切换不重建正式视口，A/B Preview 不串线，stop 精确，旧异步响应失效，退出恢复 |
| U05 | `usePreviewSelection`、InspectorDrawer、`PreviewEntityContext` / `SceneTargetPicker` 迁移 | 对象选取、定位、结构化引用、过期拒绝；只显示现有能力（不做虚假动态组件） |
| U06 | Project/City/Story/Library 域 controller 提取，内容入口归一、Template/Build/Installation 关系明确 | City/Game/Story/Code Game 创建/打开/Remix/安装入口真实，脏草稿保护，旧深链可用 |
| U07 | scoped tokens、按钮/卡片/输入/提示/空状态统一；CSS 选择器收敛 | 真实桌面 4 尺寸与系统缩放截图检查，键盘访问/对比度，其他路由不回归 |
| U08 | 回归矩阵、Native WebView E2E、验收记录和 rollback 演练 | 真实操作日志、Host/MCP 返回与截图对应；未运行用例不得标 passed |

依赖：U00 → U01 → U02 → U03 → U04 → U05 → U06 → U07 → U08。U05/U06 的纯展示设计可并行准备，但它们触碰相同 App/Preview/Story controller 时必须串行合并。U07 token 可早期准备，但最终视觉收敛放后。每个阶段独立提交，禁止将所有抽取和样式重写堆到同一个 PR。

### 9.1 PR 交付模板

每个 PR 记录：基线/提交 SHA、原组件→目标组件映射、行为保持点、新增/修改 Host 合同、状态 owner、测试命令及实际输出、真实桌面操作、失败与未跑项、回滚步骤。涉及数据库 schema/本地偏好变更，先加向后兼容读取；回滚不得丢草稿或正式作品。先保留旧组件 wrapper / adapter 直到所有调用迁移，不长期维护两套 editor。

### 9.2 U00 前置门禁

- B01：Code Game 的 candidate CAS 与 Task 确认分流；UI 的确认/接受文案必须准确。
- B02：`acceptance_candidate_chain.rs` 中 `counterAtLeast(errors, 0)` 不能证明零错误；改等值并证明计数实际可用；真实 City snapshot 单独测。
- B03：Code Game capability-based installation 与声明式 Mount 分开。
- B04：已有静态 collider 桌面闭环与 Code Game 数据面验证不等于完整 E2E。记录最新实际 UI 可用性。
- B05：holdMs 和跨进程锁已修，不重复建设；回归输入/停止。
- B06：Token 预算统计尚未接入、修复范围有限，不给不真实的 UI 状态。
- B07：Code Game 跨重启会话、工作区列表、真实 scope 支持属于 U02/03 的必要接线或明确受限项。

UI 纯展示工作可以先做；进入 U03/U04 实际确认与预览链路前必须关闭相应阻塞。Living World W00–W06 接续前，确保共用入口绿灯。

## 10. 回归测试与真机验收

### 10.1 复用现有测试

| 现有测试文件（`apps/creator-studio/ui/tests/`） | 迁移后保持/补充 |
|---|---|
| `studio-route.test.ts`, `workspace-layout.test.ts` | 路由/布局；新增 artifact navigation reducer、key 兼容、折叠/焦点 |
| `studio-sessions.test.ts`, `studio-task.test.ts` | Session 恢复、Task 状态/验证；新增四域 scope、数字/digest、确认回执、异步切换 |
| `sessionTimeline.test.ts`, `threadFind.test.ts`, `timelineFollow.test.ts`, `stopPhase.test.ts` | 事件折叠/搜索/滚动/停止保持 |
| `agentDirectory.test.ts`, `agent-approval.test.ts`, `clipboard-copy.test.ts` | Agent 能力、授权、外部复制/审批不回归 |
| `preview-context.test.ts`, `scene-preview.test.ts`, `scene-collider-preview.test.ts`, `project-asset-snapshot.test.ts` | Preview ID、隔离、资产及场景校验；新增 lock/stale、同一视口生命周期 |
| `code-game-preview.test.ts`, `city-game-library.test.ts`, `project-city-scope.test.ts` | 绑定 ID、source/filter、安装关系；新增 out-of-order poll、scope 切换 |
| `story-editor.test.ts`, `story-playtest.test.ts`, `mount-editor.test.ts` | Story 草稿/角色/玩法绑定规则保持 |
| `candidate.test.ts`, `evidence-center.test.ts`, `publication-sync.test.ts`, `experience-distribution.test.ts` | 门禁、证据、发布/安装不回归 |
| `sdk-validation.test.ts`, `embedded-gate-lockstep.test.ts`, `creator-host.test.ts`, `creator-project.test.ts` | Host/SDK authority、descriptor lockstep；新操作真实调用 |
| `project-template-catalog.test.ts`, `city-lifecycle.test.ts`, `startup-load.test.ts` | 模板、生命周期、加载及恢复 |
| 其他已存在的内容、导出、世界操作测试 | 全量保留；不能因未列出单个文件而跳过 |

现有 `scripts/verify-creator-city-navigation.mjs` 已覆盖 synthetic browser 的 City navigation、patch confirmation、四标签、隔离场景 preview、镜头定位和拒绝不写入；扩展现有脚本或新增独立 workspace UX browser guard。保留现有四标签语义，若改标签明确更新规范与测试。合成 Host/browser 证据不是 Desktop 真实验收。

建议新增单测：`workspace-context.test.ts`、`workspace-navigation.test.ts`、`workspace-preview-controller.test.ts`、`workspace-review-adapter.test.ts`；命名仅建议，优先扩充已有测试。运行 `npm test --prefix apps/creator-studio/ui`、`npm run typecheck --prefix apps/creator-studio/ui`（仓内已有 tracker 用法）、实际 build、`node scripts/verify-creator-city-navigation.mjs`（需 Playwright 和 Vite 环境）；改 Host 时追加实际 cargo test/clippy、descriptor guard。U00 先核对 package scripts/工作目录，不假定所有环境依赖已安装。

### 10.2 验收矩阵

| ID | 操作 | 必须满足 |
|---|---|---|
| UX-T01 | 项目库创建 City、声明式 Game、Story、Code Game | 进入对应 artifact 工作区，不落在错误 route；Host 返回真实 ID |
| UX-T02 | Code Game 模板创建→构建→Preview | operationId 词表合法；localCalls 真实授权；构建选择匹配 workspace |
| UX-T03 | 同一作品切换两 Session | 各自草稿、任务、首选 Agent、目标正确；旧响应不串线 |
| UX-T04 | 从 City 切 Story、关闭剧情工具、继续发送 | 不因关闭工具改变当前 story artifact；显式切换才改变作用域 |
| UX-T05 | 从 Code Game 切回已有 Project/City | codeGameWorkspace 不隐式覆盖新任务；标题、会话、任务一致 |
| UX-T06 | 有未保存 Game/Story 草稿时离开 | 保存失败仍停留；放弃明确确认；取消保持原工作区 |
| UX-T07 | Agent 执行/停止/重试 | Task/Job 同 terminal；新计划清旧 cancel/failure；草稿和证据不丢 |
| UX-T08 | 外部 Pull Agent 生成 scene collider | Host changedObjects → 候选实际显示；确认前基线不变；确认仅写一次 |
| UX-T09 | Code Game 候选经过测试后确认 | digest CAS、真实 Task 终态、receipt 重放、新 workspace revision；不把 review 接受当作发布 |
| UX-T10 | A/B Preview、锁定旧候选、生成新候选 | 锁定视图不跳转；选区 stale；确认前提示；stop 不影响另一窗口 |
| UX-T11 | 在 Story/City/Tests/Inspector 之间开关工具 | 同一基础 CityEngine 实例不重建，镜头和选区在有效 scope 时保留 |
| UX-T12 | 对象定位、引用、过期后发送 | 引用带 previewId/版本；过期拒绝或要求重选；不能仅拼文本 |
| UX-T13 | 真实 City 缺布局/旧布局及 synthetic source | 不虚构可用布局；Host 验证当前 revision；fixture 明确标注 |
| UX-T14 | Create→Play→返回 | 退出/停止走真实 run；回到原会话与输入；不强制切换主 City |
| UX-T15 | Story 玩家对话与创作 Agent | 明确收件对象、actor 与 creator 隔离；未安装/无可用 Agent 显示真实阻塞 |
| UX-T16 | 发布/安装/Remix | 不绕过 Candidate gate；独立源码草稿；安装不覆盖 City；声明式与 code 分开 |
| UX-T17 | 重启并恢复 | Host 支持的范围准确恢复；不支持的 Code Game/Story 场景明确提示，不能标完整通过 |
| UX-T18 | 1440/1280/1024/800 CSS px 和系统缩放 | 无横向溢出、键盘 F6/Shift+F6 与 splitter 可用，弹层焦点恢复；依据实际内容宽调整 |
| UX-T19 | 快速切换、关闭、失败重试 20 次 | 无重复订阅/轮询/监听器；资源释放；没有旧异步回写 |
| UX-T20 | 浏览器演示模式 | 明确 fixture/演示；不展示已执行真实 Agent 或发布成功 |

记录实际设备、窗口/内容尺寸、应用 build/HEAD、测试作品 identity、操作顺序、Host/MCP 回执、日志/截图、pass/fail/blocked/not-run。性能基线在 U00 实测：首次可交互时间、Session 切换时间、工具开关时引擎创建/销毁次数、Preview 加载时长、事件订阅数。后续不将主观“流畅”当作测试；建议目标为同作品工具切换零额外 engine 创建、相同 scope 不重复订阅、无明显回归，其余预算根据实测制定。

## 11. 与 Living World RFC V1.1 的衔接

U 系列交付的是编辑器交互与组件边界，W 系列交付世界能力。现有 SceneDraft V1、资产导入、静态对象、只读 City 和独立 Code Game Preview 是 U 系列真实基础；动态飞机、路径跟随、程序建模、实体级热更新仍属于 W 系列。

| U 系列成果 | W 系列接入点 |
|---|---|
| 统一 Artifact/Session/Preview context | W01/W03 动态实体与持久化 City scope |
| Inspector + typed targetRefs | W01/W04 组件属性、行为参数展示 |
| Preview controller / evidence 绑定 | W05 Reconciler，保持正式世界与候选隔离 |
| Task Review / domain receipt | W03/W06 动态 City 确认、版本和回执 |
| Content Library 真实目录 | W02 Asset Registry、W07 内容独立化 |
| UI scoped tokens / slots | W08 程序化资产工具入口 |

不为未来功能制作不可用按钮，除非明确标“未实现”的设计预览，不进入可交付产品。W00 重新核查 U08 基线，避免为未来实体模型重复改 UI。

## 12. 源码与设计文档索引

固定 SHA：<https://github.com/Oh-Agent-AI/oh-agent/tree/b4dd09e46e101168cd909aaca5a3af5f81a34de2>。

- [CreatorStudioApp](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/app/CreatorStudioApp.tsx)（L146–285 scope/nav，L435–482 guard/open，L1109–1211 scene review，L1511–1643 render）
- [Host bridge](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/app/useCreatorHostBridge.ts)
- [Session scope](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/session/studioSessions.ts) / [Session controller](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/session/useStudioSessions.ts)
- [AgentWorkspace](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/agent/AgentWorkspace.tsx) / [StudioTaskPanel](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/agent/StudioTaskPanel.tsx) / [useStudioTasks](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/agent/useStudioTasks.ts)
- [WorkspacePreview](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/preview/WorkspacePreview.tsx) / [CodeGamePreviewPanel](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/preview/CodeGamePreviewPanel.tsx)
- [CityViewportPanel](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/city/CityViewportPanel.tsx) / [scenePreview](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/preview/scenePreview.ts)
- [StoryEditorPanel](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/story/StoryEditorPanel.tsx) / [GameEditorPanel](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/project/GameEditorPanel.tsx) / [CandidatePanel](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/project/CandidatePanel.tsx)
- [ProjectsPage](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/project/ProjectsPage.tsx) / [CityGameLibraryPanel](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/library/CityGameLibraryPanel.tsx)
- [workspaceLayout](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/features/workspace/workspaceLayout.ts) / [studioWorkspace.css](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/apps/creator-studio/ui/src/app/studioWorkspace.css)
- [Host Task confirm](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/crates/agent-vitals-mcp/src/mcp/creator_session.rs#L2193-L2230) / [browser regression](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/scripts/verify-creator-city-navigation.mjs)
- [11-25 Agent Editor Component Design](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/docs/CREATOR_STUDIO_AGENT_EDITOR_COMPONENT_DESIGN_2026-11-25.md)（会话中心三栏、交互目标）
- [11-25 Workspace IA](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/docs/CREATOR_STUDIO_WORKSPACE_INFORMATION_ARCHITECTURE_2026-11-25.md)（画布、内容抽屉、Agent 与反馈）
- [Creator Studio PR tracker](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/docs/CREATOR_STUDIO_REFACTOR_EXECUTION_PLAN_2026-11-27.md)（真实验收与边界）
- [Living World RFC V1.1](https://github.com/Oh-Agent-AI/oh-agent/blob/b4dd09e4/docs/OH_AGENT_LIVING_WORLD_ENGINE_REFACTOR_RFC_V1.1_2026-11-28.md)（W 系列后续）

## 13. Codex 执行指令

先阅读本规范、仓库 AGENTS.md、11-25 设计文档和最新 PR tracker。核对 `dev` SHA 是否变化；基于实际代码重新检查组件调用点、Host 路由、测试命令和现有 UI 截图。先做 U00：输出组件依赖图、路由和状态矩阵、真实交互缺陷及可运行测试基线。再按 U01–U08 顺序逐步迁移。不要将新组件名称当作架构目标，不重复建设既有 splitter、Session、Task、Candidate、Preview 或 SDK。不提前开发 Living World 功能，不重写渲染引擎，不新增无依据的 UI 能力。所有确认、发布、安装、身份判断和权限以 Host 真实回执为准。每次提交保留测试、旧数据兼容与回滚记录。U08 真机验收后，再启动 Living World W00。

**最终产品验收：** 用户打开任意已支持的可编辑作品，明确看到正在创作哪个作品、当前 Session 与 Agent；可以发出任务、看到对应的真实改动、检查/试玩、确认或退回；切换作品和模式不会串线或丢草稿；技术 ID 和底层证据按需可见。任何未实现的操作都明确受限，不能靠 UI 占位完成验收。

**审查局限：** 本文已获取固定 HEAD 的完整路径树、重点组件实现、App 主要状态/函数与渲染树、Host bridge 主要合同和 11-25 设计文档。部分小组件、CSS 全量级联、全部 Host 端点与测试执行尚未逐行/实机验证；U00 须补充调用关系、运行证据及最终实际文件迁移图。未进行代码修改或测试运行。
