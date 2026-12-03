# Oh Agent Local Coding Workspace 与文件监听架构审查 RFC

> **状态**：架构评审草案（供开发拆 PR，不代表功能已实现）  
> **审查基线**：`Oh-Agent-AI/oh-agent` 的 `dev`，提交 `5f688dac08410367536d51b8e9a8848db99beb22`  
> **日期**：2026-11-30（北京时间）  
> **对象**：Agent Vitals Runtime、Desktop Host、Creator Studio、ACP/Creator MCP、City/Game/Model SDK  
> **方法**：逐文件静态代码审查、现有开发文档与 RFC 对照。本轮未在本地检出完整仓库，未执行 Rust、UI、GPU 或 macOS 真机测试；文中验收指标为建议目标，不是既成事实。

## 0. 执行结论与需要拍板的事项

**结论一：底层文件监听已经存在，而且是生产级方向的实现。** Rust `notify 6.1` 已由桌面端通过 `agent-vitals-runtime/watcher` feature 启用，支持递归监听、注册根动态替换、去抖、路径归属路由、监听健康状态、失败退化和周期对账。它现在服务于 Agent 会话事实摄取与 Skills 缓存失效，**还不是本地源码工作区的文件事件协议**。

**结论二：不能简单把游戏文件夹注册成现有 `FactsSource`。** 现有 `WatchRegistry` 区分会话事实根与缓存根；`WatchCallback = Fn()` 不携带变更路径和动作；公共去抖为 1.2 秒、最长 5 秒，30 秒冷却属于会话同步路径。项目代码需要路径级事件、专属过滤/去抖、构建失效追踪和增量热更新。直接混入 SourceGraph 会破坏它的职责边界。

**结论三：当前 Code Game Workspace 不是“打开任意本地 Git 项目”。** 它由 `workspaceId` 解析到 Agent Vitals 自有 `data_home`，写文件使用 CAS，候选是复制目录树，提交时切换整个托管基线树；候选复制会排除 `.git`。该机制适合托管模板项目，但**不得直接对用户仓库根目录运行整树替换**。

**结论四：ACP 默认仍是只读提案模式。** 当前 `session/new.cwd` 是系统临时目录；提示词要求 “Analyze only and propose content operations”，Studio 默认执行 `mode: "restricted"`。这与“Codex/Claude Code 在用户选择的文件夹内原生 Coding、通过 MCP 操作 Studio 预览”存在接口缺口。

**产品决策建议**：把 **Local Coding Workspace** 作为 Studio 的一等工作区；将“从模板/Remix”和“打开文件夹/Git 项目”设计为**同一 Game 品类的创作入口**，不另设 Code Game 品类。Agent 的原生文件/终端/Git 工具负责写源码；Studio MCP 负责游戏引擎、Scene、Model Stage、Build/Test/Preview 与正式发布；Host 负责授权和可信证据。

**命名修正**：现有《Studio Agent MCP Execution RFC》已经定义 `COMM-03 = W03 + W05.4 City 可见候选闭环`、`COMM-04 = Code Game Tool Loop`。因此此前口头建议把本地工作区称为“COMM-03”会冲突。本 RFC 采用 **`WORKSPACE-01` 至 `WORKSPACE-07`**，与 COMM、W、PROC 任务并行管理。

### 决策表

| 决策项 | 建议 | 理由 |
| --- | --- | --- |
| 本地项目是否必须迁入 Vitals 数据目录 | **否**；原位置打开，独立记录 Workspace 身份 | 保留用户现有 Git、工具链和第三方资产路径 |
| 文件系统是否为权威源 | **是**，对 Local Coding Project；托管模板继续用 Host Registry | 防止编辑器内存状态和磁盘源代码双主 |
| 代码写入是否每次弹 W06 确认 | **否**；显式授权的本地开发范围内直接编辑；正式安装/发布仍确认 | 代码编辑效率与正式内容安全分别管理 |
| 是否让 Agent 必须通过 MCP 修改所有源码 | **否**；原生 Coding 工具优先，MCP 负责 Studio 领域操作 | 避免重造 IDE，也兼容 Codex/Claude Code |
| 是否把游戏源文件接入 SourceGraph ingest 根 | **否**；建立用途独立的 Workspace Watcher | 不污染日志事实摄取、计费与同步冷却 |
| Git 是否必须存在 | **否**；存在时提供一等支持，不存在时提供有限文件快照/差异 | 不提高新手与模板项目门槛 |

## 1. 审查范围、实际代码与证据级别

本审查针对 `dev` 的以下代码路径；链接固定在本次审查提交，避免之后 `dev` 前进而改变行号：

