import { ensureCityPlan } from "../../../agent-city/ui/src/engine/cityLayout";
import { createCityShape } from "../../../agent-city/ui/src/engine/cityShape";
import { cityWorldBuildConfig, coastalConfigForWorld } from "../../../agent-city/ui/src/engine/cityWorldProfile";

/** The planner result `creator_city_create` rejects on: a seed whose required connection
 * demands cannot be met at the initial tier still produces a City, but the viewport later
 * fails with layout-preparation:planning-outcome-failed. Preflight the same tier-1 plan
 * before the host persists, so a dead seed never gets a City row. `ensureCityPlan` caches
 * the plan, so opening the viewport afterwards reuses it instead of planning twice. */
export function assertCityPlanPlayable(seed: unknown, profile: unknown): void {
  if (!Number.isSafeInteger(seed) || typeof profile !== "object" || profile === null) throw new Error("planning_outcome_failed");
  try {
    const worldProfile = profile as Parameters<typeof cityWorldBuildConfig>[0];
    const world = cityWorldBuildConfig(worldProfile, createCityShape(seed as number));
    const plan = ensureCityPlan(seed as number, 1, coastalConfigForWorld(worldProfile),
      world.geographyGenerator, world.geographyOptions, world.biome);
    if (plan.planningOutcome.status === "failed") throw new Error("planning_outcome_failed");
  } catch (error) {
    if (error instanceof Error && error.message === "planning_outcome_failed") throw error;
    throw new Error("planning_outcome_failed");
  }
}

/** Host busy budget for the synchronous tier-1 plan. plugin_host holds the 5s pulse for
 * `busyMs` (capped at 15s on both sides); the pulse check itself is unchanged. */
export const CITY_PLAN_PRECHECK_BUSY_MS = 15_000;

export type CityPlanPreflightHooks = Readonly<{
  noteBusy?: (budgetMs: number) => Promise<void>;
  yieldTick?: () => Promise<void>;
  assertPlayable?: (seed: unknown, profile: unknown) => void;
}>;

const hostNoteBusy = async (budgetMs: number) => {
  const host = await import("@agent-vitals/app-sdk/ui-host");
  await host.noteBusy(budgetMs);
};
const nextMacrotask = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

/** F22: `assertCityPlanPlayable` blocks the WebView main thread for seconds (cold ~5-6s), longer
 * than plugin_host's 5s heartbeat window, so the host failed the Studio instance with
 * `plugin_unresponsive` before `draft.create` was even sent. Declare the busy stretch first, await
 * the host's acknowledgement, then yield one macrotask so nothing else is mid-flight, and only then
 * block. Every caller must use this, never `assertCityPlanPlayable` directly. Telling the host is
 * best-effort: a failure there must not change the preflight verdict. */
export async function preflightCityPlanPlayable(seed: unknown, profile: unknown, hooks: CityPlanPreflightHooks = {}): Promise<void> {
  try { await (hooks.noteBusy ?? hostNoteBusy)(CITY_PLAN_PRECHECK_BUSY_MS); } catch { /* host pulse is best-effort */ }
  await (hooks.yieldTick ?? nextMacrotask)();
  (hooks.assertPlayable ?? assertCityPlanPlayable)(seed, profile);
}
