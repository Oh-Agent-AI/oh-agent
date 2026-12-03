/**
 * Miami Cinema 内容权威（迁移 SPEC §6.4 / PR-04）：切镜节奏、航拍速度剖面、
 * 昼夜区间（15:00 → 19:36 黄昏渐入）与字卡文案。
 *
 * 本模块是 games/miami-cinema 的运行时权威；`content/cinema-content.json` 是
 * 同一份数据的清单形态（canonical content source），由两侧测试钉住
 * 「文件 == 权威」与 canonical digest。运行时宿主（sealed build / HUD 通道）
 * 接线完成后（SPEC PR-08），引擎与应用将从这里取数，而不是应用内 leaf。
 *
 * 纯数据 leaf：不依赖引擎类型、three 或宿主——只有本包文件与 city-game-sdk 公开入口。
 */

export type CinemaLocaleV1 = "en" | "zh-Hans";

export type MiamiCinemaContentV1 = Readonly<{
  schemaVersion: 1;
  contentId: "miami-cinema-content-v1";
  /** 航拍的昼夜区间（小时）：黄昏渐入，片尾 > 19:00 城市全亮（引擎 citySky 灯光曲线采样）。 */
  dayNightHours: Readonly<{ from: number; to: number }>;
  /** 速度剖面：角速度按 cut 取值（rad/s），离地高度线性映射并夹在 min/max 之间。 */
  speed: Readonly<{ omegaFull: number; omegaShort: number; min: number; max: number; rampSeconds: number }>;
  /** cut="short"：只飞最高楼附近一段弧线；片长超限时按序收窄弧线重排。 */
  shortCut: Readonly<{ maxSeconds: number; sweeps: readonly number[] }>;
  /** 字卡节奏（秒）：片头字卡窗口、城区字卡在机位前后的提前/滞后、片尾字卡与生长回放占比。 */
  cardRhythm: Readonly<{
    titleAtSec: number;
    titleUntilSec: number;
    districtLeadSec: number;
    districtTailSec: number;
    finaleLeadSec: number;
    finaleTailSec: number;
    growthFraction: number;
  }>;
  copy: Readonly<{
    eyebrow: string;
    titleLine: Readonly<Record<CinemaLocaleV1, string>>;
    districtEyebrow: Readonly<Record<CinemaLocaleV1, string>>;
    districtSessionsSuffix: Readonly<Record<CinemaLocaleV1, string>>;
    finaleTail: Readonly<Record<CinemaLocaleV1, string>>;
  }>;
}>;

export const MIAMI_CINEMA_CONTENT_V1: MiamiCinemaContentV1 = Object.freeze({
  schemaVersion: 1,
  contentId: "miami-cinema-content-v1",
  dayNightHours: Object.freeze({ from: 15, to: 19.6 }),
  speed: Object.freeze({ omegaFull: 0.55, omegaShort: 0.61, min: 9, max: 120, rampSeconds: 3 }),
  shortCut: Object.freeze({ maxSeconds: 52, sweeps: Object.freeze([1.4, 1.2, 1, 0.85, 0.7, 0.55]) }),
  cardRhythm: Object.freeze({
    titleAtSec: 0.6,
    titleUntilSec: 5.2,
    districtLeadSec: 2,
    districtTailSec: 2.2,
    finaleLeadSec: 5,
    finaleTailSec: 60,
    growthFraction: 0.7,
  }),
  copy: Object.freeze({
    eyebrow: "AGENT VITALS",
    titleLine: Object.freeze({ en: "{count} sessions, one city", "zh-Hans": "{count} 个会话，一座城市" }),
    districtEyebrow: Object.freeze({ en: "Harness districts", "zh-Hans": "执行环境城区" }),
    districtSessionsSuffix: Object.freeze({ en: " sessions", "zh-Hans": " 个会话" }),
    finaleTail: Object.freeze({ en: " districts · Loaded tokens · Not a bill", "zh-Hans": " 个城区 · 已载入的 token · 非费用账单" }),
  }),
});
