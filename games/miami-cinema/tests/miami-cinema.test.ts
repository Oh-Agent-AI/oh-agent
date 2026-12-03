import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import type { GameContextV2 } from "@oh-agent/city-game-sdk";
import { MIAMI_CINEMA_CONTENT_V1 } from "../src/content.ts";
import game from "../src/index.ts";

// 迁移 SPEC PR-04 / GR-04 等价性证据（本包侧）：
//   1) manifest V2 通过宿主同一校验器；
//   2) content/cinema-content.json（清单形态）== src/content.ts（运行时权威）；
//   3) canonical digest 钉死——内容任何一侧单独漂移都在这里失败；
//   4) HUD 通道冒烟：setup 把内容发布到 ui.setHud 并以 content_preview_complete 收束。
const contentJsonUrl = new URL("../content/cinema-content.json", import.meta.url);

/** 稳定键序的 canonical JSON（等价性 digest 的输入；两侧行为一致是前提）。 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const contentDigest = createHash("sha256").update(canonicalJson(MIAMI_CINEMA_CONTENT_V1)).digest("hex");

test("game manifest passes the host V2 validator", () => {
  const manifest = JSON.parse(readFileSync(new URL("../game.manifest.json", import.meta.url), "utf8")) as unknown;
  const validated = validateCodeGameManifestV2(manifest);
  assert.equal(validated.ok, true, JSON.stringify(validated.diagnostics));
  if (validated.ok) assert.equal(validated.value.gameId, game.id);
});

test("cinema content source stays identical to the package authority", () => {
  const raw = readFileSync(contentJsonUrl, "utf8");
  assert.deepEqual(JSON.parse(raw), MIAMI_CINEMA_CONTENT_V1);
});

test("cinema content digest stays pinned (GR-04)", () => {
  // 改内容 = 改片子：必须与引擎侧 miami-cinema-content-source.test.ts 同步更新并说明。
  assert.equal(contentDigest, "7f04bcd598f7a03fb41b025d66e030a9a82a4f70b7ed75d4a62eee4c5226763b");
});

test("the packaged content keeps the migrated Miami cinema numbers", () => {
  // 外置前的原值（engine/CityEngine.ts CINEMATIC_HOUR_FROM/TO 与 cityCinematic.ts 调参）。
  assert.equal(MIAMI_CINEMA_CONTENT_V1.dayNightHours.from, 15);
  assert.equal(MIAMI_CINEMA_CONTENT_V1.dayNightHours.to, 19.6);
  assert.equal(MIAMI_CINEMA_CONTENT_V1.speed.omegaShort, 0.61);
  assert.equal(MIAMI_CINEMA_CONTENT_V1.speed.omegaFull, 0.55);
  assert.deepEqual([...MIAMI_CINEMA_CONTENT_V1.shortCut.sweeps], [1.4, 1.2, 1, 0.85, 0.7, 0.55]);
  assert.equal(MIAMI_CINEMA_CONTENT_V1.shortCut.maxSeconds, 52);
});

type SetupContext = Pick<GameContextV2, "ui"> & { finish: GameContextV2["finish"] };

test("setup publishes the content over the HUD channel and finishes cleanly", () => {
  const hud: unknown[] = [];
  const finished: Array<{ outcome: string; reason?: string }> = [];
  const context = {
    ui: { setHud: (snapshot: Readonly<Record<string, unknown>>) => hud.push(snapshot) },
    finish: (outcome: "success" | "failure", reason?: string) => finished.push({ outcome, reason }),
  } as unknown as SetupContext;
  game.setup(context as never);
  assert.equal(hud.length, 1);
  assert.deepEqual(hud[0], {
    game: "miami.cinema",
    contentId: "miami-cinema-content-v1",
    dayNightHours: { from: 15, to: 19.6 },
    cardRhythm: { titleAtSec: 0.6, titleUntilSec: 5.2, districtLeadSec: 2, districtTailSec: 2.2, finaleLeadSec: 5, finaleTailSec: 60, growthFraction: 0.7 },
    copy: MIAMI_CINEMA_CONTENT_V1.copy,
  });
  assert.deepEqual(finished, [{ outcome: "success", reason: "content_preview_complete" }]);
});
