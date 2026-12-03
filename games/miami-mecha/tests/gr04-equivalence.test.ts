import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { bossPrepare, createMatch, previewPlan } from "../src/rules.ts";
import { deployableCells } from "../src/deployment.ts";
import { blankDraft, draftPlan } from "../src/planning.ts";
import { evaluatePlan } from "../src/ai.ts";
import { matchFromSite } from "../src/matchFromSite.ts";
import { canonicalJson } from "../src/contracts/match.ts";
import { SequentialController } from "../src/sequentialController.ts";
import { createSequentialArchive, replaySequentialArchive } from "../src/sequentialReplay.ts";
import type { Cell } from "../src/rules.ts";
import type { CityMechaSite } from "../src/site.ts";

/**
 * GR-04 单包等价性证据（迁移 SPEC §10 PR-05 / §11）。
 *
 * 基线来源：`git show a26312ae:apps/agent-city/ui/src/game/mecha/<file>` 的原实现，
 * 在独立目录用同一探针脚本实测（node --experimental-transform-types +
 * scripts/mecha-ts-register.mjs，Node 22）。探针以固定配置（seed）开局、
 * 固定命令脚本逐步 tick，每个观测点输出一行带标签的 canonical JSON，
 * 总 digest = sha256(全部行按序拼接)。迁移后本包内核必须逐字节复现。
 *
 * 断言为硬钉：内核任何行为漂移都在这里失败；有意改规则必须同时更新基线
 * 证据并在变更说明里记录（不许以"视觉一致"替代）。
 */

const BASELINE_DIGEST = "1875baab4ca3ac134796641b530669570a5274742e0a4057a7955c65d56527a0";
const BASELINE_SECTION_DIGESTS: Record<string, string> = {
  A: "1096910a18c9e55a802fb6e715f049efb6759014b7d733a316d1ebf11845a700",
  B: "23f353911df3bae139cb03571a6132632bfff9d97b14802dba155354eb57d5f2",
  C: "035c6580b67652a1d16069b296a90e6bad88df31b8c8a293b8d29712ceff30ff",
  D: "ce1c518bde072680d0eed9ddebf341b34aa9c51c40903e52df002ac5cfff72d0",
  E: "dfd2730edf47b58abc814827fb45ddbaf31148561826895e58568dfbc42c227c",
  F: "27cad5bc11e02166140f05ae641cd9cf6b49c0417dfa04a8c1437d48b5ffb098",
};

const lines: string[] = [];
const emitLine = (label: string, value: unknown) => { lines.push(`${label}:${JSON.stringify(value)}`); };

// ---- Section A: site -> match creation（桌面 fixture 同款入口形态）----
const terrain = Array.from({ length: 10 }, () => Array<string>(10).fill("land"));
terrain[4]![2] = "water";
terrain[6]![6] = "mountain";
terrain[8]![4] = "road";
terrain[8]![5] = "road";
const heights = Array.from({ length: 10 }, (_, y) => Array.from({ length: 10 }, (_, x) => (y >= 6 && x >= 6 ? 1.5 : 0)));
const site = {
  originX: 10, originZ: 20, yaw: 0, cellW: 8, cellD: 8,
  terrain, heights,
  buildings: [{ id: "site-tower", cells: [{ x: 4, y: 4 }], x: 42, z: 52, yaw: 0, ground: 0, height: 12 }],
  blocked: [{ x: 3, y: 4 }, { x: 5, y: 2 }],
  mechs: [{ id: "Assault", pos: { x: 2, y: 9 } }, { id: "Gunner", pos: { x: 5, y: 9 } }, { id: "Support", pos: { x: 8, y: 9 } }],
  boss: { x: 4, y: 0 },
  raiders: [{ id: "raider-a", pos: { x: 1, y: 3 } }, { id: "raider-b", pos: { x: 8, y: 3 } }],
  spawnSpread: 0,
} as unknown as CityMechaSite;
emitLine("A.site", site);
const siteMatch = matchFromSite(site, { preset: "covers_sparse_mid", script: "siege", difficulty: "normal", stake: "all" });
bossPrepare(siteMatch);
emitLine("A.matchFromSite", canonicalJson(siteMatch));

// ---- Section B: v1.5 deployment match + controller deployment ----
const fresh = createMatch({
  preset: "covers_sparse_mid", script: "siege", ruleset: "mecha-v1.5", difficulty: "normal",
  deployment: true, waves: { count: 2, raidersPerWave: 1, spawns: [{ x: 1, y: 4 }, { x: 8, y: 4 }] },
});
emitLine("B.fresh", canonicalJson(fresh));
emitLine("B.deployable", deployableCells(fresh).map((c) => `${c.x},${c.y}`));
const controller = new SequentialController(structuredClone(fresh));
for (const p of [{ mechId: "Assault", pos: { x: 2, y: 9 } }, { mechId: "Gunner", pos: { x: 5, y: 9 } }, { mechId: "Support", pos: { x: 8, y: 9 } }]) {
  controller.place(p.mechId, p.pos as Cell);
}
emitLine("B.placements", controller.getState().placements);
controller.confirmDeployment();
emitLine("B.confirmed", canonicalJson(controller.getState().match));

