# Miami Cinema（miami.cinema）

官方航拍玩法（cinema）的游戏内容包，沿用 `games/hello-city` 仓库形态。对应迁移 SPEC
[PR-04](../../../docs/CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC_2026-11-19.md)（§6.4 cinematic 数据外置）。

## 状态：City 内容单源，游戏包仍是兼容预览壳

- `content/cinema-content.json`：切镜节奏、航拍速度剖面、昼夜区间（15:00 → 19:36）、字卡文案的
  canonical 清单形态。
- 运行时权威：`packages/agent-vitals-miami-content/src/cinema.ts`。应用内
  `cityCinematicData.ts` 与本包 `src/content.ts` 均保留兼容导出，使用同一份 City 内容。
  两侧测试将 JSON 清单与运行时内容对照，并保留 canonical digest 和行为 golden。
- `src/index.ts`：第一刀 HUD 通道冒烟（`ui.setHud` 发布内容后 `content_preview_complete` 收束）。

## 剩余接线项（不在本刀冒充）

1. 拆分通用镜头规划和 City 导演策略，并通过受控相机 port 驱动；City 主题预设不归游戏包。
2. 完整 HUD 呈现：城区字卡需要城市数据（飞行时长、城区标签/会话数），当前引擎在
   `CityExperience` 的 `city-cinematic-overlay` DOM 通道呈现，迁移到 HUD 通道随宿主接线做。
3. CityApp 的 cinema 闭包、registry entry 和 `city.cinema` 命令仍是用户可见入口；先完成能力入口、
   引用兼容和真实航拍/导出验收，再单独移除旧活动注册。预览壳不能替代航拍。

## 校验

```bash
npm install   # 首次：file: 依赖 city-game-sdk
npm test      # manifest V2 校验 + 内容 digest/对照 + HUD 冒烟
npm run build # esbuild sealed build（P0 原型链路）
```
