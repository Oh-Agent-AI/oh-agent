# City Onboarding（F16）：全新数据目录下引导创建并注册 Host City

日期：2026-12-07。状态：最小实现 Draft PR，**尚未做 Linux/macOS/Windows 真机验收**。
来源：RUN-01 Linux 验收 F16（`/workspace/linux-dev-20261207-flight-run01/`，截图 05–09）。
纳入**公开 Beta 发布门禁**（门禁项 `BETA-GATE city-onboarding`）。不属于 PR #71。

## 1. 问题

全新数据目录（新用户、新 `AGENT_VITALS_HOME`）没有任何已注册的 City。打开 City 视图或玩家岛不会生成
City 实例，所以 Studio「安装到 City」对话框列不出目标，用户必须自己发现
「项目面板 → 新建城市 → 创建草稿 → 首次保存并注册 City」这条隐藏在折叠区里的路径。

## 2. 原则（Bear 2026-12-07）

1. 首次启动时**引导用户确认**创建并注册自己的 City。
2. **复用现有 City 生命周期**：`creator.city.draft.create` → `creator.city.draft.commit`（同一份
   `cityDraftValidation`、同一套 operationId 幂等、同一个 `CityDraftPanel`）。
3. **不静默创建**；没有用户点击就不调用任何 draft/commit。
4. **不建立特殊的平行 City 状态**：不新增 Rust 命令、不新增"默认 City"标记、不新增持久化字段。
   Onboarding 只是现有生命周期的一个入口。

## 3. 触发条件

自动弹出（`cityOnboardingVisible`，纯函数，见 `features/city/cityOnboardingModel.ts`）需同时满足：

- 桌面端（非 browser preview）；
- `creator.city.list` **成功**返回且 active City 数量为 0（读取中或读取失败不弹，避免误导）；
- 本次 Studio 启动内用户没有点过「稍后」；
- 没有已归档 City（用户刻意归档过唯一 City 时不自动打扰；显式入口仍可用）。

显式入口（不受「稍后」和归档限制，但仍要求 City 列表成功且为 0）：

- Studio「安装到 City」对话框在没有 City 时的按钮「先创建我的 City…」；
- 项目面板「还没有独立城市」处的按钮「创建我的 City…」。

已有 pending draft 时，对话框直接停在第二步（首次保存并注册），不再要求重新创建。

## 4. 文案

标题：**创建你的第一个 City**
正文：你的电脑上还没有 City。游戏要安装到 City 里才能运行。创建后才会注册；取消或过期不会留下 City。
第一步按钮：创建草稿（沿用 CityDraftPanel）；第二步：首次保存并注册 City；草稿阶段可「取消草稿」。
关闭按钮：稍后。

默认名称「我的 City」，seed 沿用现有默认值，可改。

## 5. 确认后的行为

用户点「创建草稿」→ `creator.city.draft.create`；点「首次保存并注册 City」→
`creator.city.draft.commit`（既有 `commitCityDraft`，成功后刷新 City 列表并只读打开该 City）。
City 列表变为非空后对话框自动消失；`CityGameLibraryPanel` 通过 `citiesVersion` 重新读取列表，
「安装到 City」对话框随即能选到新 City。

## 6. 取消 / 稍后

- **稍后**：关闭对话框；若已有 pending draft，保留（过期规则不变）；本次 Studio 启动不再自动弹出。
- **取消草稿**：既有 `creator.city.draft.cancel`，回到第一步，对话框仍开着。
- 失败：沿用现有 `message` 错误展示，对话框内同步显示，不关闭、不重试创建。

## 7. 重复弹出策略

- 每次 Studio 启动最多自动弹一次（内存标记，不写盘，不引入新持久状态）。
- 下次启动若仍没有 City 会再弹一次——这是预期：没有 City 就不能安装游戏。
- 没有"不再提示"选项。

## 8. 安装对话框无 City 时

原文案「取消后请先在项目面板创建 City」改为说明 + 按钮「先创建我的 City…」：关闭安装对话框，打开
Onboarding 对话框。创建并注册后用户重新点「安装到 City…」。不自动继续安装（安装需要独立确认）。

## 9. 范围外

- 不在 Rust Host 侧自动创建 City；不改 City 注册/生命周期合约。
- 不改 agent-city（玩家岛）视图；不引入 MCP 工具（`creator_city_create*` 仍需 `--enable-city-tools`）。
- 不处理多 City 选择、City 模板选择。

## 10. 验收标准

单元（本 PR）：

- A1 无 City + 列表成功 → 自动弹；读取中/失败/有 City/browser preview/已点稍后/有归档 → 不自动弹。
- A2 显式请求在稍后/归档下仍可弹，但列表失败或已有 City 时不弹。
- A3 对话框只通过既有 `onCreate/onCommit/onCancel` 回调，不直接调用 `creatorRequest`（源码契约测试）。
- A4 安装对话框无 City 分支包含引导按钮；项目面板空态包含引导按钮。

真机（**未做**，Beta 门禁前必须完成，记录证据）：

- B1 全新 `AGENT_VITALS_HOME` 打开 Studio → 弹出对话框，未点击前 `creator.city.list` 仍为空。
- B2 「稍后」→ 对话框消失，本次启动不再弹；重启后再弹。
- B3 创建草稿 → 首次保存并注册 → City 出现在列表，「安装到 City」可选。
- B4 pending draft 时「稍后」再从项目面板进入，仍能提交。
- B5 取消草稿后列表仍为空。
- B6 Linux / macOS / Windows 各一次。

## 11. 需要 Bear 决定

1. 有已归档 City 时是否也自动弹（本方案：不弹）。
2. 默认名称与 seed 是否沿用（本方案：「我的 City」+ 现有默认 seed）。
3. 是否需要"不再提示"（本方案：不需要）。
