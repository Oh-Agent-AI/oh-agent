import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { assertCityPlanPlayable, CITY_PLAN_PRECHECK_BUSY_MS, preflightCityPlanPlayable } from "../src/cityPlanPreflight.ts";

const DUNES = {
  schemaVersion: 1, id: "arid-dunes", version: 1, biome: "arid",
  geography: { generator: "arid-dunes-v1", parameters: { dunes: { duneScale: 190, duneAmplitude: 11, orientationDeg: 18 } } },
  visuals: { themeId: "desert" },
};

test("a seed whose tier-1 plan fails is rejected before it becomes a City", () => {
  assert.throws(() => assertCityPlanPlayable(20261118, DUNES), /planning_outcome_failed/);
});

test("a seed with a usable tier-1 plan passes the preflight", () => {
  assert.doesNotThrow(() => assertCityPlanPlayable(20261117, DUNES));
});

test("malformed seed/profile fails closed", () => {
  assert.throws(() => assertCityPlanPlayable("20261117", DUNES), /planning_outcome_failed/);
  assert.throws(() => assertCityPlanPlayable(20261117, null), /planning_outcome_failed/);
});

// F22: the synchronous tier-1 plan blocks the WebView main thread for seconds; plugin_host fails a
// Studio instance whose pulse is >5s stale unless a busy budget was declared first.
test("preflight declares the busy budget and yields before the blocking plan runs (F22)", async () => {
  const events: string[] = [];
  await preflightCityPlanPlayable(20261117, DUNES, {
    noteBusy: async ms => { events.push(`busy:${ms}`); await Promise.resolve(); events.push("busy-acked"); },
    yieldTick: async () => { events.push("tick"); },
    assertPlayable: () => { events.push("plan"); },
  });
  assert.deepEqual(events, ["busy:15000", "busy-acked", "tick", "plan"]);
  assert.equal(CITY_PLAN_PRECHECK_BUSY_MS, 15_000, "host and SDK both cap the budget at 15s");
});

test("preflight never lets a failing busy notice change the verdict, and never skips the plan", async () => {
  let planned = 0;
  await preflightCityPlanPlayable(1, DUNES, {
    noteBusy: async () => { throw new Error("plugin_backend_unavailable"); },
    yieldTick: async () => {}, assertPlayable: () => { planned += 1; },
  });
  assert.equal(planned, 1);
  await assert.rejects(preflightCityPlanPlayable(20261118, DUNES, { noteBusy: async () => {}, yieldTick: async () => {} }), /planning_outcome_failed/);
});

test("F22 guard: only the preflight module may call the blocking plan check directly", () => {
  const root = new URL("../src/", import.meta.url);
  const offenders: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const next = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) { walk(next); continue; }
      if (!/\.(ts|tsx)$/.test(entry.name) || entry.name === "cityPlanPreflight.ts") continue;
      if (/\bassertCityPlanPlayable\b/.test(readFileSync(next, "utf8"))) offenders.push(next.pathname.slice(root.pathname.length));
    }
  };
  walk(root);
  assert.deepEqual(offenders, [], "use preflightCityPlanPlayable (declares busy first) instead");
});
