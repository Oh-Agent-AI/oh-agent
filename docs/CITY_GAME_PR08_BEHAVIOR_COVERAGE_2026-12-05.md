# PR-08 旧入口行为与替代证据

> 对照 `5bafe7db^` 的三个已删除测试文件与 `codex/city-game-integration@9c727c6e`。本表描述不同测试的覆盖范围和空缺，不把 Code Game Preview 的单元测试当作正式安装运行的证明。

| 已删除测试 / 行为 | 当前证据 | 状态与后续 |
|---|---|---|
| `city-interaction-runtime.test.ts`：旧活动经 `InstalledGameRegistry` / `InteractionRouter`、重复 launchId | `packages/agent-vitals-city-game-runtime/tests/interaction.test.ts` 测 Router 身份、重复 launchId、revision/权限/安装状态；`code-game-session-v2.test.ts` 测 Preview 的幂等 | **部分覆盖**：旧 City 活动调用路径已移除；真实 City 安装记录→受信 Router→Run 尚未接线验证。 |
| `game-runtime-entries.test.ts`：启动、遥测、重复 dispose 只退出一次 | `city-activity-coordinator.test.ts` 测 lease 幂等释放；`code-game-session*.test.ts` 测模拟 Preview 的资源清理；`verify-city-game-session.mjs` 测 Flight 会话及场景释放 | **部分覆盖**：未证明正式已安装包的遥测、重复停止与四种活动真实桌面行为。 |
| 同文件：忙时拒绝、异步进入失败 | coordinator 测并发抢占拒绝，Preview 会话测试忙时拒绝及 setup 失败清理；Flight 会话脚本测准备异常后场景 lease 释放 | **部分覆盖**：不能替代真实安装游戏各入口的失败和恢复测试。 |
| 同文件：启动超时不能伪造运行 | 旧入口的轮询和超时实现已删除；新入口无同语义的统一超时测试 | **未覆盖**：先确定新安装运行握手/超时和取消合同，再验证准备超时无活跃 Run、无泄漏并允许重试。不能将不同的固定帧间隔预算称为启动超时测试。 |
| `miami-legacy-adapters.test.ts`：四活动和扑翼原型注册、prepare/失败、顺序与能力目录隔离 | `game-runtime-host.test.ts` 测静态注册表绑定、Creator capability 分离及旧 builtin 注册失败关闭；`ornithopter-entry.test.ts` 测提示映射 | **部分覆盖**：目录绑定不执行 sealed 包；消息纯函数不验证实际进入。需要逐游戏真实运行、拒绝及退出证据。Cinema 目标为创作能力，其航拍和导出单独验收。 |

## 本轮运行记录

在上述 HEAD，City UI 的 `city-activity-coordinator.test.ts`、`code-game-session.test.ts`、`code-game-session-v2.test.ts`、`game-runtime-host.test.ts`、`ornithopter-entry.test.ts` 共 18 项通过；`packages/agent-vitals-city-game-runtime` 12 项测试通过（上一轮同一代码树验证）。上述测试为本地自动化，不覆盖真实 GPU、安装权限或正式 City 存档。`node scripts/verify-city-game-session.mjs` 通过；Node 沙箱报告多个 Three.js 实例和 CJS 弃用提示。

## 阻塞正式验收的合同

1. Host 用安装记录的 City、game、build、状态及版本验证创建正式 Run；不允许调用者自行伪造安装身份或权限。
2. 绑定经 Host 验证的 sealed bytes、资源和授权到运行时；能力缺失、快照过期、取消与准备失败必须失败关闭并释放租约。
3. 实际游戏实现替换 `*-preview` 立即结束入口；Studio 的独立 Preview 与正式 City Run 分别验证。
4. Flight 运行退出、停用或卸载后，City 所有景观实体、运动和持久修订保持；不以 Router 单测代替。

## 后续验证（2026-12-06）

- 启动超时增加了两层自动化覆盖。Host 预备快照到期、丢弃或窗口身份不符时不写入 Run，也不会占用活动槽。V2 Preview 在准备超时后终止会话，即使 setup 迟到返回也会回收资源。正式已安装游戏的 UI、Host 授权与隔离运行器之间仍缺端到端握手。
- 本轮重封存六包并重跑 City 的注册表和运行入口守卫，共 13 项通过。macOS 隔离应用能够打开工作台、Creator Studio 和 revision 0 的 City 视口。兼容入口的 Flight 自由飞行、Driving 加速和 Cinema 航拍证据见集成记录。穿环、正式已安装包运行、Mecha 回合、Cinema 成片及持久景观的真机生命周期仍是旧入口删除门禁。[集成记录](CITY_GAME_INTEGRATION_PROGRESS_2026-12-05.md)

## 相对 dev 的生产删除核对

以 `dev@3928ee49` 的生产文件为基线。现有 City 按钮仍调用各活动原来的会话实现。

| 已删除生产文件 | 现存调用点与覆盖 | 仍需验证 |
| --- | --- | --- |
| `cityInteractionRuntime.ts` | 旧类用合成安装身份检查 Router；实际活动由 `CityApp.tsx` 调用。目前 `InteractionRouter` 在独立 Preview 中使用，运行时包测试覆盖身份和重复启动。 | 真实安装身份、授权、已验证世界和运行握手。 |
| `miamiActivityEntries.ts` | `useCityGame.ts`、Driving 和 Mecha 会话处理各自的准备与停止，Cinema 保留 City 相机入口。Flight 会话脚本验证拒绝、重试和回收；独立 Preview 另有准备超时。 | 各正式活动的就绪、超时和重试行为。 |
| `miamiActivityHost.ts` | 旧宿主只转发活动名称。City 工具栏和地图事件通过 `CityApp.tsx` 分派到实际活动；注册表测试验证四个封存身份。 | 通过受信安装记录选择并运行对应的正式入口。 |
| `packages/agent-vitals-city-game-runtime/src/adapters.ts` | 旧 SDK 适配器只包装应用回调。活动租约由 City 的协调器和会话实现，扑翼入口复用通用飞行练习。 | 同构建的真实遥测、重复停止、场景恢复；Cinema 的能力入口独立验收。 |
