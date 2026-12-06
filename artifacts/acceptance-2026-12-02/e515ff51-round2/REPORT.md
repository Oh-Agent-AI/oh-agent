# 2026-12-02 补充验收记录

本轮使用基于 `e515ff51` 构建的隔离 macOS 应用及隔离数据目录；构建包含工作区未提交的测试代码。证据为本轮实际操作，不替代首轮记录或其门禁。应用路径和隔离根目录见 `logs/isolated-root.txt`，本轮工具入口见 `input/`。

- **L 三机创建：部分完成。** 在独立 City `city-9dec59b18f9ae3f27b145368352b24e3` r0 的 Studio 中向 Codex Agent 提交自然语言任务，生成候选 `city-scene-candidate-e81f01525d5836a7ef1740ab738d4056` r1，界面显示 Host 已校验及候选对应的渲染回执；Agent 共调用 13 次工具，报告其中一次失败。通过 Studio 确认后界面显示已保存 r1。`receipts/l1-created.json` 是随后通过 Host 读取的持久场景：三架官方双翼飞机，红、蓝、金，不同闭合航线，速度分别为 12、20、16 m/s，scene digest `sha256:00136b785d5ca4d615173ce5a81d388906a5d3987d5a6d13843d3ffe257389e2`。确认操作由验收执行者完成，非独立产品人员签收；本条尚不证明逐机运动、无 Game Run、三轮冷启动及 60 秒观测。
- **L5 局部修改：部分完成。** 基线 City `city-ed049bf2873e8e1d4e4bf8a92ab803c3` 从 r6 预览候选 `city-scene-candidate-0602bda3173414663c5fbc63795e37c8` r1；切换城市、玩法、剧情、测试再返回城市后，候选与确认操作仍在。确认后 Host r7，仅 `biplane-west` 的 color 改为 `#ff55aa`，其他对象和所有航线内容相同。完整退出并冷启动隔离 app 后重新打开 City，Host 仍返回 r7 和同一 digest；对应 `receipts/l5-rev6.json`、`l5-rev7.json`、`l5-cold-read.json` 和 `l5-cold-view.json`。未测量未变实例及相机是否重建，首轮退回证据使用不同颜色与构建，因此 L5 整体仍未通过。
- **A05：部分完成。** 两个授权模型同场景，20 次交替聚焦各模型（40 帧）成功，不能等同于实际装卸、载入中关闭及资源释放验证。细节见 `a05-progress.md`。
- **V02：部分完成。** 前述候选切换四个现有标签后保留；另通过 Host 安装、启动 Story，并在 City UI 实际进入 Story 试玩，随后退出和停止；回执见 `receipts/story-*.json`。Story 试玩不是与未确认候选同时进行；Game Run 与模型视图仍未覆盖，因此 V02 未通过；模型视图入口缺失，V01 仍阻塞。
- **其他门禁：未关闭。** F05 仍为首轮 2/3，用户允许继续不等于满足三次通过标准；F03/F04/F06–F08、L 的运动和冷启动抽样、A05 装卸、V03/V04、T 均需进一步验收。G 四组 golden 差异仍需产品与视觉裁决，不修改 golden 冒充通过。
- **F08 自然过期试验进行中。** 通过正式 `creator_playtest_start` 启动冻结 Flight release `release-5afa71c5046678f32da02e4b2324c73e`，run `playtest-7f99f7c97342aa4a1b3a5e07d4da18ce` 于 10:33:50.746 +08:00 创建，真实到期时间为 11:03:50.746 +08:00。回执 `receipts/f08-start.json` 显示 pending；随后真实 City UI 进入 Creator 试玩，Host 只读观察显示 claimed、活动槽为 1（`receipts/f08-host-observation.json`）。试玩期间从 Studio 代理调用 `creator_playtest_result` 返回 `plugin_unavailable`，回执见 `receipts/f08-initial.json`。到期及恢复尚未观察，不作通过判断；若游戏先自行结束则本次不能作为自然过期证据。
- **G 当前工作树复验：FAIL。** 在 `e515ff51` 与当前工作区运行 `node scripts/verify-city-scene-baseline.mjs`，Node v22.23.1，退出码 1；四组场景差异行与首轮 `logs/golden-current.log` 逐字相同，提取四行后 SHA-256 为 `1f696f278a9faa8dba6d5139358a19c5d6cdf5a9f62c005e1c3b844ecb1ee656`。本轮完整输出和退出码见 `logs/golden-current.log`、`logs/golden-current.exit`；没有更新 golden，产品与视觉裁决仍待完成。
  后续 Host 只读观察显示该 run 在到期前以 `failed` 结束、活动槽释放，failure code `creator_minigame_failed`，evidence 为 tick 3600、`outcome=failure`、`next=1`；见 `receipts/f08-terminal.json`。因此该次 **没有** 测到自然过期。此结果只覆盖 F06 的失败路径一部分，尚缺暂停退出、重试与旧结果隔离。
