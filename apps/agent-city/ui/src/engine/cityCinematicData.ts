/**
 * Miami 航拍（cinema）内容数据 leaf（迁移 SPEC §6.4 / PR-04：「cinematic 数据外置」）。
 *
 * 纯数据 leaf（PR-03 cityWorldProfileData 同一模式）：不依赖引擎实现——cityCinematic
 * （切镜节奏/速度剖面）、CityEngine（昼夜区间）、cinematicCopy（字卡文案）反过来消费
 * 这里同一份数字。games/miami-cinema 的 content/cinema-content.json 是同一份数据的
 * 清单形态，`apps/agent-city/ui/tests/miami-cinema-content-source.test.ts` 钉住
 * 「文件 == 应用权威」与 canonical digest。运行时权威在应用内常量；宿主经 sealed
 * build / HUD 通道取数的完整接线是 PR-08 项（见包 README 的剩余接线登记）。
 * 数值与外置前逐位一致。
 */

export type CinemaLocaleV1 = "en" | "zh-Hans";

export type MiamiCinemaContentV1 = Readonly<{
  schemaVersion: 1;
  contentId: "miami-cinema-content-v1";
  /** 航拍的昼夜区间（小时）：黄昏渐入，片尾 > 19:00 城市全亮（citySky 灯光曲线采样）。 */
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
