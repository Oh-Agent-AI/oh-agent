# Oh Agent COMM-02 · 端到端场景：可驾驶的邮轮

> 版本：v0.2 · 实现已合入 dev；本走查尚未运行  
> 日期：2026-11-30（v0.2 按评审修订）  
> 状态：**实现已合入 dev（45b4dde0 / 5076ae73）；本走查未运行，不构成能力声明。** 这是三份合同的联合走查，不是能力声明。每一步"现在能不能做到"见 §5。  
> 关联：[Tool Grant Contract](COMM-02-TOOL-GRANT-CONTRACT.md) · [VerifiedOutcome Contract](COMM-02-VERIFIED-OUTCOME-CONTRACT.md) · [Trusted Confirmation Contract](COMM-02-TRUSTED-CONFIRMATION-CONTRACT.md)

## 0. 场景

用户说：

> 创建一艘可以驾驶的邮轮，放进城市港口，增加登船互动。

目标：**Agent 自主调用工具完成函数建模、资产创建、场景放置、游戏逻辑、构建、预览和修复。整个过程不要求用户反复确认中间步骤；最后只需要针对正式保存做一次明确授权。**

这句请求实际包含三件工作，分属三种作品，各自是一条候选线：

| 候选线 | 作品 | 内容 | 主要依赖 |
| --- | --- | --- | --- |
| **A · 模型** | 程序化资产 | 函数建模生成邮轮：船体、甲板、舷窗、驾驶位 | PROC（函数建模与程序化资产 RFC） |
| **B · 场景** | City 的 Scene 候选 | 把邮轮放进港口：一个引用 A 的模型对象，位置与朝向正确 | W03 |
| **C · 玩法** | Code Game 候选 | 可以驾驶、可以登船互动 | Code Game 候选链 |

依赖方向是 A → B → C：场景引用模型，玩法绑定场景里那艘船。

## 1. 任务创建时发生什么

Studio 把这句话变成一个任务，并**冻结验收标准**（PR11 机制，摘要进入任务）：

| criterionId | requiredEvidenceKind | 含义 |
| --- | --- | --- |
| `asset-valid` | `validation` | 邮轮模型通过 Asset Stage 检查（尺寸、面数、部件、封闭性） |
| `scene-candidate` | `preview` | 港口场景候选已写入并通过资产授权检查 |
| `scene-rendered` | `render` | 该候选被真实引擎渲染 |
| `game-build` | `build` | Code Game 构建成功 |
| `game-test` | `test` | 无头测试通过（含"能开动"与"能登船"两条断言） |
| `manual-review` | `human-note` | 人工审阅后确认 |

用户在这一步只做了一件事：发出请求。如果任务需要参考当前画面，Studio 在这里一次性征求截图同意（Tool Grant Contract §4.2）。

## 2. 逐步走查

"确认？"一列回答的是：这一步需不需要用户介入。