| 领域 | 源文件与关键位置 | 代码事实 |
| --- | --- | --- |
| 监听实现 | [`agent-vitals-ingest/src/ingest/watch.rs`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/crates/agent-vitals-ingest/src/ingest/watch.rs#L1-L22) | 可插拔 `notify`、路由、去抖、waker、回调、健康、监督者 |
| 监听根与安全 | [`agent-vitals-query/src/sources/watch_topology.rs`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/crates/agent-vitals-query/src/sources/watch_topology.rs#L1-L65) | 唯一监听拓扑，事实源/缓存根、来源与拒绝原因 |
| Desktop 接线 | [`apps/desktop/src-tauri/src/lib.rs`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/apps/desktop/src-tauri/src/lib.rs#L2073-L2127) | 运行时注册 Source Watcher 并启动同步 tick |
| Feature 与依赖 | [`agent-vitals-ingest/Cargo.toml`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/crates/agent-vitals-ingest/Cargo.toml) / [`desktop/Cargo.toml`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/apps/desktop/src-tauri/Cargo.toml) | `notify 6.1` 可选依赖；Desktop 开启 `watcher` |
| 托管 Code Workspace | [`creator_code_workspace.rs`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/crates/agent-vitals-mcp/src/mcp/creator_code_workspace.rs#L1-L16) | `workspaceId`、内管路径、CAS、固定 Runner、字节/时间预算 |
| Code Candidate | [`creator_code_candidate.rs`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/crates/agent-vitals-mcp/src/mcp/creator_code_candidate.rs#L1-L44) | 隔离目录、全树复制、审阅冻结、CAS 提交和 crash recovery |
| Agent ACP 执行 | [`creator_agent_executor.rs`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/crates/agent-vitals-mcp/src/mcp/creator_agent_executor.rs#L88-L129) | JSON Proposal-only 默认提示词与受限工具面 |
| ACP CWD 与能力 | [同文件 `connect()`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/crates/agent-vitals-mcp/src/mcp/creator_agent_executor.rs#L834-L879) | `cwd=temp_dir()`；client FS/Terminal 能力 false；restricted 模式 |
| Studio Task | [`useStudioTasks.ts`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/apps/creator-studio/ui/src/features/agent/useStudioTasks.ts#L190-L259) | 默认 Plan、快速批准、restricted execute |
| 既有通信 RFC | [`docs/OH_AGENT_STUDIO_AGENT_MCP_EXECUTION_RFC_2026-11-29.md`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/docs/OH_AGENT_STUDIO_AGENT_MCP_EXECUTION_RFC_2026-11-29.md#L304-L345) | `COMM-01..07` 已占用，需保持任务编号稳定 |

**证据分级**：源文件中存在且已接线的逻辑记作“代码具备”；仅有接口或文档的能力记作“部分”；未找到贯通的调用链记作“未建立端到端证据”。这不等于声称代码在所有平台通过测试。作为补充，仓库 [P2 Watcher 产品评审](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/docs/P2_WATCHER_PRODUCT_REVIEW.md) 记录了既往 macOS 原生事件验收，不能替代本次 HEAD 的复跑。

## 2. 当前文件监听架构——能复用什么，不能复用什么

### 2.1 已经落地的工作链

```mermaid
flowchart TD
    A["Codex / Claude / DSH 会话目录变更"] --> B["notify 递归文件事件"]
    B --> C["WatchRouter + Debouncer"]
    C --> D["TickWaker: 指定 Harness"]
    D --> E["SourceGraph 扫描 / 指纹对账"]
    E --> F["事实摄取 / SQLite / UI"]
    C --> G["watch-only 缓存失效"]
```

`watch.rs` 文件开头明确写出：Watcher 是**提早唤醒**同步轮询的机制，SourceGraph 的目录扫描和指纹对账仍是事实权威，Watch 线程不直接更新 DB。这样即使文件事件丢失，也能被周期扫描修复。

当前参数：

| 参数 | 代码 | 适用语义 |
| --- | --- | --- |
| 常规去抖 | `DEBOUNCE = 1,200 ms` | 合并频繁会话日志写入 |
| 最长去抖 | `MAX_DEBOUNCE = 5 s` | 避免持续写入导致永久不派发 |
| 会话同步冷却 | `WATCHER_SYNC_COOLDOWN = 30 s` | 限制事实同步的 CPU 成本；运行时可动态延长 |
| 轮询兜底 | 默认 300 s 重 tick | 事件遗失后的最终一致性 |
| CacheOnly 回调 | `Arc<dyn Fn() + Send + Sync>` | 缓存失效；**无变更路径参数** |

**重要细节**：30 秒冷却只作用于 watcher 唤醒后的**会话事实同步**。`watch-only` 回调走事件批次去抖后直接执行，不应笼统描述为“一切文件更新最多 30 秒一次”。但其回调没有相对路径/事件类型，也不适合直接完成精细 HMR。

### 2.2 路径安全与动态拓扑做得比较完善

[`validate_descriptor()`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/crates/agent-vitals-query/src/sources/watch_topology.rs#L125-L193) 拒绝相对路径、根目录、整个用户 Home、`..` 等；内置目录额外做符号链接逃逸检查；用户显式批准的自定义根可以在 Home 外。监听拓扑在 Desktop 中从统一 `watch_topology()` 投影而来，变更通过 `WatcherHandle.replace()` 热插拔，而不是重启应用。

现有默认根来源包括 `~/.claude/projects`、`~/.codex`、WorkBuddy、DSH，以及 home 相对的 Skills 根。**项目工作目录下的 `./skills` 根明确被默认监听投影跳过**，这再次说明它不是通用 IDE Workspace Watcher。

### 2.3 为什么“直接注册项目目录”还不够

1. `WatchRootClass::FactsSource` 仅允许受支持的执行环境；游戏项目不是摄取源。
2. `WatchRootClass::CacheOnly` 虽有回调，但回调签名为 `Fn()`；无文件名、动作、rename old/new、时间与因果标签。
3. `is_noise_path()` 只过滤 `.DS_Store`、`.tmp`、`.swp`、`~` 等；**不是**针对 `node_modules`、`dist`、`.git` 的大项目事件过滤器。
4. SourceGraph 的重 tick 并非 TS 构建队列，不认识模块依赖、HMR 失效域或 build generation。
5. Source Watcher 所在 crate 是 `agent-vitals-ingest`（L5），把 Game Build 逻辑放进去会破坏现有分层。
6. Host 当前向 UI 主要投影 Watcher **健康状态**，不是可重放、分 Workspace 的源码变更事件。

### 2.4 复用策略：先隔离产品职责，后共用平台实现

推荐：保留 SourceGraph Source Watcher 原样；在 Desktop Host 引入独立 `WorkspaceWatcher` 消费者（MVP 可以另有一个 `notify` watcher 实例）。共享**路径批准/规范化准则、监控指标、故障分类与测试资产**；不要为复用一个内部 `Fn()` 直接改动会话摄取调度逻辑。

中期如确认没有行为回归，再把平台中性的 `notify` 适配、路径路由和事件队列抽取成新的薄模块或 crate（暂称 `fs-watch-core`），分别供 `agent-vitals-ingest` 和 Studio 使用。**不要先大规模重构既有 Source Watcher，再验证新产品价值。**

## 3. 当前 Agent、Workspace、Git 与 Studio 的实际缺口

### 3.1 现在已经有 Code Game 构建与验证，但不是文件夹原生项目

`creator_code_workspace.rs` 的顶部契约是“调用方传 workspaceId、不传绝对路径；路径由 data_home 注册表解析”；支持文本文件相对路径读写、`expectedRevision` CAS、256 KiB 单文件写预算、固定 Node 编译器和有界 Runner。`creator_code_build`、`creator_code_test` 能返回 sealed build、结构化错误与 `verdict`。

`creator_code_candidate.rs` 则提供隔离 Candidate：fork 受控基线，编辑候选树，build/test，提交前冻结，最终用 CAS + 目录换树使基线更新。其复制规则跳过 `dist`、`node_modules`、`.git`，并拒绝符号链接。**适合受控小型模板工程，不适合带复杂依赖、软链、子模块、LFS 和已有未提交变更的任意 Git 仓库。**

特别危险的错误改法是把用户选中的 Git 仓库根目录直接指向现有 `candidate_commit()` 的“baseline tree swap”。这会触及用户 VCS 元数据与未提交文件，不可作为 Local Coding 的默认落盘策略。

### 3.2 Studio Push ACP 不是原生 Coding 会话

[`creator_agent_executor.rs`](https://github.com/Oh-Agent-AI/oh-agent/blob/5f688dac08410367536d51b8e9a8848db99beb22/crates/agent-vitals-mcp/src/mcp/creator_agent_executor.rs#L97-L128) 对 Code Game 明确写明：Push ACP 的 Creator MCP **不带** `--allow-local-writes`，所以写候选、build/test 工具会被拒绝；只有外部有写权限的 Pull Agent 或 Studio 侧可以完成这些步骤。`session/new` 固定系统临时工作目录，`useStudioTasks` 发送固定默认 Plan，并以受限模式启动执行。

ACP 客户端声明的 `fs.readTextFile=false`、`fs.writeTextFile=false`、`terminal=false` 表示 Host 不提供该套**客户端代理**能力；并不自动证明每种 Codex/Claude Agent 都不能使用它们自己的文件/终端工具。是否可用仍要看具体 Agent、Sandbox 和授权合同。不能因为 ACP 连接成功就推断本地 Coding 授权已经完成。

### 3.3 Git 版本与产品 Candidate 必须分开

| 对象 | 权威 | 作用 | 是否自动改变正式 City/Game |
| --- | --- | --- | --- |
| Local Code Source | 用户本地目录 | 源代码、测试、资产与配置 | 否 |
| Git HEAD / Index / Worktree | Git | 分支、提交、差异与回滚 | 否 |
| Managed Code Candidate | Host 管理的隔离树 | 托管模板安全编辑 | 否 |
| Build Artifact | 封存构建记录、内容摘要 | 可重现预览/测试 | 否 |
| City/Game Installation | Host 正式注册表 | 将已验证构建装入用户作品 | **只有可信确认后** |

Git Commit 不是产品发布；修改本地源文件也不等于发布到 City。不要用 W06 逐文件阻塞 Agent 原生编辑；要对**正式安装/提交/发布**应用 W06 可信确认、Digest、CAS 和 Render/Test Receipt。

## 4. 产品目标与最小可用范围

**用户入口不应出现新的“Code Game”产品分类。** 在 Game（也可扩展 World、Story、Model）内部统一提供“从模板创建、Remix、打开本地文件夹、从 Git 导入”。前台仍为 Sessions / Conversation / Preview 三栏；文件树、Git Diff、Build 日志默认折叠，需要时打开。

本 RFC 的**首个真实可交付纵向切片**：

> 用户点击“打开文件夹”，选择一个已有 TypeScript Game SDK 项目；Codex 在此目录修改飞机控制代码；Studio 观察文件变化，完成一次受控构建，实时刷新独立 Game Preview；Agent 读取测试与截图后修复；用户看到 Git Diff；正式安装到 City 需再次确认。

首版明确**不承诺**：任意语言/引擎、完整终端模拟器、任意 npm 脚本无审查执行、所有模块无状态重载、跨多个 Git 仓库原子提交、所有外部文件夹自动递归监听、无 GPU 环境下的真实视觉通过。

## 5. 目标架构与责任边界

```mermaid
flowchart TD
    U["用户 / Studio 三栏界面"] --> T["Task / Plan / Grants"]
    T --> A["ACP Agent 原生 Coding"]
    A --> FS["获授权 Local Workspace"]
    A --> MCP["Creator MCP: 引擎能力"]
    FS --> W["Workspace Watcher"]
    W --> B["Build Coordinator"]
    B --> P["City / Game / Model Preview"]
    MCP --> P
    P --> R["Host Test / Render Receipts"]
    R --> T
    T --> C["用户确认安装 / 发布"]
```

### 5.1 责任表

| 模块 | 唯一责任 | 不允许做的事 |
| --- | --- | --- |
| `WorkspaceRegistry`（新增） | 用户选择的目录、Workspace Identity、允许的内容类型、权限、持久映射 | 把 `workspaceId` 当成任意路径绕过授权 |
| `WorkspaceWatcher`（新增） | 事件监听、路径级变更批次、丢事件恢复、状态监控 | 自行执行构建脚本、写 DB 或发布游戏 |
| `BuildCoordinator`（新增/适配既有） | 根据有效代码变更重建、版本化工件、取消旧 generation | 让旧构建覆盖新候选预览 |
| `AgentExecutionAdapter`（扩展 ACP） | 在授权 cwd 启动原生 Coding、任务预算、停止/恢复 | 将 full-access 无差别放大到整个设备 |
| Creator MCP / SDK（复用） | 调用 Game Test、World Scene、Asset Stage、截图、正式安装预检 | 提供一套与 Agent 原生 FS 工具竞争的通用文件编辑器 |
| `GitAdapter`（新增） | 只读 status/diff/branch、授权的 commit 操作 | 自动 reset、clean、force push 或抹掉用户已有改动 |
| W06 / Host（复用） | Digest、验证证据、可信确认、正式内容提交 | 把 Agent 自述或 Watcher 事件当成“游戏运行成功” |

### 5.2 统一身份：工作区与产物不混用

下面是**拟议合同 v0.1**，并非现有 API：

```ts
type WorkspaceDescriptorV1 = Readonly<{
  schemaVersion: 1;
  workspaceId: string;             // Host 签发的稳定身份
  kind: "managed" | "local-folder" | "git-worktree";
  contentKind: "game" | "world" | "story" | "model";
  sourceAuthority: "filesystem" | "host-registry";
  rootRef: string;                 // Host 内部不透明引用；不向公域事件暴露绝对路径
  projectManifest?: "ohagent.config.json";  // 拟议清单，不是现存稳定 schema
  git?: {
    repositoryId: string;
    branch?: string;
    headOid?: string;
    isDirty: boolean;
  };
  capabilities: readonly ("read" | "edit" | "build" | "test" | "preview" | "git")[];
}>;
```

`workspaceId` 与 `rootRef` 在 Desktop 权威库绑定；Agent 可以在被授权的 ACP 会话中获得本地 cwd，但 UI 的普通消息、遥测和 MCP 公共 DTO 不应默认暴露真实绝对路径。Repo 迁移/移动时由用户重新定位，不能把旧路径 ID 悄悄指向新目录。

## 6. Workspace 文件事件合同（拟议 v0.1）

### 6.1 用相对路径事件代替 `Fn()`

```ts
type WorkspaceFilesChangedV1 = Readonly<{
  schemaVersion: 1;
  workspaceId: string;
  sequence: number;                // Workspace 内单调递增
  watchGeneration: number;         // 重挂/重连后变化
  observedAtMs: number;
  cause: "native-event" | "reconcile" | "manual-refresh";
  changes: readonly {
    path: string;                  // 相对路径、规范化、受约束
    kind: "add" | "modify" | "remove" | "rename" | "unknown";
    previousPath?: string;        // 只在可证明的 rename 时提供
  }[];
  overflow: boolean;              // true 时增量不可信，必须重新扫描
}>;
```

要求：

1. 不允许 `..`、盘符穿越、绝对路径或指向 Workspace 外部的 symlink 被当作可编辑源。
2. 修改事件只表示“Host 观察到目录变化”，**不代表代码是 Agent 写的**；归因需要 Task 的执行窗口、操作回执和可验证的文件摘要等佐证。
3. `sequence` 用于去重/续传；Agent/Studio 重启后通过 digest reconciliation 检测遗漏。
4. `rename` 事件无法配对时诚实降级为 `unknown` 或 `remove + add`，不能猜。
5. 容量超限或文件事件队列溢出时设置 `overflow=true`，进入“重新扫描”分支，不静默忽略。
6. 不在每条事件中携带完整文件内容；Agent 按需读取、Build Coordinator 按路径归类。

### 6.2 建议事件处理策略

| 事件源 | 建议行为 | 是否触发构建 |
| --- | --- | --- |
| `src/**/*.ts(x)`、`js(x)`、游戏 JSON 配置 | 去抖后加入待编译集合 | 是 |
| `assets/**` 中受支持的纹理、GLB 或建模脚本 | 资源管线重建/导入 | 通常是 |
| 测试文件 | 更新可运行测试集 | 按任务策略 |
| `.git/**`、`node_modules/**`、`dist/**`、缓存 | 忽略源码构建事件 | 否 |
| `package.json` / lockfile / build config | 中断旧构建、重新确定依赖或配置，必要时请求执行授权 | 是，可能需完整构建 |
| 文件写入到临时名再 `rename` | 识别为原子替换/稳定文件后再调度 | 是 |
| 事件丢失、权限失败、挂载断开 | 标记 degraded，停止不可信自动构建，提示用户修复或运行显式扫描 | 视恢复情况 |

不要完全依赖 `.gitignore` 作为构建源过滤——它可能忽略项目运行实际需要的本地资产；需构建系统专用 include/exclude 和安全默认值。

### 6.3 HMR 延时与反压（建议验收目标，不是现有性能）

- Studio 代码型源文件去抖初始建议 `150–400ms`，按构建负载自适应；不要复用 SourceGraph 的 1.2s 固定窗口作为硬要求。
- 同一 Workspace 同时最多一个有效前台构建 generation；旧 generation 可取消，已完成的旧产物不得覆盖新预览。
- 低优先级扫描与状态查询可排队，不能堵住互动预览。
- 多次保存合并为最后一次完整源码摘要；在编译器读文件过程中变化，应重新校验构建输入摘要后发布工件。
- 构建产物目录必需隔离，防止 `file change → build output → watcher → build` 的自激循环。

## 7. Agent 执行与安全授权合同

### 7.1 区分两种授权

1. **Workspace Grant**：Agent 原生文件、命令与 Git 操作的目录和能力边界。由用户选定工作区与具体执行模式，Host/Agent Sandbox 执行限制。
2. **Tool Grant（COMM-02）**：Creator MCP 对 City、Game、Model、Story 等 Host 工件的候选写入、构建、测试、预览与提交权限。

两者不可互相推导：能编辑工作区 `src/game.ts`，不等于能覆写正式 City；MCP 有 `candidate.write`，不等于 Agent 能在 `$HOME` 任意执行 shell。

```ts
type WorkspaceGrantV1 = Readonly<{
  grantId: string;
  workspaceId: string;
  taskId: string;
  expiresAtMs: number;
  mode: "inspect" | "edit" | "build-test";
  allowedRelativeRoots: readonly string[];
  allowGitCommit: boolean;
  allowNetworkInstall: boolean;
  // git push / force push / publish 始终有独立授权动作
}>;
```

### 7.2 原生 Coding 会话需要的 ACP 改造

- `session/new.cwd` 从 `temp_dir()` 改成经授权的 `workspaceRoot`（通过 opaque WorkspaceId 解析，Host 内部传递真实路径）。
- 单独定义 `executionMode = "proposal" | "tool-driven" | "local-coding"`，不要把“非 restricted”直接等同于安全的 Local Coding；按 ACP agent 的能力协商选择可用模式，不支持时拒绝并给出恢复方案。
- Agent 可用其原生文件/终端工具修改授权范围；Creator MCP 保留在会话中用于 `preview/build/test/scene/model` 等领域操作。
- ACP `tool_call` 是 Agent 的活动报告，不能直接证明文件真实写入；Host 文件摘要、Build Record 和 Test Record 是独立观察结果。
- 同一任务持续多轮时，要绑定 task/workspace/planRevision，阻止过期任务把新的文件版本或旧构建混入预览。

### 7.3 本地 Git 与安全写入原则

**默认推荐“本地直写 + 可观察 Diff”**：用户显式授权 Local Coding 后，Agent 可以逐文件修改，Studio 展示 `git status/diff` 并自动构建。正式 City/Game 发布仍走 Candidate 验证和 W06 确认。

对高风险修改可提供“隔离实验”选项：

- **Git 仓库且 HEAD 干净**：可用 `git worktree` 建立独立候选工作区，用户确认后通过显式 Merge/Cherry-pick 或审核补丁方式合并；不能复用现有 Code Candidate 的目录换树。
- **Git 仓库存在未提交修改**：不能假设新的 worktree 包含这些修改。默认停止隔离创建并提示选择继续原工作树、先保存修改，或显式复制快照。禁止自动 `stash`/`reset`/`clean`。
- **非 Git 目录**：可用 Host 管理的文件差异与有限快照，避免伪装成 Git Commit。
- **Git 操作分权**：`status/log/diff` 只读；`add/commit/branch` 根据用户授权；`push` 独立确认；`force push` 不在默认权限内。
- **路径安全**：每次授权、打开与写入均校验规范化根；敏感 Host 写入要防止 symlink/TOCTOU 路径替换；禁止将 Watcher 接入 `/` 或整个 Home。
- **密钥**：构建与 Agent 子进程不能默认继承全部环境变量；不能把绝对路径、仓库私有内容、API Key 或 stderr 原文投影进公共事件。

## 8. 与 Game、World、Model、Story 的运行时连接

| 工件 | Source of Truth | 变更动作 | 验证回执 | 预览机制 |
| --- | --- | --- | --- | --- |
| Code Game | 本地 TypeScript/JS 源文件 | 原生 Coding 编辑 + Build | 密封 `buildId`、测试 verdict、source digest | 既有独立 Game Preview；能 HMR 则 HMR，否则重启 Session |
| Declarative Game | Game 定义/模板 Patch | Studio MCP | schema 校验、测试记录 | Game Runtime 解释/热更新 |
| World | Scene V2 或本地可编译场景定义 | Scene Patch 或源代码构建 | `sceneDigest` + Render Receipt | W05 Reconciler 稳定 Layer |
| Model | 参数化模型代码、Factory/Recipe 或 GLB | 函数建模构建/导入 | 模型构建摘要、顶点/资源限制、Stage 截图 | Asset Stage 单模型预览 |
| Story | Narrative Graph/Canon 或其源文件 | Graph Patch 或构建 | Story Schema/图校验与模拟结果 | Story 编辑/试玩 |

**不要承诺所有 JS/TS 改动都能保持运行状态**：参数/材质/实体布局可能由 W05 原位更新；逻辑模块变化需要引擎支持 HMR；行为状态不兼容时应重启独立 Preview 并明确报告状态重置。源文件变化只证明文件发生改变，Build 成功只证明构建通过；可视物体出现需要真实 Render Receipt，游戏可玩还需运行/断言证据。

## 9. 最小 UI：继续保持 Sessions / 对话 / 预览三栏

```
Sessions / Projects      Agent Conversation                  Preview
─────────────────        ─────────────────────────           ───────────────────
Flight Game              “调整飞机俯仰控制”                 [ 游戏运行画面 ]
  local-folder           ✓ airplane.ts 已修改              世界 | 剧情 | 游戏 | 模型
  branch: main           ✓ Build 已通过                     
  3 modified            ● 正在运行飞行测试                  运行 / 重新加载
                                                            
[打开文件夹]             [继续输入指令…]                    [Git Diff] [Tests]
```

主界面只显示任务、修改概要、状态和可信预览；默认不展示 ACP JSON、整份 MCP 参数或完整构建日志。文件树、Git Diff、构建诊断、工作区权限可以作为抽屉/详情。不同来源的事实在视觉上区分：**Agent 报告**、**Host 观察文件变更**、**Host 已验证构建/测试/渲染**。

项目列表中“从模板创建”和“打开文件夹”平级；**不要让用户选择一个单独的 Code Game 作品类型**。内部 `workspace.kind` 可以不同，产品品类仍是 Game。

## 10. 可执行工作包与依赖

| 工作包 | 交付内容 | 主要代码触点 | 前置依赖 | 完成定义 DoD |
| --- | --- | --- | --- | --- |
| `WORKSPACE-01` Registry | 本地目录选择、canonical root、WorkspaceId、权限、重开恢复 | Desktop 新 Registry 模块、Studio 项目入口 | 无 | 能打开/关闭/重新定位任意授权的小型 Game 项目，不泄漏未授权路径 |
| `WORKSPACE-02` File Events | 独立 Workspace Watcher、PathBatch、过滤、溢出重扫、健康 | Desktop 新 watcher adapter；复用现有 `watch.rs` 的测试/准则 | WS-01 | 源文件 create/modify/delete/rename 到达、有界、有序；误报不触发循环构建 |
| `WORKSPACE-03` ACP Local Coding | `cwd` 绑定、Workspace Grant、能力协商、取消/恢复、Task 证据 | `creator_agent_executor.rs`、Task Host Adapter | WS-01；协调 COMM-01/02 | Codex 在指定目录原生编程，越权拒绝，工具活动与文件事实分离 |
| `WORKSPACE-04` Build & Preview | Workspace BuildAdapter、Digest、generation、Game Preview 更新 | `creator_code_workspace.rs` 的受控 Runner 适配；Game SDK；Studio Preview | WS-02/03；COMM-04 | 文件修改 → 构建 → 最新 Preview；旧 build 永不覆盖新 build |
| `WORKSPACE-05` Git UX | status/diff/history/commit 授权、dirty worktree 保护 | Desktop 新 GitAdapter；Studio 抽屉 | WS-01 | 既有改动可识别，未经确认无 commit/push/reset；能展示 Agent 变更 |
| `WORKSPACE-06` Multi-artifact | World/Model/Story 源文件适配，Asset Stage/W05 | City Scene、Asset Stage、PROC 工具 | WS-04；W05/W06/PROC | 模型函数修改能 Stage 预览，World Diff 可观察且有渲染回执 |
| `WORKSPACE-07` Native E2E | macOS/Windows/Linux 能力验证、GPU、Git、故障恢复 | Desktop/Studio E2E、CI 脚本 | WS-01..06 | 同一 HEAD 具可复核证据，失败与未运行诚实区分 |

**与既有计划的关系**：`COMM-01` 解决 Agent 活动可观测；`COMM-02` 解决任务级 MCP Tool Grant；`COMM-03` 是 City 可见候选；`COMM-04` 是 Code Game Tool Loop；**`WORKSPACE-*` 新增本地文件/Git/Coding 能力**。`WORKSPACE-01/02` 可与合同评审并行设计；Agent 写入接线必须与 COMM-02/04 的安全边界合并评审。

### 首个 PR 推荐边界（小于完整功能）

1. **PR WS01**：`WorkspaceRegistry` + 授权对话框 + 路径策略 + 只读 `git status`；不接 ACP、不执行命令。
2. **PR WS02**：仅监听一个授权的 Game 文件夹，生成有界 `WorkspaceFilesChangedV1`；模拟增删改重命名、丢事件重扫，`node_modules/dist/.git` 忽略。
3. **PR WS03**：ACP `cwd` 与 task/workspace grant；测试目录逃逸、只读/编辑模式、取消；仍不发布游戏。
4. **PR WS04**：把变化接到 Game SDK 编译及现有独立预览；只验证 Flight/Hello City 模板；旧 generation 回执隔离。
5. **PR WS05**：Git Diff/回滚交互、真实 macOS 端到端；后续再接 World/Model/Story。

## 11. 验收矩阵与回归纪律

| ID | 场景 | 验收期望 |
| --- | --- | --- |
| WS-E01 | 用户选中合法项目目录 | 生成稳定 WorkspaceId，重启后重定位成功 |
| WS-E02 | 拒绝监听 `/`、整个 Home、未授权外部根 | 权限拒绝；无自动放宽 |
| WS-E03 | 目录内部 symlink 指向授权根外 | 不读取/写入逃逸目标；合法内部链接按明确策略处理 |
| WS-E04 | 编辑 `.ts` 触发原子保存、rename | 一次有界事件批次，路径归属正确 |
| WS-E05 | 持续快速保存 100 次 | 合并有界；最终构建内容等于最新文件摘要 |
| WS-E06 | 写入 `dist/`、`.git/`、`node_modules/` | 不触发自激循环 |
| WS-E07 | 原生事件丢失/溢出/进程重启 | `overflow` 或 degraded，重扫后恢复正确状态 |
| WS-E08 | 连续 A/B/C 三次修改，B 编译慢于 C | 只有 C 能成为正式展示的最新 Preview generation |
| WS-E09 | Codex 修改了文件，但构建失败 | UI 显示 Host 文件观察 + Build failed；不能显示“测试通过” |
| WS-E10 | 编译成功但运行时报错 | Build succeeded 与 Run/Test failed 明确区分 |
| WS-E11 | 项目已有未提交文件修改 | Agent 不擅自 reset/clean/stash；Diff 保留原作者改动 |
| WS-E12 | 任意 Git Repo 不存在 `.git` 或使用 worktree 指针 | Git 能力检测准确；非 Git 不伪造提交能力 |
| WS-E13 | 不带授权的 ACP 尝试写跨目录文件 | 拒绝，任务回执和权限记录一致 |
| WS-E14 | Agent 取消后旧任务写入/旧 build 返回 | 不覆盖新候选，不误报已保存 |
| WS-E15 | Git Commit 完成但 City 尚未发布 | Git 状态更新，City 注册表不变 |
| WS-E16 | 已验证构建获用户确认发布 | Build/Test/Render Receipt 与目标版本绑定，重开仍可复现 |

验证层次：

- **Logic / Rust**：`cargo test -p agent-vitals-ingest --features watcher`、新增 watcher/registry 路由单测；使用模拟时钟和队列溢出。
- **Studio / TS**：`npm run typecheck --prefix apps/creator-studio/ui`，File Batch、Build generation、Git 状态组件测试。
- **Host**：`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib`；真实本地目录事件与权限检查（macOS/Linux/Windows 按实际支持矩阵）。
- **Game SDK**：sealed build + scenario verdict + Preview 建立/重启；不可把无头测试当作视觉证据。
- **Native/GPU**：真实 Desktop 启动、真实用户点击打开文件夹、真实 Agent 文件修改、真实 GPU 预览、截图和性能；没有真机/GPU 时标 `not-run` 或 `partial`，不可写“全绿”。

## 12. 风险清单与缓解措施

| 风险 | 严重度 | 处理要求 |
| --- | --- | --- |
| 对用户 Git 仓库复用 `candidate_commit` 整树替换 | **禁止** | 使用 Git patch/worktree 或受控本地直写，不操作 `.git` 树 |
| 把 `--allow-local-writes` 当成全局信任 | **P0** | Workspace Grant 与 Tool Grant 分离；逐能力 fail-closed |
| 监听海量依赖文件导致 CPU 飙升 | P0 | 启动过滤、队列背压、健康降级、用户暂停开关 |
| 旧构建先后覆盖/运行态漂移 | P0 | generation + 输入 digest + buildId 严格匹配 |
| 外部编辑器与 Agent 同时改相同文件 | P0 | 读取时基线摘要、冲突检测、显式恢复方案；不自动覆盖 |
| Agent 自称“已完成”但没有实际运行结果 | P0 | Host-observed 文件摘要、Build/Test/Render Receipts 证据分层 |
| 直接在正式 City 上预览源代码变化 | P0 | 独立 Preview/Session、W06 安装前确认 |
| 工作区移走、磁盘卸载、权限变化 | P1 | `degraded` 状态、重新授权、事件重扫，禁止假成功 |
| 秘钥或绝对路径进入遥测 | P1 | 默认路径脱敏、有界日志、任务内显式审计、禁止 stdout 原样外传 |
| 与现有 COMM-03 编号冲突 | P1 | 使用 `WORKSPACE-*` 任务体系，交叉依赖明确 |

## 13. 需要开发团队确认的 5 个设计问题

1. **本地写入默认策略？** 建议用户主动打开文件夹并启用 Agent 编辑后可直接修改；发布/安装单独确认。增加“只读检查”“隔离实验”作为高级选项。
2. **目录权限粒度？** 建议授权 Workspace 根 + 明确排除路径；新增超出范围的目录、运行网络安装或执行危险脚本时单独授权。
3. **Studio 目标工作区是否允许多 Git 根？** 建议 MVP 单个根/单仓库；monorepo 子包通过 build target 支持，多根事务后置。
4. **项目描述文件是否强制？** 建议 `ohagent.config.json` 可选，模板自动生成；现有仓库可通过显式选择入口/脚本导入，不要求迁移。
5. **Watcher 平台封装路径？** 建议 WS02 先增量并行 `WorkspaceWatcher` 以保护 SourceGraph 基线；得到真机证据后抽公共内核，避免在第一批 PR 同时重写旧监听器。

## 14. 给开发 Agent 的实施指令（可直接复制到任务单）

> 在 `dev@5f688dac` 基线建立 `WORKSPACE-01` 设计和实现分支。**仅**加入本地文件夹选择、Workspace Registry、路径授权验证和只读 Git 状态能力；不要接管任何已有 Code Game Candidate 的 baseline 目录；不要修改 `agent-vitals-ingest` 的会话同步调度；不要更改 COMM-02、W06 授权语义。现有用户文件不可清理、不可覆盖，工作树脏态需要保留。新增能力 default-off；提交前运行 Desktop 相关 Rust 单测和 Studio 类型检查，并提供每个安全边界的回归测试。下一 PR `WORKSPACE-02` 才引入 path-aware Workspace watcher 与事件 DTO；先通过模拟事件测试，再收真实 macOS watcher 与 Studio 端到端证据。

### 推荐结果判断

**已有能力足以把 Local Coding Workspace 切成可实施的小 PR，不必先重做文件监听内核。** 但最容易犯的错误，是把面向会话事实摄取的 SourceGraph Watcher、面向托管模板的 Code Candidate，以及面向 Git 项目的 Workspace 当成同一种“目录”。这三者的可信写入、差异计算和生命周期不同。正确方案是在 Host 建立清晰的 Workspace Registry、path-aware 文件事件桥、构建/预览验证闭环，再与 COMM-02/04 的 Agent 授权工具链结合。

最终验收不是“Watcher 发现了一个 `.ts` 文件”，而是：**Codex 修改用户指定工作区的真实源码 → Studio 观察到变化 → 最新密封构建通过测试 → 用户看到正确的实时游戏画面和 Git Diff → 经过可信确认才把游戏安装进正式 City。**

## 2026-12-03 状态对照（branch claude/city-game-decouple-phase1@97ac4f58）

本节来自解耦第一波规格前置：把本 RFC 原文（审查基线 `dev@5f688dac`）入库，并对照当前解耦分支
`claude/city-game-decouple-phase1@97ac4f58` 逐项核实 §1 表格与 §0 结论的代码事实。**RFC 原文零改动**；
行号引用均以 RFC 固定的 `5f688dac` 为准，当前 HEAD 的行号如实标注漂移。逐项核实以本工作树代码为证据，
未经真机/GPU 复验的能力不因本节而升级。

### §1/§2 代码事实逐项核实（5f688dac → 97ac4f58）

| RFC 主张 | RFC 固定位置 | 当前 HEAD 证据（文件:行） | 结论 |
| --- | --- | --- | --- |
| watch.rs：可插拔 notify、路由、去抖、waker、回调、健康、监督者 | watch.rs L1-L22 | 头注释现 L1-L17（`crates/agent-vitals-ingest/src/ingest/watch.rs:1-17`）；`WatchRouter` L344 起、`WatcherHandle` L545、`spawn_watcher` L579 | 成立（行号微漂移） |
| `DEBOUNCE = 1,200 ms` | §2.1 参数表 | `watch.rs:38` | 成立（逐字吻合） |
| `MAX_DEBOUNCE = 5 s` | 同上 | `watch.rs:43` | 成立 |
| `WATCHER_SYNC_COOLDOWN = 30 s` | 同上 | `watch.rs:250`；自看护同值 `self_monitor.rs:33` | 成立 |
| 轮询兜底 300 s 重 tick | 同上 | `ingest/scheduler.rs:113`（`tick_period = 300s`）；`watch.rs:202`（`PENDING_RETRY_MAX = 300s`） | 成立 |
| `WatchCallback = Arc<dyn Fn() + Send + Sync>`，无变更路径参数 | §2.1「重要细节」 | `watch.rs:276` | 成立 |
| `validate_descriptor()` 拒绝 home 根、`..` 穿越、symlink 逃逸；CustomApproved 可在 home 外 | watch_topology.rs L125-L193 | `crates/agent-vitals-query/src/sources/watch_topology.rs:125`（函数起点与 RFC 行号完全一致；home 根拒绝 L140、内置 symlink 双检 L162-173、CustomApproved L177-193） | 成立（行号吻合） |
| `WatchRootClass::FactsSource` / `CacheOnly` 两类根 | §2.2 | `watch_topology.rs:50-55` | 成立 |
| 默认根 `~/.claude/projects`、`~/.codex`、WorkBuddy、DSH；项目本地 `./skills` 根被跳过 | §2.2 | `watch_topology.rs:294`（claude）、`:298`（codex）、`:305`（dsh）；`default_skill_watch_roots` L275-287 在 L283 跳过 `./…` 前缀 | 成立 |
| `WatcherHandle.replace()` 热插拔而非重启 | §2.2 | `watch.rs:557`；desktop `refresh_watch_topology`（`apps/desktop/src-tauri/src/lib.rs:1889`，L3009/3019/3065/3074 调用） | 成立 |
| Desktop L2073-L2127 注册 Source Watcher 并启动同步 tick | §1 表 | `lib.rs:2073`（`fn start_source_watcher`，watch_topology 调用 L2095）——行号精确吻合 | 成立 |
| `notify 6.1` 可选依赖；Desktop 经 `agent-vitals-runtime` 开启 `watcher` feature | §1 表 | `crates/agent-vitals-ingest/Cargo.toml:17,42`；`apps/desktop/src-tauri/Cargo.toml:49`（`features = ["watcher"]`） | 成立 |
| `is_noise_path()` 只滤 `.DS_Store`/`.tmp`/`.swp`/`~`，非大项目过滤器 | §2.3-3 | `watch.rs:345-350` | 成立 |
| creator_code_workspace.rs 头契约 L1-L16：workspaceId 解析、CAS、固定 Runner、字节/时间预算 | §1 表 | 文件头 L1-L16 逐字吻合；`MAX_WRITE_BYTES`（256 KiB）L32、Runner 120s/60s L39-40、`gws-<16hex>` 解析 `workspace_path` L1354、`digest_workspace` L1465 | 成立（行号吻合） |
| creator_code_candidate.rs L1-L44：隔离目录、整树复制（排除 dist/node_modules/.git）、审阅冻结、CAS + 目录换树、崩溃恢复 | §1 表 | 文件头 L1-L44 吻合（排除清单 L38-39、`awaiting-review` 冻结 L43-44、双 rename 崩溃恢复不变式 L24-33） | 成立（行号吻合） |
| executor proposal-only 默认提示词（"Analyze only…"） | executor L88-L129 | 提示词现位于 L96-L167 区块：总则 L139（"Analyze only and propose content operations"）、code-game 分支不带 `--allow-local-writes` 的注释 L113-118 | 成立（行号漂移约 +40） |
| executor `connect()`：`cwd=temp_dir()`、client FS/Terminal 能力 false、restricted 模式 | executor L834-L879 | `connect` 现起点 L1104；`clientCapabilities` FS false + terminal false L1110；`session/new` `cwd=temp_dir()` L1123-1125；受限 `set_mode` 等应答门控 L1139-1152 | 成立（行号漂移约 +270） |
| useStudioTasks.ts L190-L259：默认 Plan、快速批准、restricted execute | §1 表 | `apps/creator-studio/ui/src/features/agent/useStudioTasks.ts`：`planSubmit` L187-215（默认 `defaultStudioPlanSteps()` L212）、快速通道注释 L218、`mode: "restricted"` L232/L260 | 成立（行号漂移，语义不变） |
| 既有通信 RFC `COMM-01..07` 占用 L304-L345 | §1 表 | `docs/OH_AGENT_STUDIO_AGENT_MCP_EXECUTION_RFC_2026-11-29.md:306-340`（COMM-01~07 小节）、L345（合并顺序） | 成立 |
| P2 Watcher 产品评审记录既往 macOS 原生事件验收 | §1 证据分级段 | `docs/P2_WATCHER_PRODUCT_REVIEW.md` 在库 | 成立 |

**结论：§1 表格 18 项代码事实在 97ac4f58 全部成立；7 项行号漂移如实记录于上表，无一项语义反转。**

### 语义变化（5f688dac 之后新落地，影响 §0 结论四的语境）

- **COMM-02.1 Tool-driven 执行已落地**：`ExecutionMode::{Proposal, ToolDriven}`（`creator_agent_executor.rs:39-42`），
  `creator.task.execute` 的 `executionMode` 缺省仍是 `Proposal`（`creator_session.rs:1921-1924`）；tool-driven 回合
  由 Host 签发 Tool Grant（`creator_session.rs:2007`；`AGENT_VITALS_CREATOR_TASK_GRANT` 环境变量，
  `creator_task_grants.rs:31`——grant 只覆盖只读与候选写，commit/publish/install 不可授权）；Studio 快速通道带可选
  `includeToolDriven`（`useStudioTasks.ts:233/261`）。因此「ACP 默认仍是只读提案模式」的**默认值判断仍成立**，
  但工具面已从「仅 proposal」演进为「proposal | tool-driven（受限 + grant）」；本 RFC §7.2 要求的
  `executionMode = "local-coding"` 与 `session/new.cwd` 授权绑定**仍是缺口**（cwd 仍固定 `temp_dir()`，
  `creator_agent_executor.rs:1123-1125`）。WORKSPACE-03 落地时应把 local-coding 作为第三档接入该枚举，
  而不是绕开 COMM-02 的 grant 语义。

### 与当前解耦分支的交叉影响

- **desktop 嵌入闸已改走 city-sdk**（解耦审计 §4.6，PR-6）：`gate` / `embedded-gate` 公开入口落
  `packages/agent-vitals-city-sdk`，桌面构建不再直读 creator-studio 源码。本 RFC 未直接引用该面，
  对 WORKSPACE-04 的受控 Runner 适配无冲突；但 `plugin_host.rs` 的 `"creator-studio"` 权限/生命周期特判
  仍按审计结论保留为显式债项——WORKSPACE-03 的 ACP 接线必须与该宿主契约对齐，不得绕过。
- **creator-studio → agent-city 边已收到 8 条**（解耦审计 §4.13/§4.14；守卫账本 130 → 17，app→app 29 → 8，
  其中 creator-studio→agent-city 5 条 + desktop 测试 fixture 3 条；`scripts/decoupling-boundaries.baseline.json`
  edges 与审计一致，baseline head `36602102`）。WORKSPACE-01/02 的新增面在 Desktop Host（Rust）与 Studio
  项目入口，不新增 app→app 源码边，不触碰 17 条守卫账本；新增能力若引入跨应用引用必须走 Host/MCP/公开 SDK，
  与 RFC v1.1 §3.1 依赖方向一致。
- **W / PROC 现状**（按解耦审计 §3 对照 RFC v1.1）：W01/W02/W04 done，W03/W05/W06 partial（W05.4 PR #64 仍未合），
  W00 真机门禁（B01-B04）未闭合，W07/W08 not-started；PROC-01..08 仅有 RFC 文本，源码零痕迹。WS-E16 的
  「已验证构建获用户确认发布」验收最终依赖 W06 可信确认与 W00 门禁，二者未闭合前 WORKSPACE 各 PR 不得宣称
  端到端完成。

### 编号核实与实现痕迹

- **编号无冲突**：本 RFC §0 的命名修正核实成立——`COMM-01..07` 仍被 Studio Agent MCP 执行 RFC 占用
  （COMM-03 = W03 + W05.4 City 可见候选闭环 L318、COMM-04 = Code Game Tool Loop L324），`WORKSPACE-01..07`
  为新命名空间，与 COMM / W / PROC 并行无碰撞。
- **WS 零实现痕迹**：在 crates/、apps/、packages/、games/、scripts/ 全量 grep
  `WorkspaceRegistry|WorkspaceWatcher|WorkspaceGrantV1|WorkspaceDescriptorV1|WorkspaceFilesChangedV1|BuildCoordinator|GitAdapter|WORKSPACE-|WS-E`
  零源码命中（唯一命中文档即本 RFC）。WORKSPACE-01..07 均未开工，与 RFC「架构评审草案」状态一致。

### §14 实施指令在当前基线的可执行性

- §14 的五条禁令在 97ac4f58 **仍然全部可执行**：不接管 Code Candidate baseline 目录（换树契约未变，
  `creator_code_candidate.rs` 头 L24-44）；不修改 `agent-vitals-ingest` 会话同步调度（watch.rs 参数与拓扑
  未动）；不更改 COMM-02 / W06 授权语义（Tool Grant 合同仍在 `creator_task_grants.rs` 头 L12-20 不变量内）；
  default-off 与回归测试要求不变。
- **基线调整建议**：§14 写的「在 `dev@5f688dac` 基线建立分支」已过时——本地 `dev` 现指针为 `3928ee49`，
  解耦第一波工作线头部为 `97ac4f58`。WORKSPACE-01 应从**最新解耦后基线**（含本 RFC 一线合并结果）分叉，
  而非从 `5f688dac` 旧分叉，避免与解耦批次对 `creator_session.rs` / `creator_agent_executor.rs`
  （tool-driven 改造）和 city-sdk 公开入口的重叠改动冲突。
- 待核实（不在本轮复验范围）：WORKSPACE-02 真实 macOS watcher 事件与 WS-E01~E07 的真机验收；
  `docs/P2_WATCHER_PRODUCT_REVIEW.md` 的既往验收只覆盖会话事实监听，不覆盖新工作区监听路径。

## 2026-12-03 状态对照（branch claude/city-game-decouple-phase1@97ac4f58）

本节由解耦第十一波核实追加：RFC 审查基线 `5f688dac` 与当前 HEAD 相距百余提交，§1 的代码事实逐项重验如下；行号以当前工作树为准（RFC 固定的 5f688dac 行号已漂移，语义未变的条目只记「成立」）。

### §1 代码事实逐项核实

| RFC 主张 | 当前核实 | 结论 |
| --- | --- | --- |
| `watch.rs`：DEBOUNCE 1,200ms / MAX_DEBOUNCE 5s / 会话同步冷却 30s / 300s 兜底 tick | `crates/agent-vitals-ingest/src/ingest/watch.rs:38`（`DEBOUNCE = 1_200ms`）、`:43`（`MAX_DEBOUNCE = 5s`）、`:250`（`WATCHER_SYNC_COOLDOWN = 30s`）、`:202`（`PENDING_RETRY_MAX = 300s`）；去抖路由核仍为纯函数、notify 仅 feature 门控 | 成立 |
| `watch_topology.rs`：唯一监听拓扑、事实源/缓存根两类、`validate_descriptor` 拒绝相对路径/根目录/Home/`..` | `crates/agent-vitals-query/src/sources/watch_topology.rs:50-53`（`WatchRootClass::FactsSource` / `CacheOnly`）、`:125`（`validate_descriptor`） | 成立 |
| `creator_code_workspace.rs`：调用方只给 `workspaceId` 不给路径、`expectedRevision` CAS、256 KiB 单文件写预算 | `crates/agent-vitals-mcp/src/mcp/creator_code_workspace.rs:6`（不给路径）、`:8`（内容 CAS）、`:32`（`MAX_WRITE_BYTES = 256 * 1024`） | 成立 |
| `creator_code_candidate.rs`：整树普通拷贝、跳过 `dist`/`node_modules`/`.git`、拒绝符号链接 | 同文件 `:37`（拷贝规则注释）、`:415`（symlink 拒绝）、`:420`（三目录排除） | 成立 |
| ACP 默认 proposal-only：固定提示词、`cwd=temp_dir()`、客户端 FS/Terminal 能力 false、restricted 模式 | `creator_agent_executor.rs:139`（"Analyze only and propose content operations."）、`:686,692`（`session/new` 的 `cwd` 仍为 `std::env::temp_dir()`）、`:647`（`fs.readTextFile/writeTextFile=false`）、`:965`（拒绝 fs/terminal/elicitation 客户端方法）；Studio `useStudioTasks.ts:232`（`mode: "restricted"`） | 成立 |
| COMM-01..07 编号已被《Studio Agent MCP Execution RFC》占用 | 该 RFC 在 docs/ 仍在，`creator_agent_executor.rs:31` 出现 `COMM-02.1` 引用 | 成立 |

### 语义演进（RFC 之后发生，不影响结论但影响落地方式）

- **tool-driven 执行模式已落地（COMM-02.1）**：`creator_agent_executor.rs:31-35,100-134` 新增 proposal / tool-driven 双模式，tool-driven 的候选写入经宿主侧 `creator_task_grants` 逐次核对。RFC §0 结论四「ACP 默认只读提案」**仍成立**（proposal 是默认且既有路径逐字节不变），但「只有外部 Pull Agent 能写候选」的工具面描述已过时——WORKSPACE-03 改造 ACP 时应基于现有双模式代码，而不是按 RFC 写作时的单模式假设。
- 其余各节（§2 复用策略、§3 缺口、§5 责任表、§6 事件合同、§7 双 Grant、§10 工作包、§12 风险、§14 实施指令）未发现与之冲突的代码变化。

### 与当前解耦分支的交叉事实

- 全仓**零 WORKSPACE 工作包实现痕迹**（未搜索到 `WorkspaceRegistry` / `WorkspaceWatcher` / `WorkspaceGrant` / `WorkspaceFilesChanged` 任何代码或类型定义）——RFC §10 的工作包全部未启动。
- 解耦分支已把 desktop 嵌入闸改为从 city-sdk 构建、不再直读 creator-studio 源码（审计 §4.6）；creator-studio → agent-city 源码边收敛至 8 条（§4.13/§4.14）。边界守卫 `scripts/verify-decoupling-boundaries.mjs` 在 CI（账本 130 → 17，app→app 16 → 8）。WORKSPACE 落地时的依赖方向约束（RFC §5.1 责任表 + 守卫硬规则）已具备自动化护栏。
- `WORKSPACE-01..07` 与 `COMM-01..07`、`W 系列`、`PROC-01..08` 四套编号并行，与本分支审计文档的任务编号无冲突。

### §14 实施指令的当前可执行性

在当前基线（`claude/city-game-decouple-phase1@97ac4f58`）上，§14 的 PR WS01 边界（`WorkspaceRegistry` + 授权对话框 + 路径策略 + 只读 `git status`，default-off、不接 ACP、不执行命令）仍然成立且建议照做；§14 对 `agent-vitals-ingest` 会话同步调度、COMM-02/W06 语义「不得修改」的约束与现有守卫/测试资产一致。PR WS02 引入 path-aware watcher 时按 §2.4 采用独立消费者、共享平台准则，不重构既有 Source Watcher。