- **A05 并行隔离实例：部分完成。** 使用 `/private/tmp/oh-agent-a05-round3.zAq7u5` 的独立数据副本和同一构建，在真实 Studio 中将 BoomBox 从双模型场景移除并提交 r8，再重新挂载并提交 r9；原生视口 r9 抓帧回执和图片见 `receipts/a05-parallel-rev9.json` 与 `screenshots/a05-parallel-rev9.jpg`。随后又移除 r10、重新挂载 r11；批量 UI 工具中途超时后通过 UI revision 核对，仅统计已观察的两次完整移除/重新挂载。尚未完成 20 轮、载入中关闭及资源租约/GPU 指标，A05 仍未通过。
  继续通过 Studio 场景编辑和确认保存至 r19，累计完成 6 轮从双模型场景移除 BoomBox 再加入；r8–r19 共 12 条 Host 操作回执汇总于 `receipts/a05-parallel-operations-r8-r19.json`，r19 原生视口抓帧见 `receipts/a05-parallel-rev19.json` 与 `screenshots/a05-parallel-rev19.jpg`。这些证明场景变更与最后一次渲染，不能证明每次都完成加载和释放；20 轮及其他 A05 判定仍未满足。
  随后完成至 20 轮，r8–r47 的 40 条 Host 操作记录连续且均已保存：`receipts/a05-parallel-operations-r8-r47.json`。最终 r47 的原生视口截图和版本回执分别为 `screenshots/a05-parallel-rev47.jpg` 与 `receipts/a05-parallel-rev47.json`。每轮均经 Studio 预览校验、保存；没有逐次证明模型已完成实际渲染后再移除，也未测载入中关闭、租约释放或 GPU 指标，不能把这 20 轮文档修改直接等同 20 轮资源完整装卸通过。
- **F08 第二次尝试进行中。** 真实 `creator_playtest_start` 返回 run `playtest-6900a0f96b478e2b35e317cf874018ba`，City 已领取后通过 Escape 出现“已暂停”界面，以避免游戏先自然超时；没有更改系统时间或数据库。Host 只读观察为 `claimed`、active slot 1，真实到期 2026-12-02 11:26:30.347 +08:00。回执：`receipts/f08-pause-start.json`、`receipts/f08-pause-observed.json`。到期后仍须检查 Host、UI 取消/刷新、冷启动及新 run，当前不计通过。

## 后续追加（2026-12-02）

- A05 在并行隔离实例中完成 20 轮 Studio 场景编辑：每轮移除 BoomBox、经场景预览、保存，再恢复 BoomBox 并预览保存。Host r8–r47 有 40 条连续操作回执，最终 r47 原生视口抓帧成功（`receipts/a05-parallel-operations-r8-r47.json`、`receipts/a05-parallel-rev47.json`、`screenshots/a05-parallel-rev47.jpg`）。结论仍为部分完成：不能证明每轮移除前模型都已实际装载渲染；载入中关闭、租约释放及 GPU 指标未测，故 A05 不通过。
- F08 首次 run `playtest-7f99f7c97342aa4a1b3a5e07d4da18ce` 在到期前以 `creator_minigame_failed` 结束，见 `receipts/f08-terminal.json`，未自然过期。
- F08 第二次 run `playtest-6900a0f96b478e2b35e317cf874018ba` 进入 City 并由真实 UI Escape 暂停。启动后 Host 为 claimed、活动槽占用，真实 expiresAt 为 2026-12-02 11:26:30.347 +08:00；证据 `receipts/f08-pause-start.json`、`receipts/f08-pause-observed.json`。自然到期后的 Host/UI 恢复及新 run 检查仍未完成。

## 模型视图代码与构建（后续工作区）

在 `f741d68c` 后的未提交工作区，Studio 已新增模型标签与独立 AssetStage；城市官方工厂模型和项目授权 GLB 通过各自作用域选择。城市存在但无模型或数据无效时不回退项目模型。模型来源测试 2 项通过，Studio 全量测试 167 项通过，类型检查和 Vite 构建通过，`scripts/build-macos-app.sh` release 构建退出码 0。构建包含未提交代码，不能视为已发布版本。当前会话无桌面操作工具，新构建尚未在真实 Studio 中操作；V01–V04 的真实渲染、候选隔离、相机和资源释放验收仍未完成。

F08 第二次试玩的隔离进程已退出，数据库只读观察仍为 claimed；到期后的 Host 状态更新、UI 恢复与新 run 未验证，F08 不通过。

## 模型视图桌面首验（2026-12-02 晚）

使用从新 release 包复制并重签的隔离应用 `/private/tmp/oh-agent-model-accept.VHTwFD/Model Acceptance.app`，隔离项目 r47，真实 Studio 窗口出现城市/模型/玩法/剧情/测试五个标签。选择模型后，下拉列出 DamagedHelmet 与 BoomBox，切换两者时界面均显示“模型已加载”；但窗口截图中模型舞台呈空白，未观察到模型。故模型渲染验收 **FAIL**，加载状态文案不能作为渲染成功证据。尚未完成跨视图候选、资源释放和其他 V 组检查。
