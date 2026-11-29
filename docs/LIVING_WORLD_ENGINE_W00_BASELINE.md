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
| B02 | 驱动已改用 `counterEquals(errors, 0)`。驱动仍缺真实 City ID 和 Snapshot digest 的绑定及重跑记录。 |
| B03 | Tower Defense 为 Code Game，按 capability-based 协议核验真实 City 选择、快照及安装。声明式 Game 的 Mount 验收单独保留。 |
| B04 | 同一构建的真实 Desktop Task、Preview、Host 确认、持久化与恢复待跑。还需验证双 Preview 隔离，以及关闭重开、无活动会话时的基础世界。 |
| B05 | 已有 holdMs 与跨进程写锁修复。真机的 0/500/5000 ms、切换 Run、并发停止和回执仍待验证。 |
| B06–B07 | 自动修复与成本统计、Code Game scope 跨重启、Gallery Remix 等仍按 [Studio 台账](CREATOR_STUDIO_REFACTOR_EXECUTION_PLAN_2026-11-27.md) 和 RFC 跟踪。 |

## 回归证据

- `2d80be0b` 的启动前预检通过 Studio UI 141 项、City SDK 171 项、Game SDK 87 项、Studio/City 类型检查及合成浏览器导航、补丁确认和草稿切换。测试的 Host 回执来自合成 fixture。
- `node scripts/verify-city-migration.mjs` 通过。整城 `node scripts/verify-city-scene-baseline.mjs` 在 W02 改动前已出现 380/1600 会话 × 日夜四组哈希差异。基线与 W02 worktree 的逐样本差异输出完全一致。冻结前需确认道路、屋顶及网格差异的来源。现有 golden 保留。
- Flight 基线取 `flightParamsFor(600)`。静态场景哈希为 `cee4abf8b1628871`，指定姿态和 0.1 秒动画步进后的哈希为 `aba5fe89bf9a8fcd`，两者均为 11 个网格。每架飞机有 11 个几何体、7 个材质、2 张纹理。W02 在 `scripts/verify-city-game-session.mjs` 固定这些基线，并验证独立实例和释放事件。哈希覆盖网格几何、变换和材质属性，贴图像素和真实 GPU 资源计数待验。
- W02 提取后通过 City 和 Studio 类型检查、Studio UI 141 项、City SDK 171 项、嵌入 City SDK 产物一致性，以及 Flight 运动、竞速和 Game Session 守卫。
- City planner 次数、真机帧时间、纹理和 GPU 资源回落、真实工作区驱动重跑均待记录。

本批次无持久化 schema 变更。W02 的工厂先由原 Flight 入口调用，目录注册、精确资产版本、Host/MCP 发现和 City 接入属于后续工作。回退工厂提取可恢复原 Flight 模型构造，无数据迁移。
