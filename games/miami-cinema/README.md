# Miami Cinema（miami.cinema）

官方航拍玩法（cinema）的游戏内容包，沿用 `games/hello-city` 仓库形态。对应迁移 SPEC
[PR-04](../../../docs/CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC_2026-11-19.md)（§6.4 cinematic 数据外置）。

## 状态：并行内容源，引擎消费走应用内 leaf（与 worlds/miami 同模式）

- `content/cinema-content.json`：切镜节奏、航拍速度剖面、昼夜区间（15:00 → 19:36）、字卡文案的
  canonical 清单形态。
- `src/content.ts`：同一份数据的运行时权威（本包内）。
- 应用内权威：`apps/agent-city/ui/src/engine/cityCinematicData.ts`（PR-03 数据 leaf 模式）——
  引擎的 `cityCinematic`（速度/弧线/字卡节奏）、`CityEngine`（昼夜区间）、`cinematicCopy`（文案）
  消费应用内 leaf；`apps/agent-city/ui/tests/miami-cinema-content-source.test.ts` 钉住
  「包文件 == 应用权威」+ canonical digest + 行为 golden（字卡计划、文案输出）。
- `src/index.ts`：第一刀 HUD 通道冒烟（`ui.setHud` 发布内容后 `content_preview_complete` 收束）。

## 剩余接线项（不在本刀冒充）

1. `scene.camera mode:"path"` 驱动相机——SDK 尚无 scene.camera 权限与 port（SPEC §7.1 属
   PR-02 SDK 扩展，未落地）；落地后 `planCinematic` 航线推导整体迁入本包（cinematic director）。
2. 完整 HUD 呈现：城区字卡需要城市数据（飞行时长、城区标签/会话数），当前引擎在
   `CityExperience` 的 `city-cinematic-overlay` DOM 通道呈现，迁移到 HUD 通道随宿主接线做。
3. 宿主接线：sealed build 预置安装 + 活动入口读注册表（SPEC PR-08）时，CityApp 的
   cinema 闭包（`enterMiamiCinema`/`exitMiamiCinema` + registry entry + `city.cinema` 命令）整体
   删除——读码确认它们目前是活接线（工具栏航拍入口），先删会移除用户可见功能且违反
   GR-04 等价性，因此本刀不动，随 PR-08 的 miamiActivityHost/miamiActivityEntries 一起删。

## 校验

```bash
npm install   # 首次：file: 依赖 city-game-sdk
npm test      # manifest V2 校验 + 内容 digest/对照 + HUD 冒烟
npm run build # esbuild sealed build（P0 原型链路）
```