// ---- Section C: fixed-step command script through the live authority ----
type Step = { label: string; make?: () => Record<string, unknown>; ai?: boolean; suggest?: boolean };
const steps: Step[] = [
  { label: "C.t1.assault-move", make: () => ({ kind: "move", mech: "Assault", to: { x: 2, y: 6 } }) },
  { label: "C.t1.assault-shoot", make: () => ({ kind: "act", mech: "Assault", action: { kind: "shoot", target: "boss" } }) },
  { label: "C.t1.gunner-shoot", make: () => ({ kind: "act", mech: "Gunner", action: { kind: "shoot", target: "boss" } }) },
  { label: "C.t1.support-repair", make: () => ({ kind: "act", mech: "Support", action: { kind: "repair", target: "Assault" } }) },
  { label: "C.t1.invalid-move", make: () => ({ kind: "move", mech: "Assault", to: { x: 0, y: 0 } }) },
  { label: "C.t1.end", make: () => ({ kind: "end", confirmUnused: true }) },
  { label: "C.t2.ai-suggest", suggest: true },
  { label: "C.t2.ai-autostep", ai: true },
  { label: "C.t2.gunner-move", make: () => ({ kind: "move", mech: "Gunner", to: { x: 5, y: 6 } }) },
  { label: "C.t2.gunner-shoot", make: () => ({ kind: "act", mech: "Gunner", action: { kind: "shoot", target: "raider-a" } }) },
  { label: "C.t2.end", make: () => ({ kind: "end", confirmUnused: true }) },
  { label: "C.t3.ai-autostep", ai: true },
  { label: "C.t3.ai-autostep-2", ai: true },
  { label: "C.t3.end", make: () => ({ kind: "end", confirmUnused: true }) },
];
let serial = 0;
const midStates: ReturnType<SequentialController["getState"]>["match"][] = [];
for (const step of steps) {
  const state = controller.getState().match;
  if (controller.getState().presentation) controller.finishPresentation();
  if (step.suggest) { emitLine(step.label, controller.suggest("beam")); continue; }
  if (step.ai) {
    const advanced = controller.autoStep("beam");
    emitLine(step.label, { advanced, match: canonicalJson(controller.getState().match) });
    continue;
  }
  const command = { ...step.make!(), id: `g04-${++serial}`, revision: state.revision };
  controller.execute(command as never);
  const view = controller.getState();
  emitLine(step.label, { ok: view.error === null, error: view.error, match: canonicalJson(view.match) });
  if (step.label === "C.t1.end") midStates.push(structuredClone(controller.getState().match));
}
emitLine("C.final", canonicalJson(controller.getState().match));
emitLine("C.records-count", controller.records().length);

// ---- Section D: verified restore of the committed evidence (SequentialTurn.replay) ----
const evidence = controller.replayEvidence();
emitLine("D.canRestore", evidence ? controller.canRestore(evidence) : false);
const restored = evidence ? controller.restore(evidence) : false;
emitLine("D.restored", restored ? canonicalJson(controller.getState().match) : "false");

// ---- Section E: plan evaluation (MechaPlanEvaluation core) at the mid state ----
for (const [index, mid] of midStates.entries()) {
  const drafts = {
    Assault: { moveTo: { x: 3, y: 6 }, action: { kind: "shoot", target: "boss" }, explicit: true },
    Gunner: { moveTo: { x: 6, y: 6 }, action: { kind: "shoot", target: "raider-a" }, explicit: true },
    Support: { moveTo: null, action: { kind: "repair", target: "Assault" }, explicit: true },
  } as never;
  for (const doctrine of ["tunnel", "peel"] as const) {
    const plan = draftPlan(mid, drafts);
    emitLine(`E.turn${index + 1}.${doctrine}`, canonicalJson(evaluatePlan(mid, plan, doctrine)));
  }
  emitLine(`E.turn${index + 1}.preview`, canonicalJson(previewPlan(mid, draftPlan(mid, drafts))));
}

// ---- Section F: whole-authority archive replay（逐命令校验重放）----
const archive = await createSequentialArchive(evidence!.initial, evidence!.records, evidence!.enemyPolicy);
emitLine("F.archive", archive);
const replayed = await replaySequentialArchive(evidence!.initial, archive);
emitLine("F.replayed", canonicalJson(replayed.snapshot().match));

const digest = createHash("sha256").update(lines.join("\n")).digest("hex");
const sections: Record<string, string[]> = {};
for (const line of lines) { const key = line.slice(0, line.indexOf(".")); (sections[key] ??= []).push(line); }
const sectionDigests = Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, createHash("sha256").update(v.join("\n")).digest("hex")]));

test("GR-04: the packaged kernel reproduces the pre-migration baseline digest", () => {
  assert.equal(lines.length, 29, "probe coverage changed; update the baseline evidence with the migration");
  assert.equal(digest, BASELINE_DIGEST);
});

test("GR-04: every probed section matches its baseline digest", () => {
  assert.deepEqual(sectionDigests, BASELINE_SECTION_DIGESTS);
});

test("GR-04: the archive replay round-trips the committed command history", () => {
  assert.ok(archive.startsWith(`{"schema":"mecha-sequential-replay:v1"`));
  assert.ok(replayed.recordCount() > 0);
});

// blankDraft is part of the packaged planning surface; keep a smoke assertion so
// the export list stays honest.
test("the packaged planning surface keeps its draft helpers", () => {
  const draft = blankDraft(siteMatch);
  assert.deepEqual(Object.keys(draft).sort(), ["Assault", "Gunner", "Support"]);
  assert.equal(draft.Assault!.action.kind, "skip");
});
