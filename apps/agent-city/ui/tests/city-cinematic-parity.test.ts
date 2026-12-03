import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { planCinematic } from "../src/engine/cityCinematic.ts";

// GR-04 行为等价基线（迁移 SPEC §11）：固定合成城市 + 固定采样步，digest planCinematic
// 的完整输出（durationSec/cards/keyTimes/48 个采样点的 position/target/cursor）。
// 外置切镜节奏、速度剖面与字卡窗口（cityCinematicData / games/miami-cinema）前后，
// 本 fixture 的 full/short 两版 digest 均与基线 12a8a397 逐字节一致（迁移时以
// git show 12a8a397:.../cityCinematic.ts 对同一 fixture 实测核对）。数值或机制单侧
// 漂移会在这里失败。
const layout = {
  urbanBounds: { left: -140, right: 140, north: -120, south: 160 },
  core: { x: 0, z: 0 },
  districts: [
    { id: "d1", slots: new Map([["s1", { x: 60, z: -40 }], ["s2", { x: 80, z: -20 }]]) },
    { id: "d2", slots: new Map([["s1", { x: -70, z: 30 }], ["s2", { x: -50, z: 55 }]]) },
  ],
  bridges: [{ from: { x: 10, z: 10 }, to: { x: 40, z: 30 }, length: 36 }],
  terrain: { height: () => 0 },
};
const model = {
  districts: [
    { id: "d1", tokensTotal: 1200, label: "Codex", sessionCount: 12 },
    { id: "d2", tokensTotal: 800, label: "Claude", sessionCount: 8 },
  ],
  windowStartMs: 0,
  windowEndMs: 86_400_000,
  windowLabel: "最近 7 天",
  stats: { totalSessions: 50, renderedSessions: 42, tokensTotal: 1_234_567 },
} as unknown as Parameters<typeof planCinematic>[1];
const heights = new Map([["hero", { x: 5, z: -8, height: 120, ground: 0 }]]);

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  if (typeof value === "number") return Number(value.toPrecision(12)).toString();
  return JSON.stringify(value) ?? "null";
}

function digestPlan(cut: "full" | "short"): { digest: string; durationSec: number } {
  const plan = planCinematic(layout, model, heights, { cut });
  const steps = 48;
  const samples = [];
  for (let k = 0; k <= steps; k += 1) {
    const seconds = (plan.durationSec * k) / steps;
    const p = plan.position(seconds);
    const t = plan.target(seconds);
    samples.push({ s: seconds, px: p.x, py: p.y, pz: p.z, tx: t.x, ty: t.y, tz: t.z, cursor: plan.cursor(seconds) });
  }
  const digest = createHash("sha256").update(canonicalJson({ durationSec: plan.durationSec, cards: plan.cards, keyTimes: plan.keyTimes, samples })).digest("hex");
  return { digest, durationSec: plan.durationSec };
}

test("the full-cut flight plan digest stays pinned to the migration baseline (GR-04)", () => {
  const { digest, durationSec } = digestPlan("full");
  assert.equal(durationSec > 30 && durationSec < 200, true, `full cut duration out of band: ${durationSec}`);
  assert.equal(digest, "b97e94e8470a238a5ab04ebb2c1e483780b9e72ddc9e848aa3fff165770529e3");
});

test("the short-cut flight plan digest stays pinned to the migration baseline (GR-04)", () => {
  const { digest, durationSec } = digestPlan("short");
  // 短版片长上限 52s（shortCut.maxSeconds）：守卫带 18–55。
  assert.equal(durationSec > 18 && durationSec <= 55, true, `short cut duration out of band: ${durationSec}`);
  assert.equal(digest, "35e62209b6abec881daace53c59d05fc7f0df61daedb12577e620621a2aa6da9");
});
