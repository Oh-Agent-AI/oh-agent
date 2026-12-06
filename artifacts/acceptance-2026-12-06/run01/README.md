# RUN-01 真机验收（macOS）Runbook

> 状态：**未执行**（需要人在桌面完成原生 rfd 对话框交互；SPEC §11.5 P-1）。  
> 合同：[SPEC v1.1](../../docs/CITY_GAME_FORMAL_RUNNER_RUN01_SPEC_2026-12-06.md) §10；实现提交至 `c6081e21`。  
> 原则：构建成功/窗口打开/Run 行 active 都不等于可玩。每步记录截图、`city_game_runs` 行与 `city_run` 日志行。

## 0. 夹具

`fixture/` 是真实玩法的非 preview V2 游戏（P1-6）：持续 tick、HUD 实时计数、
读取世界 sites、响应 `thrust`/`confirm` 输入、可主动 `finish`；权限只声明
Runner 实际提供的 `world.read / input.read / ui.hud`（不含 `storage.game`）。
入口 `main`（非 preview），presentation `exclusive`。

本机已验证：`node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs packages/city-game-sdk/scripts/buildGame.ts --workspace artifacts/acceptance-2026-12-06/run01/fixture --out /tmp/run01-builds` 通过（bundle 1481 B，contentDigest `sha256:5b60eceb…`）。

## 1. 环境（隔离 HOME，单实例）

```bash
export AGENT_VITALS_HOME=/tmp/run01-home   # 全程同一目录
cargo build --release -p agent-vitals      # MCP/CLI 用 target/release/agent-vitals
cargo tauri build                          # 或 debug 运行分支 App；tray 检查用 built Oh Agent.app
mkdir -p "$AGENT_VITALS_HOME"
```

- MCP 服务：`AGENT_VITALS_HOME=$AGENT_VITALS_HOME AGENT_VITALS_REPO=$PWD target/release/agent-vitals data-mcp serve --enable-city-tools --allow-local-writes`
- **同一 HOME 只跑一个 App 实例**（宿主所有权锁 P0-1；双实例场景见 A17）。

## 2. 安装夹具到一座 Registry 城市

1. 在 App（或 Studio 流程）创建一座 City，记下 `cityId` 与当前 `revision`。
2. 经 MCP 依次：
   - 构建（如尚未构建）：`creator.code.build`（工作区=本 fixture）或直接用上面 buildGame 产物装入 CAS；
   - `creator.code.install.preview`（`buildId`、`targetCityId`、`expectedCityRevision`、`operationId`）；
   - `creator.code.install.commit`（`previewId`、`operationId`）。
3. 期望：`city_game_installations` 一行 `status='installed'`；`city.game.install.list`（City 面）`launchable=true`。

## 3. 验收步骤（SPEC §10.3 A1–A17）

| # | 操作 | 预期 |
|---|---|---|
| A1 | 启动 App，主 City 窗口工具栏「已安装游戏」 | 面板列出夹具行，可启动 |
| A2 | 点启动，对话框选 **No** | 面板提示已取消；`city_game_runs` 行数不变 |
| A3 | 点启动，选 **Yes** | Runner 窗口打开，城市为该 City 来源，HUD ticks 增长 |
| A4 | 运行中改写 CAS `game.js` | Runner 继续运行；关闭后再次启动得 `game_package_integrity_failed`（**测完复原 CAS 字节**） |
| A5 | 运行中经 Studio 面 deactivate | ≤2 个轮询周期内自停显示「运行已撤销」；Run 行 stopped、slot 空 |
| A6 | 关 Runner 窗口后再启动 | 不出现 `game_activity_busy` |
| A7 | 对话框停留 >30 s 再选 Yes | `game_launch_expired`；无 Run 行 |
| A8 | 快速连点启动 | 只有一个对话框 |
| A9 | Runner 页面脚本调用 `plugin_request` / `code_game_preview_request` / `plugin_open`；并 `location.href` 外部 URL | 全部被拒；导航被拒（§5.6） |
| A10 | 主窗口点「停止」 | Runner 自停 |
| A11 | 夹具内：按 thrust 有反应、按 confirm 结束 | HUD thrust 变化；`finished`（P1-6 真实玩法证据） |
| A12 | Preview 回归：四模板预览 | 仍 `finished/success` |
| A13 | 对话框打开时关闭主窗口再重开 | 无残留 active Run 行 |
| A14 | =A11 汇总证据 | ticks/sites/thrust 截图 |
| A15 | =A9 导航部分 | 记录被拒截图 |
| A16 | 启动后不 claim，等 60 s | Host 清扫释放并关窗；Run 行 stopped（P0-2） |
| A17 | 同 HOME 起第二个 App 实例并启动 | 第二实例 `game_run_host_busy`；第一实例运行不受影响（P0-1） |

## 4. 证据落盘

截图与本表执行记录存放于本目录（`receipts/`、`screenshots/`、`logs/`），
验收完成后按 SPEC §11 提交 A-1（`docs(city-game): record RUN-01 acceptance evidence`）。
未执行/失败项如实记录，不得为通过而删除生命周期断言或放宽权限检查。
