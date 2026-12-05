# agent-city-games 拆仓准备清单（PR-S 前置，2026-12-05）

为 PRIORITY SPEC 的 PR-S（`agent-city-games` 独立仓）准备。本文档只做映射与清单，
不执行搬迁；时序上在 PR-09 打包验收之后执行（PRIORITY SPEC §5：拆仓已由 PR-S 前移，
PR-08' 只做预置安装接线）。

## 1. 搬迁范围（路径映射）

| 主仓路径 | 新仓路径 | 说明 |
|---|---|---|
| `games/hello-city/` | `games/hello-city/` | 社区样例 |
| `games/tower-defense/` | `games/tower-defense/` | 社区样例 |
| `games/miami-flight/` | `games/miami-flight/` | 官方；manifest/封存产物随包 |
| `games/miami-driving/` | `games/miami-driving/` | 官方 |
| `games/miami-mecha/` | `games/miami-mecha/` | 官方 |
| `games/miami-cinema/` | `games/miami-cinema/` | 官方 |
| `scripts/builtin-games-lib.mjs` | `scripts/builtin-games-lib.mjs` | 封存/注册表共享库 |
| `scripts/build-builtin-games-registry.mjs` | `scripts/build-builtin-games-registry.mjs` | 注册表聚合 |
| `scripts/seal-builtin-games.mjs` | `scripts/seal-builtin-games.mjs` | 封存流水线 |
| `scripts/prepare-builtin-game-resources.mjs` | `ci/prepare-preset-resources.mjs` | 预置资源（改名入 ci/） |
| `scripts/rehearse-pr09-preset-chain.mjs` | `ci/rehearse-preset-chain.mjs` | 链路演练 |
| `packages/city-game-sdk/` | `packages/city-game-sdk/` | 游戏 SDK（bundles 内联其公共面） |
| `packages/agent-vitals-city-game-runtime/` | `packages/city-game-runtime/` | 契约/交互路由 |
| `packages/agent-vitals-camera-runtime/` | `packages/camera-runtime/` | 共享相机（Flight/Driving 共用） |
| `packages/agent-vitals-miami-content/` | `packages/miami-content/` | 航拍内容单源 |
| SPEC 的 `parity/`、`ci/` | 同名目录 | 迁移等价基线与打包流水线（首包时落库） |

**留在主仓**：`apps/`（agent-city/Studio/desktop）、`packages/agent-vitals-city-sdk/`
（city SDK 是平台面）、`packages/agent-vitals-asset-runtime/`、`docs/`（迁移 SPEC/审计
留主仓存档，新仓带链接）、`scripts/mecha-ts-register.mjs` 及其余 app 侧脚本。
`apps/desktop/src-tauri/builtin-game-resources/`、`code-game/` 保持构建产物（不入库）。

## 2. 主仓内的反向引用（搬迁时必须改线的消费点）

- `apps/agent-city/ui/package.json`：`file:` 依赖 `@oh-agent/miami-mecha`、
  `@oh-agent/miami-flight`、`@oh-agent/city-game-sdk` → 换 pinned registry 语义
  （`builtin-games.json` 已是权威身份面；workspace 链接仅开发态）。
- `apps/agent-city/ui/src/game/runtime/builtin-games.json` 与生成 TS：`packageDir`
  指向 `games/...`——拆仓后聚合脚本跨仓读取（ci 阶段产物提交回主仓 or 新仓出registry、
  主仓消费 digest——**待决策 D1**）。
- `apps/desktop/src-tauri`：`builtin-game-resources/` 由 prepare 脚本生成，路径经
  `apps/desktop/preset-games.selection.json` + 封存注册表——脚本搬 `ci/` 后 CWD 约定改。
- `scripts/verify-city-suite.mjs`（game 组守卫）：部分守卫消费 `games/` 源码——拆仓后
  game 组守卫随包走新仓 CI，主仓保留冒烟子集（**待决策 D2**：守卫归属切分清单）。
- Rust：`game_storage.rs`/`preset_games.rs`/`city_game_install.rs` 只消费 digest 与
  资源树，不引用源码路径——无需改。
- `docs/CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC_2026-11-19.md` §7 目录图即本清单的
  目标形态；GR-01/GR-02/GR-04 守卫随包迁新仓 CI。

## 3. Git 历史策略

- 用 `git filter-repo --path games/ --path scripts/builtin-games-lib.mjs ...` 生成新仓
  首提交链（保留迁移历史）；主仓侧同法瘦身 or 保留只读历史（**待决策 D3**：主仓是否
  保留 games/ 历史路径）。
- 迁移基线 commit：当前 `claude/city-game-decouple-phase1` 合并 dev 后的 SHA（执行时
  重新钉）；新仓 README 记录「主仓 SHA ↔ 新仓根」映射表（跨仓考古入口）。

## 4. CI / 工作区差异

- 新仓 npm workspaces：`games/*` + `packages/*`；node_modules 独立，解除主仓
  `file:` 链接深度问题（本波 worktree 协议里反复踩到的 5/6 层符号链接坑随之消失）。
- 新仓 CI 必跑：六包 `npm run build`+tests、seal→registry 幂等、GR-02/GR-04、
  `ci/rehearse-preset-chain.mjs`；主仓 CI 保留 city fast/Studio/Rust/host 面。
- 版本策略：新仓包版本独立语义化；主仓经 `builtin-games.json` 的 digest 钉住身份，
  不依赖 semver 语义（构建身份即真相）。

## 5. 执行前检查单（PR-S PR 的 DoD）

- [ ] D1–D3 决策落定（registry 产物归属、守卫切分清单、主仓历史策略）
- [ ] filter-repo 映射 dry-run 通过（路径表逐条核对）
- [ ] 新仓首次完整 CI 绿（六包 build+test、seal 幂等、GR 守卫）
- [ ] 主仓改线后全链绿（city fast、Studio、desktop Rust、边界守卫 17 条不变）
- [ ] `builtin-games.json` 在新仓重聚合后 registryDigest 与主仓消费面一致
- [ ] 审计文档回填 PR-S 执行记录与跨仓映射表
