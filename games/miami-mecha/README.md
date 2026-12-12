# Miami Mecha（miami.mecha）

官方回合战棋（mecha）的**确定性规则内核**游戏包，沿用 `games/hello-city` 仓库形态。
对应迁移 SPEC [PR-05](../../../docs/CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC_2026-11-19.md)
（storage 接线按 §6.3、GLB 预算按 R4；远程对战保持宿主内，R1）。

## 本刀切了什么

规则内核（可确定性重放的纯函数面）整体迁入本包，54 个模块按原相对结构落在 `src/`：

- 棋盘/地形/寻路/事件口（`board.ts`）、整包战斗结算（`combat.ts`）、建局与回合入口
  （`rules.ts`）、部署（`deployment.ts`）、草稿与计划评分（`planning.ts`、`ai/`）；
- v1.5 命令流回合状态机（`sequentialTurn.ts`）、控制器（`sequentialController.ts`）、
  写前持久化 port（`sequentialDurable.ts`）、本地回放档案（`sequentialReplay.ts`）、
  回放包（`sequentialReplayBundle.ts`）、会话恢复（`session/SequentialMatchSession.ts`）；
- 契约：`contracts/{match,arena,sequentialTransport,transport,battleExtension}.ts`、
  站点数据契约（`site.ts`，`CityMechaSite`/`CityMechaBuilding` 类型单源，应用侧
  `citySite.ts` 改为从这里 re-export）；
- 存储 port（`storage.ts`：`CheckpointBackend` + checkpoint schema 校验）；
  写前 port（`SequentialDurableStore`）在 `sequentialDurable.ts`；
- GLB 预算数据（`assets.ts`，R4 定案，见下）。
- 怪物内容契约（`monsters/{contracts,catalog}.ts`）；展示/视觉怪物的 registry、
  legacy 适配与渲染留在应用侧。

迁移方式：`git mv` 原文件逐字节搬入（等价性因此可钉死），应用侧旧路径保留
**re-export shim**（`export * from "@oh-agent/miami-mecha/<module>"`），应用 UI、
既有 mecha 测试与 desktop 远程 fixture 的相对路径全部不变。

## GR-04 等价性证据（硬要求）

`tests/gr04-equivalence.test.ts`：固定配置（v1.5 siege + 固定部署 + 固定波次）、
固定命令脚本逐步 tick 的 `SequentialController`（`SequentialMechaMatch` 的无头等价面）、
`evaluatePlan`/`previewPlan`（`MechaPlanEvaluation` 的核心）与整档案逐命令重放，
全部观测点输出 canonical JSON，digest 硬钉为：

- 总 digest `1875baab4ca3ac134796641b530669570a5274742e0a4057a7955c65d56527a0`；
- A~F 分段 digest 逐段钉死（site→match、部署、固定步 tick、证据恢复、计划评分、档案重放）。

基线来源：`git show a26312ae:apps/agent-city/ui/src/game/mecha/<file>` 原实现，在独立
目录用同一探针实测（`node --experimental-transform-types` + `scripts/mecha-ts-register.mjs`，
Node 22；基线与迁移前工作树两次实测一致）。改规则 = 改基线，必须同时更新两处并说明。

## storage 接线（§6.3 现状）

`storage.game` 宿主实现（Rust 侧 installation+playerScope KV）**尚未落地**。本刀把
mecha 的存储读写收敛为 **port/注入**，内核与包不直连宿主：

- 写前持久化：`SequentialDurableStore.commit(expectedRevision, records)`（CAS），
  由 `sequentialCheckpoint.ts`（应用侧）的 `checkpointStore` 注入实现；
- 检查点：`CheckpointBackend.read/write`（CAS + 读回验证），port 与 schema 校验在本包
  `storage.ts`；`plugin.state.*`/IndexedDB/legacy `mecha-replays:v1` 适配器留在应用侧。

## GLB 预算（R4 定案）