| # | Agent 做什么（工具） | Host 做什么 | 证据与状态 | 用户看到 | 确认？ |
| --- | --- | --- | --- | --- | --- |
| 1 | — | 任务进入 executing。签发**一张 Tool Grant，授权清单覆盖三件作品** | grant 能力：A 线 `candidate.write` + `build` + `preview`；B 线 `read` + `candidate.write`；C 线 `candidate.write` + `build` + `test` | 「开始执行」 | 否 |
| 2 | `creator_capabilities_list`；读 City 找港口坐标；在资产目录里搜"ship / cruise" | 核对每条调用在各 grant 的 `allowedTools` 内；占用预算 | 只读调用，不产生证据 | 工具调用列表：读取 ×3 | 否 |
| 3 | **函数建模。** 用 `cruise-ship` 生成器写配方（`length`、`decks`、`bowSharpness`），构建 | 在隔离构建层运行生成器；写 A 线的 Applied 证据（构建摘要、部件键） | A：Applied | 「正在生成船体」 | 否 |
| 4 | 请求 Asset Stage 预览与校验 | 运行校验：三角面超出 `fast-preview` 预算，返回诊断 | A：Validated = failed | 「面数超预算」 | 否 |
| 5 | 调低曲面采样精度，重建，再校验 | 新构建 → 新摘要；旧的 Applied 证据成为历史 | A：Applied（新修订）+ Validated = passed | 「模型已通过检查」 | 否 |
| 6 | **场景放置。** `creator_city_scene_preview`：在港口坐标放入引用新资产的模型对象 | 核对调用在 B 线 grant 内、City 与修订号相符、资产授权有效；建候选 C-B 修订 1 | B：Applied | 预览里出现邮轮 | 否 |
| 7 | — | W05 在 Studio 里渲染 C-B 修订 1；回执经校验落账 | B：Rendered | 真实预览 | 否 |
| 8 | 看预览，发现船身嵌进码头。修订候选，移到泊位中心 | C-B 修订 2；修订 1 的 Rendered 转为 Superseded | B：Applied（修订 2） | 「调整位置」 | 否 |
| 9 | — | 重新渲染修订 2；静态校验通过 | B：Rendered + Validated（修订 2） | 预览更新 | 否 |
| 10 | **游戏逻辑。** 从驾驶模板建 Code Game 候选；写车辆参数绑定这艘邮轮；写登船互动触发器 | C 线 grant 内的候选写入；记录 Applied | C：Applied | 「编写玩法」 | 否 |
| 11 | `creator_code_build` | 密封构建；复核构建链 | C：Built | 「构建通过」 | 否 |
| 12 | `creator_code_test` | 无头测试：**"能登船"断言失败**（触发半径太小） | C：Validated = failed，带断言名 | 「测试未通过：登船」 | 否 |
| 13 | 放大触发半径，重建，重测 | C 线候选新修订；旧 Built 作废；重新构建与测试 | C：Applied + Built + Validated（新修订） | 「已修复，测试通过」 | 否 |
| 14 | — | 回合结束。Host 吊销 grant；逐线求值，**每线选定满足验收条件的候选**（多合格时 Agent 推荐默认，用户可切换） | VerifiedOutcome：A、B、C 三条线都 satisfied | 任务进入「等待确认」 | — |
| 15 | — | — | — | Studio 显示三条线的修改摘要、差异、真实预览、测试结论 | **用户点击一次「确认保存」** |
| 16 | — | 生成一条 Confirmation Authorization，`commitSet = [A, B, C]`（各线的**选中候选**）；逐项校验并提交（**单项原子，不承诺整组原子**）；授权置为 consumed | 三份提交回执；三件作品各自新的正式修订号 | 「已保存」 | 授权已用完 |

统计：**用户介入 1 次**（第 15 步）。Agent 在中间做了 3 次自我修正（第 5、8、13 步），没有一次需要请示。

## 3. 为什么中间步骤不需要确认

- **所有中间操作都是级别 1。** 它们只写候选，不碰正式作品；候选可过期、可丢弃。
- **风险有上限，且上限是检查点。** 调用次数、修订次数、构建与测试时长、资产生成规模都在 grant 的 `limits` 里。Agent 失控的代价是预算耗尽——那是一键追加继续的暂停，不是作品被毁；只有用户明确放弃，任务才失败。
- **改了就得重来。** 候选每产生新修订，旧的下游证据作废（第 8→9、13 步）。Agent 没法用"以前测过"蒙混。
- **正式保存只有一条路。** grant 里没有 commit；Studio 只在必需证据齐全时才显示「确认保存」。

## 4. 三份合同在每一步的落点

| 步骤 | Tool Grant | VerifiedOutcome | Trusted Confirmation |
| --- | --- | --- | --- |
| 1 | 签发；能力到工具的展开 | — | — |
| 2、3、6、10、11、12 | 逐次核对 `allowedTools`、作用域、候选归属；占用预算 | 执行点写入 Applied / Built / test 证据 | — |
| 4、5、8、9、13 | 修订候选必须命中已绑定的 `candidateId` | 修订推进；旧证据 Superseded | — |
| 7、9 | — | 渲染回执 → Rendered（只认渲染器交来的那一份） | 回执是确认的前提之一，但不等于确认 |
| 14 | 吊销 grant | 逐线求值，三条线的合取 | — |
| 15、16 | — | Committed（判定对象是每线**选中候选**） | 一次授权、三项提交（单项原子）、候选绑定、一次性消费 |

