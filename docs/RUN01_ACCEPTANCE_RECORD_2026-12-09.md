# RUN-01 验收记录（2026-12-09）

> **RUN-01 未完整验收通过，未达正式发布标准。** 本文是 #73 合入 dev 时的验收状态摘要。
> 原始证据在 box：`/workspace/linux-pr71-run01-20261207/LEDGER.md`、`PACKAGE-IDENTITY.md`、`screenshots/run-<sha>/`（不在仓库内）。

## 1. 合入状态
| PR | 内容 | 状态 |
|---|---|---|
| #71 | Linux 正式 Flight 运行 | 已合入 dev（merge `b1d436d1`） |
| #72 | City Onboarding（F16） | 已合入 dev（merge `172700c9`） |
| #73 | RUN-01 未结发现修复 | 已合入 dev（merge `02a61196`，head `0495497d`） |

#73 合入前：head `0495497d31cc`，Verify 48234022610 ✅，Packages 48234022655 ✅。Bear 本人于 2026-12-09 17:06 Perth 批准合入。

## 2. Release Gate：9/12
| # | 项 | 结果 |
|---|---|---|
| 1 | Windows / Linux 包构建 | ✅（Windows 仅构建） |
| 2 | Linux 新包真机 | ✅ |
| 3 | 授权 Yes / No / Timeout / Closed | ✅ |
| 4 | 启动 → 运行 → 手动停止 | ✅ |
| 5 | 运行中停用 / 卸载 | ✅ |
| 6 | 停用 / 卸载后重装 | ✅ |
| 7 | Studio + City 并发修改安装 | ✅ |
| 8 | 轮询乱序 / 延迟（jitter） | ✅ |
| 9 | 心跳停滞 → 自动恢复 | ✅（单次 9 s） |
| 10 | Runner 关窗与资源释放 | ❌ 部分：Web 进程已释放，NetworkProcess 残留（F43） |
| 11 | F16 B1–B6 | ❌ B6 macOS/Windows 未测 |
| 12 | F31 软件渲染诊断 | ❌ 无产品结论 |

## 3. 本轮修复摘要
| 编号 | 内容 |
|---|---|
| F40 | Runner/Preview 关窗后 WebKitWebProcess 不退出。根因：Linux 上 tauri-runtime-wry 保持每个 data_directory 的 WebContext 到应用退出（tauri#14626）。修复：关窗前 `terminate_web_process()`。 |
| F42 | Mecha 页 `window.confirm` → 游戏内确认卡；最终评审收尾：意图 + 目标指纹，点确认按最新状态重新校验；确认期间锁冲突操作；源码守卫覆盖裸 confirm/alert/prompt。 |
| F44 | 货架错误拆为 actionError / pollError，显示 actionError ?? pollError。 |
| Gate 3 | GTK 对话框 × / Esc 由 No 改为记 `closed`。 |
| Gate 8 | 验收用 `install.list` jitter 钩子（默认关闭）。 |

## 4. 未结项与 Issue
| 项 | 阻塞性 | Issue |
|---|---|---|
| F43 Linux NetworkProcess 累积 | Linux Release Blocker；不阻塞 dev | [#74](https://github.com/Oh-Agent-AI/oh-agent/issues/74) |
| F42 Mecha 真机对战（需有 apron 的 City） | 阻塞 Mecha 正式发布；不阻塞 dev | [#75](https://github.com/Oh-Agent-AI/oh-agent/issues/75) |
| F16 B1–B6 完整回归 | 阻塞正式发布；不阻塞 dev | [#76](https://github.com/Oh-Agent-AI/oh-agent/issues/76) |
| macOS / Windows 真机验收 | 阻塞对应平台正式发布；不阻塞 dev | [#77](https://github.com/Oh-Agent-AI/oh-agent/issues/77) |
| F31 软件渲染与鼠标诊断 | 视结论；不阻塞 dev | [#78](https://github.com/Oh-Agent-AI/oh-agent/issues/78) |

## 5. 后续路线
RUN-02 规格审查 → W00 → W06 / COMM-02 → Alpha。F43 与跨平台验收并行。不在本记录范围内开始 RUN-02 实现。