`assets.ts` 以数据钉死事实与决策：7 件机甲 GLB 共 6,124,829 字节，超出宿主预览上限
`game_preview_too_large`（`creator_code_game.rs MAX_PREVIEW_TOTAL_BYTES = 5,000,000`）。
**定案取方案二：GLB 为安装期按需资产**（manifest `assets[]` 声明 + 运行时有界读取），
预览 build 只带规则内核与 HUD 逻辑；不采用"上调预览预算"。模型工厂/加载机制留引擎与
应用侧，GLB 文件本刀仍在 `apps/agent-city/ui/src/assets/mecha/`；
`apps/agent-city/ui/tests/mecha-asset-budget.test.ts` 钉住「包清单 == 应用实际文件」。

## 正式对局入口 `mecha-run`（RUN-04 垂直切片）

`src/run.ts` 导出 `mechaRun`（manifest entry `mecha-run`，由 `src/index.ts` 转出；`default`
仍是预览壳）。这是 City Game 正式 Runner 里的切片：宿主注入战场候选
（`ctx.battle.sites()`，RUN-04 D4-03 候选 C）→ HUD 选战场 → 点选机甲、移动、攻击 →
结束回合 → 敌方回合 → 规则层判定胜负。规则全部来自本包内核，入口只做指令翻译与
最简演出（代理 GLB 的位置插值）；玩法规则不进 SDK（I4-03），入口不读 DOM（I4-04）。

- 权限：`world.read` / `ui.hud` / `entities.write.owned` / `camera.control`——入口实际用到的
  四个面；`tests/miami-mecha-manifest.test.ts` 守卫「声明的每个权限都必须被用到」。
- 代理资产：`assets/mecha.glb`、`assets/kaiju.glb`（`scripts/build-proxy-glb.mjs` 生成），
  清单 `MIAMI_MECHA_PROXY_ASSETS_V1`，与 R4 的正式模型清单分开；正式模型迁移后替换退役。
- 封存：`npm run build` → `dist/<buildId>/`，按 Flight / Driving 先例纳入 git；
  `tests/mecha-sealed.test.ts` 钉住封存件并在真实 V2 Host 上驱动它。
  **源码或 manifest 改动后必须重新封存，并更新
  `apps/agent-city/ui/src/game/runtime/builtin-games.json` 的 `miami.mecha` 条目**——
  没有自动守卫能发现过期的封存件。
- 真机验收尚未进行（RUN-04.4）；桌面预置选择里没有本包。

## 剩余接线项（不在本刀冒充）

1. **宿主 storage.game 实现**（Rust KV + `game_storage_unavailable` 语义）落地后，
   应用侧 `plugin.state.*` 适配器整体替换为宿主 port 实现；旧 stateKeys
   （`mecha-replays:v1`、`mecha-replay-library:v1`、`mecha-checkpoint:v1`）一次性迁移
   读取（SPEC §11 / R5，兼容期只读一个版本）。
2. **GLB 安装资产接线**（PR-08 打包）：manifest `assets[]` 按 `MIAMI_MECHA_GLB_MANIFEST_V1`
   生成、sealed build 分离预览/安装资产、运行时有界读取；GLB 文件随包搬迁在该刀完成。
3. **UI 组件与宿主接线留在 apps**（本刀设计如此）：`Mecha*` 组件、`SequentialMechaMatch.tsx`、
   `MechaModeRuntime.ts`、HUD/呈现层、`miamiActivityHost` 注册——PR-08 删闭包时随注册表改造。
4. **远程对战保持宿主内**（R1，SPEC 明文）：`RemoteMatchClient`/`remoteRequest`/
   `SequentialRemoteControls`/`sequentialRemoteStop`/`restoreRemoteCheckpoint`/
   `session/SequentialRemoteHost.ts` 不迁移；外置口子随单独 RFC。
   desktop fixture 的 3 条已知边（审计账本）原样保留，PR-08 处理。
5. **sealed build / 活动入口**：预置安装、`builtin-games.json`、入口读注册表（SPEC PR-08）。

## 校验

```bash
npm install   # 首次：file: 依赖 city-game-sdk
npm test      # GR-04 digest 钉测 + manifest V2 + 资产清单 + 存储 port 契约 + 正式入口（交互 / 真实 Host / 封存件）
npm run build # esbuild sealed build（预览 build 不含正式 GLB；切片代理 GLB 随封存件走）
```
