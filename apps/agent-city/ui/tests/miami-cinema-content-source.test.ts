import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { MIAMI_CINEMA_CONTENT_V1 } from "../src/engine/cityCinematicData.ts";
import { cinematicCopy } from "../src/engine/cinematicCopy.ts";
import { planCinematicCards } from "../src/engine/cityCinematic.ts";
import type { CityModel } from "../src/cityModel.ts";

// 迁移 SPEC PR-04 / GR-04 等价性证据（引擎侧）：games/miami-cinema 的
// content/cinema-content.json 是官方 cinema 内容的并行源码（worlds/miami 同一模式），
// 运行时权威是应用内 cityCinematicData leaf。这里钉住
// 「文件 == 应用权威」「canonical digest」「字卡计划 golden」「字卡文案 golden」；
// 任何一侧单独漂移都在这里失败，而不是等到航拍成片才暴露。
const contentJsonUrl = new URL("../../../../games/miami-cinema/content/cinema-content.json", import.meta.url);

/** 稳定键序的 canonical JSON（与 games/miami-cinema 测试同一算法）。 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

test("official cinema content source stays identical to the in-code authority", async () => {
  const raw = await readFile(contentJsonUrl, "utf8");
  assert.deepEqual(JSON.parse(raw), MIAMI_CINEMA_CONTENT_V1);
});

test("cinema content digest stays pinned (GR-04)", async () => {
  const raw = await readFile(contentJsonUrl, "utf8");
  const digest = createHash("sha256").update(canonicalJson(JSON.parse(raw))).digest("hex");
  // 外置前原值：CINEMATIC_HOUR_FROM=15/TO=19.6、OMEGA 0.55/0.61、速度 9–120、ramp 3s、
  // short 弧线 [1.4,1.2,1,0.85,0.7,0.55]（上限 52s）、字卡 0.6–5.2 / ±2,2.2 / -5,+60、生长 0.7。
  assert.equal(digest, "7f04bcd598f7a03fb41b025d66e030a9a82a4f70b7ed75d4a62eee4c5226763b");
});

const fixtureModel = {
  windowLabel: "最近 7 天",
  districts: [{ id: "a" }, { id: "b" }, { id: "c" }],
  stats: { tokensTotal: 1234567, renderedSessions: 42, totalSessions: 50 },
} as unknown as CityModel;

test("cinematic copy output stays byte-identical after the copy externalization", () => {
  const title = { atSec: 0.6, untilSec: 5.2, kind: "title" as const, text: fixtureModel.windowLabel, detail: "50" };
  const district = { atSec: 7.3, untilSec: 11.5, kind: "district" as const, text: "Codex", detail: "12" };
  const finale = { atSec: 35, untilSec: 95, kind: "finale" as const, text: "", detail: "" };
  assert.deepEqual(cinematicCopy(fixtureModel, title, "en"), { eyebrow: "AGENT VITALS", title: "42 sessions, one city", subtitle: "Last 7 days · 1,234,567 tokens" });
  assert.deepEqual(cinematicCopy(fixtureModel, title, "zh-Hans"), { eyebrow: "AGENT VITALS", title: "42 个会话，一座城市", subtitle: "最近 7 天 · 1,234,567 tokens" });
  assert.deepEqual(cinematicCopy(fixtureModel, district, "en"), { eyebrow: "Harness districts", title: "Codex", subtitle: "12 sessions" });
  assert.deepEqual(cinematicCopy(fixtureModel, district, "zh-Hans"), { eyebrow: "执行环境城区", title: "Codex", subtitle: "12 个会话" });
  assert.deepEqual(cinematicCopy(fixtureModel, finale, "en"), { title: "1,234,567", subtitle: "3 districts · Loaded tokens · Not a bill" });
  assert.deepEqual(cinematicCopy(fixtureModel, finale, "zh-Hans"), { title: "1,234,567", subtitle: "3 个城区 · 已载入的 token · 非费用账单" });
});

test("card plan stays identical after the rhythm externalization (GR-04)", () => {
  const cards = planCinematicCards({
    durationSec: 40,
    title: { text: "最近 7 天", detail: "50" },
    stops: [
      { label: "Codex", sessionCount: 12, atSec: 9 },
      { label: "Claude", sessionCount: 20, atSec: 25 },
    ],
  }, MIAMI_CINEMA_CONTENT_V1.cardRhythm);
  assert.deepEqual(cards, [
    { atSec: 0.6, untilSec: 5.2, kind: "title", text: "最近 7 天", detail: "50" },
    { atSec: 7, untilSec: 11.2, kind: "district", text: "Codex", detail: "12" },
    { atSec: 23, untilSec: 27.2, kind: "district", text: "Claude", detail: "20" },
    { atSec: 35, untilSec: 100, kind: "finale", text: "", detail: "" },
  ]);
});

test("the migrated numbers keep their pre-externalization values", () => {
  // 与迁移前逐位一致（CityEngine.ts 模块常量与 cityCinematic.ts 内联调参的外置前快照）。
  assert.deepEqual({ ...MIAMI_CINEMA_CONTENT_V1.dayNightHours }, { from: 15, to: 19.6 });
  assert.deepEqual({ ...MIAMI_CINEMA_CONTENT_V1.speed }, { omegaFull: 0.55, omegaShort: 0.61, min: 9, max: 120, rampSeconds: 3 });
  assert.deepEqual({ ...MIAMI_CINEMA_CONTENT_V1.shortCut, sweeps: [...MIAMI_CINEMA_CONTENT_V1.shortCut.sweeps] }, { maxSeconds: 52, sweeps: [1.4, 1.2, 1, 0.85, 0.7, 0.55] });
  assert.deepEqual({ ...MIAMI_CINEMA_CONTENT_V1.cardRhythm }, { titleAtSec: 0.6, titleUntilSec: 5.2, districtLeadSec: 2, districtTailSec: 2.2, finaleLeadSec: 5, finaleTailSec: 60, growthFraction: 0.7 });
});