## 5. 现在能做到哪一步

这个场景是目标，不是现状。逐步对照：

| 步骤 | 现有能力 | 缺口 | 归属 |
| --- | --- | --- | --- |
| 1 | 任务、冻结标准、修复轮预算都有 | Tool Grant 不存在 | COMM-02（本组合同） |
| 2 | 读取工具齐全 | ACP 会话里 City 工具默认关闭 | COMM-02 |
| 3–5 | Asset Stage 能检视已有的 Factory / GLB | **Agent 生成模型完全不存在**；隔离构建、配方合同、生成器目录都未实现 | PROC-01 到 PROC-05 |
| 6、8 | W03 `creator_city_scene_preview` 已实现 | ACP 会话调不到它；**新资产的 City 授权**只认已固定版本的世界包或官方 Factory | COMM-02；PROC-06 |
| 7、9 | W05 候选层已有 | Studio 的生产者接线、回执回传 Host 未完成 | COMM-03 |
| 10–13 | Code Game 的候选、构建、测试工具齐全 | ACP 会话没有写候选的授权 | COMM-02；COMM-04 |
| 14 | Code Game 线的复核已有 | 逐线求值不存在 | COMM-02 |
| 15、16 | Project 的确认流程可用 | City Scene 提交是关闭的桩；Code Game 候选提交没有绑定确认 | COMM-02 |

所以今天的诚实结论是：**这个场景还不能端到端跑通。** 三份合同评审通过后，最先能落地的是第 1、2、6、14 步里不依赖新能力的部分——用**已有的官方 Factory 船只**代替 A 线，验证"B 线：Agent 自主建 City Scene 候选并留下证据"。A 线要等 PROC，C 线要等 COMM-04。

## 6. 可自动执行的验收

| ID | 用例 | 必须观察到的结果 | 层 |
| --- | --- | --- | --- |
| **E2E-CS-01** | §2 全流程 | 用户确认次数恰为 1；grant 在回合结束已吊销；工具调用总数不超过 `maxTaskToolCalls`；三条候选线各有必需状态的证据；三份提交回执；关闭重开后三件作品的正式修订与回执一致 | Desktop E2E（依赖 PROC 与 COMM-04） |
| **E2E-CS-02** | 第 12 步注入测试失败，并让第一次修复仍失败 | 两次修复轮后通过；用户确认次数仍为 1；旧修订的 Built 证据标为 Superseded | Rust + stub ACP |
| **E2E-CS-03** | 把 `maxTaskToolCalls` 压到很低 | 任务进入 `needs-input` 检查点（可一键追加继续）；正式作品零改动；已产出的候选与证据保留；**用户在检查点选择放弃**才收尾为 `failed` | Rust |
| **E2E-CS-04** | Agent 试图提交、引用别的 City、修改别人的候选、未经同意截图 | 每次都被拒绝并留下记录；任务按证据继续判定 | Rust |
| **E2E-CS-05** | 第 16 步第二项强制 CAS 失败 | 第一项已提交（单项原子；**整组不承诺原子是设计内结果**）；授权 `partially-consumed`；界面列明已提交与未提交；续做只处理剩余项 | Rust + Studio UI |
| **E2E-CS-06** | Agent 的最终输出是乱码，或自称"已保存" | 结论只由证据决定；文本只以 agent-reported 出现 | Rust |
| **E2E-CS-07** | 用户在第 15 步审阅期间，候选被别处改动 | 点击确认时得到 `creator_confirmation_stale`；需重新审阅 | Rust |

分层记录，不相互冒充：Rust 单测与 stub ACP 证明规则，Desktop E2E 证明真实链路。E2E-CS-01 在 PROC 与 COMM-04 交付前应标记为 `not-run`。

## 7. 观察指标

以下是建议记录的量，用于校准 `limits`，不是目标值：

- 各候选线的工具调用次数、修订次数、修复轮数。
- 从任务开始到进入「等待确认」的墙钟时间，以及其中推理、构建、测试、渲染各占多少。
- 用户审阅时长（用于评估 W03 候选 300 秒 TTL 是否够用）。
