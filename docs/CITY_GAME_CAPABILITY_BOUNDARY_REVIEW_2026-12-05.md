# City / Game 能力边界审查（CAP-00）

> 2026-12-05；审查集成分支 `codex/city-game-integration@17f07434` 的源码。本文记录可核实的当前接线及迁移计划，不代表 Desktop 验收通过。参考用户提供的《统一创作引擎与轻量游戏包架构 RFC》v1.0；该 RFC 当时仅存在于主工作树的未跟踪文件，未复制或修改它。

## 迁移边界

| 对象 | 当前来源和消费者 | 目标归属与兼容 | 迁移前必须证明 |
|---|---|---|---|
| Cinema 活动 | `CityApp.tsx` 的 `city.cinema` 调用 `startMiamiActivity("cinema")`；活动适配器最终调用 `enterMiamiCinema`，由 `CityEngine.startCinematic` 播放 | 作为 City 可调用的镜头能力；现有活动入口在替代入口及历史引用审计前保留 | 真实长短航拍、取消、镜头与环境恢复；不以新建 Game Run 为目标接口 |
| Cinema 规划、字卡、导出 | `engine/cityCinematic.ts`、`cinematicCopy.ts`、`CityExperience.tsx`；`export/filmJob.ts` 使用 `film.worker.ts` | 通用规划/时间采样逐步与 City 导演策略、预设分离；导出和现有 UI 先保留 | 轨迹、字卡、时长、导出与取消等价；另一个世界的策略明确 |
| Cinema 内容 | City 使用 `engine/cityCinematicData.ts`；`games/miami-cinema/src/content.ts` 和 `content/cinema-content.json` 是并行副本 | 先确定 City 内容的单一权威与旧 ID 映射；迁移时保留原摘要与现有测试 | 三份数据一致及既有 digest，不能单靠重命名消除漂移 |
| Cinema 预览壳 | `games/miami-cinema/src/index.ts` 调 `ui.setHud` 后 `finish`；`miamiCatalog.ts` 与生成注册表仍引用其标识 | 只作为迁移期兼容及内容预览；不是可运行电影的新实现 | 注册表、命令、存档与历史引用逐一审计，真实入口迁出后才能删除 |
| Flight | `games/miami-flight/src` 含确定性模拟、碰撞、赛道及任务；`apps/agent-city/ui/src/game/GameSession.ts` 编排 CityEngine、输入、相机、视觉及音频 | 比赛和评分保留游戏侧；可复用控制机制先通过明确 port 暴露，暂保留现有 shim | 轨迹、碰撞、可见交互及 Desktop 完整赛道；sealed `flight-preview` 即时结束，不能算游戏接线 |
| Driving / 共享相机 | `games/miami-driving/src/VehicleChaseCamera.ts` 和 `driving/cameraCollisionQuery.ts` 由驾驶消费，Flight 经 UI shim 也依赖它们 | 有两个实际消费者，适合后续抽到共享能力；先保留旧导出及原算法 | 两边固定轨迹、净空及失败语义一致；不得让 Flight 依赖 Driving 内容包作为最终边界 |
| Mecha | 规则内核在 `games/miami-mecha`；UI 和活动适配器仍参与运行 | 棋盘、回合与战斗留内容；通用资产和空间能力经公开 port | 真实回合、选择、退出、资产及作用域隔离 |
| 安装 / Host | `preset_games.rs` 把显式选择的 sealed 内容放入 CAS；`city_game_install.rs` 负责 City 安装事务 | 继续使用 Host 现有身份、授权、CAS 与回执；预置安装不等于已经在 City 运行 | 发现→安装→运行→停止→卸载的实际链路；用户版本、权限和 City 实体隔离 |

## 依赖与迁移顺序

1. 审计 Cinema 的活动注册、`city.cinema` 命令、历史引用及电影导出；维持现有用户入口。不要把 `games/miami-cinema` 的 `finish("success")` 视为航拍可用性证据。
2. City 内容和镜头规划先建立单一权威、可注入的输入和回归对照；相机所有权、取消、异常及旧状态恢复需有真实行为测试。迁移只在目标能力不要求 Game Run 后切换，未验证前不删除旧适配器。
3. 预置安装工作可继续，默认不选择尚未验证可玩的预览壳。Flight 先接通真实玩法，再以 Driving 等第二消费者为依据抽离共享相机或控制能力。版本、权限、生命周期先明确，避免创建与既有 Host、Scene、时钟竞争的平行实现。
4. 每次删除 shim、注册、包或测试时列出调用者、等价替代、行为证据及可回滚提交。Cinema 分类变化不解除航拍和导出回归门禁。

## 检查范围及剩余问题

源码归属为静态代码检查；在上述代码基线上安装锁文件依赖并构建 City SDK / Game SDK 后，City 侧 `miami-cinema-content-source.test.ts`、`city-cinematic-parity.test.ts` 共 7 项通过，包内 `npm test` 5 项通过。首次运行因依赖及 SDK dist 未准备失败，准备后重跑通过。这些是内容、规划及预览壳测试，不证明真实相机竞争或 Desktop 导出。历史引用、所有跨包依赖与旧删除文件尚未形成完整逐文件清单；Cinema 存储类型、共享相机 port 和具体版本仍待实现时定义。该审查不改变运行时代码，不证明四款内容已独立运行。
