// ../../packages/city-game-sdk/src/api/v2.ts
var MAX_BATTLE_SITE_BYTES = 32 * 1024;
function defineGameV2(definition) {
  if (typeof definition !== "object" || definition === null) throw new TypeError("defineGameV2() expects an object.");
  if (!/^[a-z0-9][a-z0-9._-]{2,127}$/.test(definition.id)) throw new TypeError("Game id must be a lower-case stable identifier.");
  if (typeof definition.setup !== "function") throw new TypeError("Game definition must provide a synchronous setup(context).");
  return Object.freeze({ id: definition.id, setup: definition.setup });
}

// src/skillSwarmLink.ts
var NEURAL_LINK_BREAK_CONDITIONS = Object.freeze(["source_dead", "target_dead", "side_changed", "expired", "out_of_range"]);
var SWARM_HARD_CAP = 12;
var LINK_HARD_CAP = 12;
var MAX_CANDIDATES = 16;
var MAX_LIFETIME = 10;
var MAX_ACTIONS = 256;
var int = (n, min, max) => typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
var id = (s) => typeof s === "string" && s.length > 0 && s.length <= 128;
var cell = (c) => !!c && int(c.x, -1024, 1024) && int(c.y, -1024, 1024);
var eq = (a, b) => a.x === b.x && a.y === b.y;
var within = (s, p) => p.x >= 0 && p.y >= 0 && p.x < s.width && p.y < s.height;
var covers = (u, p) => p.x >= u.cell.x && p.x < u.cell.x + u.width && p.y >= u.cell.y && p.y < u.cell.y + u.height;
function distance(a, b) {
  return Math.max(0, a.cell.x - (b.cell.x + b.width - 1), b.cell.x - (a.cell.x + a.width - 1)) + Math.max(0, a.cell.y - (b.cell.y + b.height - 1), b.cell.y - (a.cell.y + a.height - 1));
}
function unitAt(p) {
  return { id: "_", side: "_", cell: p, width: 1, height: 1, hp: 1 };
}
function validState(s) {
  if (!s || s.version !== 1 || !int(s.width, 1, 128) || !int(s.height, 1, 128) || !int(s.round, 0, 1e6) || typeof s.finished !== "boolean" || !int(s.nextSpawnId, 0, 1e9) || !int(s.nextLinkId, 0, 1e9) || !Array.isArray(s.blocked) || !Array.isArray(s.units) || !Array.isArray(s.links) || !Array.isArray(s.resolvedActions) || s.units.length > 1024 || s.blocked.length > 16384 || s.links.length > LINK_HARD_CAP || s.resolvedActions.length > MAX_ACTIONS || !Array.from(s.blocked).every((p) => cell(p) && within(s, p)) || !Array.from(s.resolvedActions).every(id) || new Set(s.resolvedActions).size !== s.resolvedActions.length) return false;
  const ids2 = /* @__PURE__ */ new Set(), occupied = /* @__PURE__ */ new Set();
  let summons = 0;
  for (const u of s.units) {
    if (!u || !id(u.id) || ids2.has(u.id) || !id(u.side) || !cell(u.cell) || !int(u.width, 1, 2) || !int(u.height, 1, 2) || !int(u.hp, 0, 1e6) || !within(s, u.cell) || !within(s, { x: u.cell.x + u.width - 1, y: u.cell.y + u.height - 1 })) return false;
    ids2.add(u.id);
    if (Object.prototype.hasOwnProperty.call(u, "summon")) {
      if (!u.summon || typeof u.summon !== "object" || !id(u.summon.parentId) || !id(u.summon.speciesId) || !int(u.summon.expiresAtRound, 0, 1000010) || u.width !== 1 || u.height !== 1) return false;
      if (u.hp > 0) summons++;
    }
    if (u.hp > 0) for (let y = u.cell.y; y < u.cell.y + u.height; y++) for (let x = u.cell.x; x < u.cell.x + u.width; x++) {
      const key2 = `${x},${y}`;
      if (occupied.has(key2)) return false;
      occupied.add(key2);
    }
  }
  if (summons > SWARM_HARD_CAP) return false;
  const linkIds = /* @__PURE__ */ new Set(), targets = /* @__PURE__ */ new Set();
  for (const l of s.links) {
    if (!l || !id(l.id) || linkIds.has(l.id) || !id(l.sourceId) || !id(l.targetId) || l.sourceId === l.targetId || targets.has(l.targetId) || !int(l.range, 0, 256) || !int(l.attackBonus, 1, 10) || !int(l.expiresAtRound, 0, 1000010)) return false;
    linkIds.add(l.id);
    targets.add(l.targetId);
  }
  return true;
}
function validRequest(r) {
  if (!r || !id(r.actionId) || !id(r.actorId) || !int(r.lifetime, 1, MAX_LIFETIME)) return false;
  if (r.skillId === "split_swarm") return id(r.speciesId) && Array.isArray(r.candidates) && r.candidates.length > 0 && r.candidates.length <= MAX_CANDIDATES && Array.from(r.candidates).every(cell) && new Set(r.candidates.map((p) => `${p.x},${p.y}`)).size === r.candidates.length && int(r.maxSpawn, 1, MAX_CANDIDATES) && int(r.summonCap, 1, SWARM_HARD_CAP) && int(r.spawnRange, 0, 256) && int(r.hp, 1, 1e6);
  if (r.skillId === "neural_link") return id(r.targetId) && r.actorId !== r.targetId && int(r.range, 0, 256) && int(r.attackBonus, 1, 10);
  return false;
}
function copyState(s) {
  return {
    ...s,
    blocked: s.blocked.map((p) => ({ ...p })),
    units: s.units.map((u) => ({ ...u, cell: { ...u.cell }, ...u.summon ? { summon: { ...u.summon } } : {} })),
    links: s.links.map((l) => ({ ...l })),
    resolvedActions: s.resolvedActions.slice()
  };
}
function copyRequest(r) {
  return r.skillId === "split_swarm" ? { ...r, candidates: r.candidates.map((p) => ({ x: p.x, y: p.y })) } : { ...r };
}
function breakReason(s, l) {
  const source = s.units.find((u) => u.id === l.sourceId), target = s.units.find((u) => u.id === l.targetId);
  if (!source || source.hp === 0 || source.summon && s.round >= source.summon.expiresAtRound) return "source_dead";
  if (!target || target.hp === 0 || target.summon && s.round >= target.summon.expiresAtRound) return "target_dead";
  if (source.side !== target.side) return "side_changed";
  if (s.round >= l.expiresAtRound) return "expired";
  if (distance(source, target) > l.range) return "out_of_range";
  return null;
}
function calculate(s, intent) {
  if (!validState(s)) return { status: "void", reason: "invalid_state" };
  if (!intent || intent.version !== 1 || !validRequest(intent.request) || !int(intent.round, 0, 1e6)) return { status: "void", reason: "invalid_intent" };
  const r = intent.request;
  if (s.finished) return { status: "void", reason: "finished" };
  if (s.round !== intent.round) return { status: "void", reason: "stale_round" };
  if (s.resolvedActions.includes(r.actionId)) return { status: "void", reason: "already_resolved" };
  if (s.resolvedActions.length >= MAX_ACTIONS) return { status: "void", reason: "action_limit" };
  if (s.units.some((u) => u.summon && (u.hp === 0 || s.round >= u.summon.expiresAtRound)) || s.links.some((l) => breakReason(s, l))) return { status: "void", reason: "reconciliation_required" };
  const actor = s.units.find((u) => u.id === r.actorId);
  if (!actor || actor.hp === 0) return { status: "void", reason: "actor_dead" };
  if (r.skillId === "neural_link") {
    const target = s.units.find((u) => u.id === r.targetId);
    if (!target || target.hp === 0) return { status: "void", reason: "target_dead" };
    if (target.side !== actor.side) return { status: "void", reason: "not_allied" };
    if (distance(actor, target) > r.range) return { status: "void", reason: "out_of_range" };
    if (s.links.some((l) => l.targetId === r.targetId)) return { status: "void", reason: "target_already_linked" };
    if (s.links.length >= LINK_HARD_CAP) return { status: "void", reason: "link_cap" };
    if (s.nextLinkId >= 1e9) return { status: "void", reason: "id_exhausted" };
    if (s.links.some((l) => l.id === `neural-link:${s.nextLinkId}`)) return { status: "void", reason: "id_collision" };
    return {
      status: "reprojected",
      skillId: r.skillId,
      linkId: `neural-link:${s.nextLinkId}`,
      sourceId: r.actorId,
      targetId: r.targetId,
      range: r.range,
      attackBonus: r.attackBonus,
      expiresAtRound: s.round + r.lifetime,
      breakConditions: [...NEURAL_LINK_BREAK_CONDITIONS]
    };
  }
  let count = s.units.filter((u) => u.summon && u.hp > 0).length, spawned = 0;
  const used = new Set(s.units.map((u) => u.id));
  const slots = r.candidates.map((p) => {
    let reason = null, unit = null;
    if (!within(s, p)) reason = "out_of_bounds";
    else if (distance(actor, unitAt(p)) > r.spawnRange) reason = "out_of_range";
    else if (s.blocked.some((b) => eq(b, p))) reason = "blocked";
    else if (s.units.some((u) => u.hp > 0 && covers(u, p))) reason = "occupied";
    else if (spawned >= r.maxSpawn) reason = "spawn_limit";
    else if (count >= r.summonCap || count >= SWARM_HARD_CAP) reason = "summon_cap";
    else if (s.units.length + spawned >= 1024) reason = "unit_limit";
    else if (s.nextSpawnId + spawned >= 1e9) reason = "id_exhausted";
    else if (used.has(`swarm:${s.nextSpawnId + spawned}`)) reason = "id_collision";
    else {
      unit = {
        id: `swarm:${s.nextSpawnId + spawned}`,
        side: actor.side,
        cell: { x: p.x, y: p.y },
        width: 1,
        height: 1,
        hp: r.hp,
        summon: { parentId: actor.id, speciesId: r.speciesId, expiresAtRound: s.round + r.lifetime }
      };
      count++;
      spawned++;
    }
    return { cell: { x: p.x, y: p.y }, reason, unit };
  });
  return { status: "reprojected", skillId: r.skillId, slots };
}
function prepareSwarmLink(s, request) {
  if (!validRequest(request)) return { status: "void", reason: "invalid_request" };
  const intent = { version: 1, round: s?.round, request: copyRequest(request) };
  const projection = calculate(s, intent);
  return projection.status === "void" ? projection : { status: "planned", intent, projection };
}
function reprojectSwarmLink(s, intent) {
  return calculate(s, intent);
}
function sameJson(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a, right = b;
  const keys = Object.keys(left).sort(), other = Object.keys(right).sort();
  return keys.length === other.length && keys.every((k, i) => k === other[i] && sameJson(left[k], right[k]));
}
function resolveSwarmLink(s, intent, expected) {
  const projection = calculate(s, intent);
  if (projection.status === "void") return { status: "void", reason: projection.reason, state: s, events: [] };
  if (expected !== void 0 && !sameJson(projection, expected)) return { status: "void", reason: "stale_projection", state: s, events: [] };
  const r = intent.request;
  const next = copyState(s);
  next.resolvedActions.push(r.actionId);
  const events = [];
  if (r.skillId === "split_swarm" && projection.skillId === "split_swarm") {
    for (const slot of projection.slots) {
      if (slot.reason) {
        events.push({ type: "summon_skipped", cell: slot.cell, reason: slot.reason });
        continue;
      }
      const unit = slot.unit;
      next.nextSpawnId++;
      next.units.push(unit);
      events.push({ type: "summon_spawned", unit: { ...unit, cell: { ...unit.cell }, summon: { ...unit.summon } } });
    }
  } else if (r.skillId === "neural_link" && projection.skillId === "neural_link") {
    const link = {
      id: projection.linkId,
      sourceId: r.actorId,
      targetId: r.targetId,
      range: r.range,
      attackBonus: r.attackBonus,
      expiresAtRound: projection.expiresAtRound
    };
    next.nextLinkId++;
    next.links.push(link);
    events.push({ type: "link_created", link: { ...link } });
  }
  return { status: "resolved", state: next, events };
}
function linkedAttackBonus(s, targetId) {
  if (!validState(s) || s.finished) return 0;
  const l = s.links.find((item) => item.targetId === targetId);
  return l && !breakReason(s, l) ? l.attackBonus : 0;
}
function reconcileSwarmLink(s) {
  if (!validState(s)) return { status: "void", reason: "invalid_state", state: s, events: [] };
  if (s.finished) return { status: "void", reason: "finished", state: s, events: [] };
  const events = [];
  const removed = /* @__PURE__ */ new Set();
  for (const u of s.units) if (u.summon && (u.hp === 0 || s.round >= u.summon.expiresAtRound)) {
    removed.add(u.id);
    events.push({ type: "summon_removed", unitId: u.id, reason: u.hp === 0 ? "death" : "expired" });
  }
  const nextWorld = copyState(s);
  nextWorld.units = nextWorld.units.filter((u) => !removed.has(u.id));
  const links = [];
  for (const l of nextWorld.links) {
    const reason = breakReason(nextWorld, l);
    if (reason) events.push({ type: "link_broken", linkId: l.id, reason });
    else links.push(l);
  }
  nextWorld.links = links;
  return { status: "resolved", state: nextWorld, events };
}

// src/monsters/contracts.ts
var PLANNED_MONSTER_SPECIES_IDS = Object.freeze([
  "spore_leaper",
  "flux_lancer",
  "porous_shaper",
  "prism_warden",
  "swarm_mantle",
  "phase_stalker",
  "gravity_core",
  "neural_weaver",
  "many_core",
  "field_sovereign"
]);
var PLANNED_SIGNATURE_SKILLS = Object.freeze({
  spore_leaper: "spore_leap",
  flux_lancer: "ring_pierce",
  porous_shaper: "corrode_cell",
  prism_warden: "prism_guard",
  swarm_mantle: "split_swarm",
  phase_stalker: "phase_swap",
  gravity_core: "gravity_well",
  neural_weaver: "neural_link",
  many_core: "core_migration",
  field_sovereign: "space_fold"
});

// src/board.ts
var GDD_RULESET = "mecha-v1.4";
var BUILDING_COLLISION_RULESET = "mecha-v1.5";
var BOARD = 10;
var MAX_TURNS = 15;
var SWARM_CHILD_HP = 2;
var BOSS_HP = 40;
var BOSS_ATK = 6;
var BOSS_DEF = 3;
var BOSS_MOVE = 3;
var BUILDING_HP = 16;
var BUILDING_DEF = 0;
var RAIDER_HP = 8;
var RAIDER_ATK = 3;
var RAIDER_DEF = 1;
var RAIDER_MOVE = 4;
var ENEMY_STATS = {
  easy: { bossHp: 36, bossAtk: 5, raiderHp: RAIDER_HP, raiderAtk: 2, raiderCount: 1 },
  normal: { bossHp: BOSS_HP, bossAtk: BOSS_ATK, raiderHp: RAIDER_HP, raiderAtk: RAIDER_ATK, raiderCount: 2 },
  hard: { bossHp: 48, bossAtk: 7, raiderHp: RAIDER_HP, raiderAtk: 4, raiderCount: 4 }
};
function enemyStatsOf(state) {
  return ENEMY_STATS[state.difficulty ?? "normal"];
}
var FLAT_SPAWN_MAX_DELTA = 1;
var RELAXED_SPAWN_MAX_DELTA = 2;
var MOVE_QUANTUM = 2;
var MECH_IDS = ["Assault", "Gunner", "Support"];
var MONSTER_SPECIES_IDS = ["spore_leaper", "flux_lancer", "porous_shaper", "prism_warden", "phase_stalker", "gravity_core", "swarm_mantle", "neural_weaver"];
var MONSTER_SKILLS = Object.freeze(Object.fromEntries(
  MONSTER_SPECIES_IDS.map((speciesId) => [speciesId, PLANNED_SIGNATURE_SKILLS[speciesId]])
));
var STATS_MOVE = { Assault: 4, Gunner: 3, Support: 3 };
var TERRAIN_MOD = {
  Assault: { road: 2, land: 0, mountain: 0 },
  Gunner: { road: 2, land: 0, mountain: 2 },
  Support: { road: 2, land: 2, mountain: 0 },
  raider: { road: 2, land: 0, mountain: 0 },
  boss: { road: 0, land: 0, mountain: 0 }
};
function moveBudget(id3) {
  return STATS[id3].move * MOVE_QUANTUM;
}
var STATS = {
  Assault: { maxHp: 14, move: 4, atk: 5, def: 2, shoot: 0, melee: true },
  Gunner: { maxHp: 11, move: 3, atk: 4, def: 1, shoot: 4, melee: false },
  Support: { maxHp: 12, move: 3, atk: 2, def: 2, shoot: 3, melee: true }
};
var COVERS = {
  covers_sparse_mid: [{ x: 4, y: 4 }, { x: 5, y: 4 }, { x: 4, y: 5 }],
  covers_diag_corridor: [{ x: 2, y: 3 }, { x: 3, y: 4 }, { x: 4, y: 5 }, { x: 5, y: 6 }, { x: 6, y: 7 }],
  covers_twin_clusters: [{ x: 1, y: 4 }, { x: 2, y: 4 }, { x: 2, y: 5 }, { x: 7, y: 4 }, { x: 8, y: 4 }, { x: 7, y: 5 }]
};
var SIEGE_BUILDINGS = [
  { id: "west", cells: [{ x: 4, y: 4 }] },
  { id: "mid", cells: [{ x: 5, y: 4 }] },
  { id: "north", cells: [{ x: 4, y: 5 }] }
];
var SIEGE_RAIDERS = [
  { id: "raider-w", pos: { x: 1, y: 4 } },
  { id: "raider-e", pos: { x: 8, y: 4 } }
];
function assertMonsterContent(state) {
  const property = Object.getOwnPropertyDescriptor(state, "monsterContent");
  if (!property) {
    if ("monsterContent" in state) throw new Error("unsupported_monster_content");
    return;
  }
  if (!("value" in property)) throw new Error("unsupported_monster_content");
  const content = property.value;
  if (content === void 0) return;
  if (!property.enumerable) throw new Error("unsupported_monster_content");
  if (content === null || typeof content !== "object" || Array.isArray(content)) throw new Error("unsupported_monster_content");
  const proto = Object.getPrototypeOf(content);
  const keys = Reflect.ownKeys(content);
  const species = Object.getOwnPropertyDescriptor(content, "speciesId");
  const version = Object.getOwnPropertyDescriptor(content, "contentVersion");
  if (proto !== Object.prototype && proto !== null || keys.length !== 2 || !species?.enumerable || !("value" in species) || !(typeof species.value === "string" && Object.hasOwn(MONSTER_SKILLS, species.value)) || !version?.enumerable || !("value" in version) || version.value !== 1) {
    throw new Error("unsupported_monster_content");
  }
  if (state.mission !== void 0) throw new Error("monster_content_rescue_unsupported");
}
function assertMonsterState(state, intent = state.boss.intent) {
  assertMonsterContent(state);
  if (state.statusEncounter !== void 0 && (state.ruleset !== BUILDING_COLLISION_RULESET || state.statusEncounter?.schema !== "mecha-status-encounter:v1")) throw new Error("unsupported_status_encounter");
  const isSwarm = state.monsterContent?.speciesId === "swarm_mantle";
  const isNeural = state.monsterContent?.speciesId === "neural_weaver";
  if (isNeural ? !validNeuralState(state, intent) : "neural" in state) throw new Error("unsupported_neural_state");
  if (!isSwarm) {
    if (state.swarm !== void 0 || state.raiders.some((raider) => "summon" in raider)) throw new Error("unsupported_swarm_state");
  } else {
    const ledger = state.swarm;
    if (!ledger || ledger.version !== 1 || !Number.isSafeInteger(ledger.nextSpawnId) || ledger.nextSpawnId < 0 || ledger.nextSpawnId > MAX_TURNS * 2 || !Array.isArray(ledger.resolvedActions) || ledger.resolvedActions.length > MAX_TURNS || ledger.resolvedActions.some((id3) => typeof id3 !== "string" || !/^split:(?:[1-9]|1[0-5])$/.test(id3)) || new Set(ledger.resolvedActions).size !== ledger.resolvedActions.length || ledger.resolvedActions.some((id3, i) => Number(id3.slice(6)) > state.turn || i > 0 && Number(ledger.resolvedActions[i - 1].slice(6)) >= Number(id3.slice(6))) || ledger.nextSpawnId > ledger.resolvedActions.length * 2 || new Set(state.raiders.map((r) => r.id)).size !== state.raiders.length) throw new Error("unsupported_swarm_state");
    let summons = 0;
    for (const r of state.raiders) {
      if (!("summon" in r)) {
        if (r.id.startsWith("swarm:") || r.id === "boss" || MECH_IDS.some((id3) => r.id === `mech:${id3}`)) throw new Error("unsupported_swarm_state");
        continue;
      }
      const marker = Object.getOwnPropertyDescriptor(r, "summon");
      if (!marker || !("value" in marker) || !marker.value || typeof marker.value !== "object") throw new Error("unsupported_swarm_state");
      const m = marker.value, match = /^swarm:(0|[1-9][0-9]*)$/.exec(r.id);
      if (!match || Number(match[1]) >= ledger.nextSpawnId || m.parentId !== "boss" || m.speciesId !== "swarm_child" || !Number.isSafeInteger(m.expiresAtRound) || m.expiresAtRound < 3 || m.expiresAtRound > MAX_TURNS + 2 || m.expiresAtRound > state.turn + 2 || !Number.isSafeInteger(r.hp) || r.hp < 0 || r.hp > SWARM_CHILD_HP || ++summons > 4 || (state.phase === "player_plan" || state.phase === "enemy_prepare") && (r.hp === 0 || m.expiresAtRound <= state.turn)) throw new Error("unsupported_swarm_state");
    }
  }
  if (state.monsterContent?.speciesId === "porous_shaper" !== (state.corrode !== void 0)) throw new Error("unsupported_monster_content");
  if (state.boss.shield !== void 0 && (state.monsterContent?.speciesId !== "prism_warden" || !state.boss.shield || typeof state.boss.shield !== "object" || state.boss.shield.kind !== "prism_guard" || state.boss.shield.hits !== 1)) throw new Error("unsupported_monster_content");
  if (isSwarm && intent?.skillId === "split_swarm" && intent.status !== "void" && !validSwarmBinding(state, intent)) {
    throw new Error("unsupported_swarm_state");
  }
  const frostAllowed = state.ruleset === BUILDING_COLLISION_RULESET && state.statusEncounter?.schema === "mecha-status-encounter:v1" && state.monsterContent?.speciesId === "prism_warden" && intent?.skillId === "prism_frost";
  if (intent && intent.skillId !== "skip" && (state.monsterContent ? MONSTER_SKILLS[state.monsterContent.speciesId] !== intent.skillId && !frostAllowed : intent.skillId !== "smash" && intent.skillId !== "sweep")) {
    throw new Error("unsupported_monster_content");
  }
}
var eventSink = null;
var effectOrders = /* @__PURE__ */ new WeakMap();
var presentationOrders = /* @__PURE__ */ new WeakMap();
function nextPresentationOrder() {
  if (!eventSink) return void 0;
  const order = presentationOrders.get(eventSink) ?? 0;
  presentationOrders.set(eventSink, order + 1);
  return order;
}
function orderedHealthEffect(effect) {
  const order = eventSink ? effectOrders.get(eventSink) ?? 0 : 0;
  if (eventSink) effectOrders.set(eventSink, order + 1);
  const sequence = nextPresentationOrder();
  return { ...effect, order, ...sequence === void 0 ? {} : { sequence } };
}
function healthSnapshot(state) {
  return [
    { kind: "boss", id: "boss", before: state.boss.hp, after: state.boss.hp },
    ...state.mechs.map((m) => ({ kind: "mech", id: m.id, before: m.hp, after: m.hp })),
    ...state.raiders.map((r) => ({ kind: "raider", id: r.id, before: r.hp, after: r.hp })),
    ...state.buildings.map((b) => ({ kind: "building", id: b.id, before: b.hp, after: b.hp }))
  ];
}
function healthCapture(state) {
  return eventSink ? healthSnapshot(state) : [];
}
function healthEffectFields(before, state) {
  if (!before.length) return {};
  const after = new Map(healthSnapshot(state).map((v) => [`${v.kind}:${v.id}`, v.after]));
  const effects = before.flatMap((v) => {
    const hp = after.get(`${v.kind}:${v.id}`);
    return hp !== void 0 && hp !== v.before ? [orderedHealthEffect({ ...v, after: hp })] : [];
  });
  return effects.length ? { effects } : {};
}
function presentationSnapshot(state) {
  return {
    ...state.statusEncounter ? { statusEncounter: structuredClone(state.statusEncounter) } : {},
    boss: {
      anchor: { ...state.boss.anchor },
      hp: state.boss.hp,
      ...state.boss.shield ? { shield: { ...state.boss.shield } } : {}
    },
    mechs: state.mechs.map((m) => ({ id: m.id, pos: { ...m.pos }, hp: m.hp })),
    raiders: state.raiders.map((r) => ({ id: r.id, pos: { ...r.pos }, hp: r.hp })),
    buildings: state.buildings.map((b) => ({ id: b.id, hp: b.hp })),
    outcome: state.outcome,
    ...state.corrode ? { corrode: structuredClone(state.corrode) } : {},
    ...state.neural ? { neural: structuredClone(state.neural) } : {}
  };
}
function movementSnapshot(before, log) {
  const moved = structuredClone(before);
  const seen = /* @__PURE__ */ new Set();
  let actionStarted = false;
  for (const event of log) {
    if (event.type !== "move") {
      actionStarted = true;
      continue;
    }
    if (actionStarted || seen.has(event.mechId)) return null;
    const unit = moved.mechs.find((m) => m.id === event.mechId);
    if (!unit || unit.pos.x !== event.from.x || unit.pos.y !== event.from.y) return null;
    unit.pos = { ...event.to };
    seen.add(event.mechId);
  }
  return moved;
}
function emit(e) {
  if (!eventSink) return;
  if (e.type === "raider_spawn" || e.type === "raider_remove") e.sequence = nextPresentationOrder();
  if (e.type === "shove" || e.type === "boss_move" || e.type === "monster_status" || e.type === "monster_displacement" || e.type === "corrode_field") e.sequence = nextPresentationOrder();
  eventSink.push(e);
}
function swapEventSink(next) {
  const prev = eventSink;
  eventSink = next;
  return prev;
}
var key = (c) => `${c.x},${c.y}`;
var eq2 = (a, b) => a.x === b.x && a.y === b.y;
var inb = (c) => c.x >= 0 && c.y >= 0 && c.x < BOARD && c.y < BOARD;
var cheb = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
var manh = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
function footprintCenter(anchor) {
  return { x: anchor.x + 1, y: anchor.y + 1 };
}
function attackerCenter(cell4) {
  return { x: cell4.x + 0.5, y: cell4.y + 0.5 };
}
function sign(v) {
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}
function primaryAxis(dx, dy) {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax > ay) return { x: sign(dx), y: 0 };
  if (ay > ax) return { x: 0, y: sign(dy) };
  return { x: sign(dx), y: 0 };
}
function knockbackFromAttacker(attacker, anchor) {
  const f = footprintCenter(anchor);
  const a = attackerCenter(attacker);
  return primaryAxis(f.x - a.x, f.y - a.y);
}
function footprint(anchor) {
  return [anchor, { x: anchor.x + 1, y: anchor.y }, { x: anchor.x, y: anchor.y + 1 }, { x: anchor.x + 1, y: anchor.y + 1 }];
}
function onFootprint(anchor, c) {
  return c.x >= anchor.x && c.x <= anchor.x + 1 && c.y >= anchor.y && c.y <= anchor.y + 1;
}
function adjacentToFootprint(anchor, c) {
  if (onFootprint(anchor, c)) return false;
  return footprint(anchor).some((f) => cheb(f, c) === 1);
}
function adjacentCells(anchor) {
  const out = [];
  for (let y = anchor.y - 1; y <= anchor.y + 2; y += 1) {
    for (let x = anchor.x - 1; x <= anchor.x + 2; x += 1) {
      const c = { x, y };
      if (inb(c) && adjacentToFootprint(anchor, c)) out.push(c);
    }
  }
  return out;
}
function terrainAt(state, cell4) {
  return state.terrain[cell4.y]?.[cell4.x] ?? "land";
}
function heightAt(state, cell4) {
  return state.heights[cell4.y]?.[cell4.x] ?? 0;
}
function water(state, cell4) {
  return terrainAt(state, cell4) === "water";
}
function noSpawn(state, cell4) {
  const terrain = terrainAt(state, cell4);
  return terrain === "water" || terrain === "mountain";
}
function shoveWall(state, cell4) {
  const terrain = terrainAt(state, cell4);
  return terrain === "water" || terrain === "mountain";
}
function assaultTerrainBlocked(state, from, to) {
  const safety = state.assaultTerrainSafety;
  if (!safety) return false;
  return safety.unsafeCells.some((cell4) => eq2(cell4, to)) || safety.unsafeEdges.some((edge) => eq2(edge.from, from) && eq2(edge.to, to) || eq2(edge.from, to) && eq2(edge.to, from));
}
function stepCost(state, from, to, mover) {
  if (!inb(to) || water(state, to)) return null;
  const face = terrainAt(state, to);
  const rise = heightAt(state, to) - heightAt(state, from);
  const uphill = rise > FLAT_SPAWN_MAX_DELTA;
  let cost = face === "mountain" || uphill ? MOVE_QUANTUM * 2 : MOVE_QUANTUM;
  const mod = TERRAIN_MOD[mover];
  if (face === "road") cost -= mod.road;
  else if (face === "mountain") cost -= mod.mountain;
  else if (uphill) cost -= mod.land;
  return Math.max(1, cost);
}
function living(state) {
  return state.mechs.filter((m) => m.hp > 0);
}
function livingBuildings(state) {
  return state.buildings.filter((b) => b.hp > 0);
}
function touchesRoad(state, cell4) {
  for (const dir of [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }]) {
    const next = { x: cell4.x + dir.x, y: cell4.y + dir.y };
    if (!inb(next)) continue;
    if (state.terrain[next.y]?.[next.x] === "road") return true;
  }
  return false;
}
function stakeBuildings(state) {
  if (state.stake !== "frontage") return state.buildings;
  const front = state.buildings.filter((building) => building.cells.some((cell4) => touchesRoad(state, cell4)));
  return front.length > 0 ? front : state.buildings;
}
function livingStakeBuildings(state) {
  return stakeBuildings(state).filter((building) => building.hp > 0);
}
function livingRaiders(state) {
  return state.raiders.filter((r) => r.hp > 0);
}
function enemiesRemain(state) {
  return state.boss.hp > 0 || livingRaiders(state).length > 0;
}
function spawnNextWave(state) {
  const waves = state.waves;
  if (!waves || waves.remaining <= 0) return false;
  const cells = waves.spawns.filter((cell4) => occupant(state, cell4) === "empty").slice(0, waves.raidersPerWave);
  if (cells.length === 0) return false;
  const hp = enemyStatsOf(state).raiderHp;
  for (const [index, pos] of cells.entries()) {
    state.raiders.push({ id: `wave-${waves.spawned}-${index}`, pos: { ...pos }, hp, intent: null });
  }
  waves.remaining -= 1;
  waves.spawned += 1;
  return true;
}
function mech(state, id3) {
  return state.mechs.find((m) => m.id === id3 && m.hp > 0);
}
function isObstacle(state, c) {
  return (state.obstacles ?? []).some((k) => eq2(k, c));
}
function isCover(state, c) {
  return state.covers.some((k) => eq2(k, c));
}
function raiderAt(state, c) {
  return state.raiders.find((r) => r.hp > 0 && eq2(r.pos, c));
}
function livingBuildingAt(state, c) {
  return state.buildings.find((b) => b.hp > 0 && b.cells.some((k) => eq2(k, c)));
}
function isRubble(state, c) {
  return state.buildings.some((b) => b.hp <= 0 && b.cells.some((k) => eq2(k, c)));
}
function occupant(state, c) {
  if (!inb(c)) return "empty";
  if (state.boss.hp > 0 && onFootprint(state.boss.anchor, c)) return "boss";
  const who = living(state).find((m) => eq2(m.pos, c));
  if (who) return who.id;
  if (raiderAt(state, c)) return "raider";
  if (livingBuildingAt(state, c)) return "building";
  if (isRubble(state, c)) return "rubble";
  if (isObstacle(state, c)) return "obstacle";
  if (isCover(state, c)) return "cover";
  return "empty";
}
function blocksTerrain(state, c) {
  const occ = occupant(state, c);
  return occ === "cover" || occ === "building" || occ === "rubble" || occ === "obstacle";
}
var STEP_DIRS = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }];
function sporeAnchorClear(state, anchor) {
  return footprint(anchor).every((c) => inb(c) && !water(state, c) && !state.covers.some((v) => eq2(v, c)) && !state.obstacles.some((v) => eq2(v, c)) && !state.buildings.some((b) => b.cells.some((v) => eq2(v, c))) && !state.mechs.some((m) => m.hp > 0 && eq2(m.pos, c)) && !state.raiders.some((r) => r.hp > 0 && eq2(r.pos, c)));
}
function sporeLeapReachable(state, target) {
  const start = state.boss.anchor;
  const distance2 = manh(start, target);
  if (!Number.isInteger(target.x) || !Number.isInteger(target.y) || distance2 < 1 || distance2 > 2) return false;
  for (const dir of STEP_DIRS) {
    const first = { x: start.x + dir.x, y: start.y + dir.y };
    if (!sporeAnchorClear(state, first)) continue;
    if (eq2(first, target)) return true;
    for (const nextDir of STEP_DIRS) {
      const second = { x: first.x + nextDir.x, y: first.y + nextDir.y };
      if (eq2(second, target) && sporeAnchorClear(state, second)) return true;
    }
  }
  return false;
}
function ringPierceCells(state, anchor, direction, lane) {
  if (!(Math.abs(direction.x) === 1 && direction.y === 0 || Math.abs(direction.y) === 1 && direction.x === 0) || lane !== 0 && lane !== 1) return [];
  const start = direction.x !== 0 ? { x: anchor.x + (direction.x > 0 ? 2 : -1), y: anchor.y + lane } : { x: anchor.x + lane, y: anchor.y + (direction.y > 0 ? 2 : -1) };
  const cells = [];
  for (let c = start; inb(c); c = { x: c.x + direction.x, y: c.y + direction.y }) {
    if (terrainAt(state, c) === "mountain" || state.obstacles.some((v) => eq2(v, c)) || state.covers.some((v) => eq2(v, c))) break;
    cells.push(c);
  }
  return cells;
}
function sporeLeapCells(anchor) {
  const cells = [];
  for (const cell4 of footprint(anchor)) for (const dir of STEP_DIRS) {
    const next = { x: cell4.x + dir.x, y: cell4.y + dir.y };
    if (inb(next) && !onFootprint(anchor, next) && !cells.some((v) => eq2(v, next))) cells.push(next);
  }
  return cells.sort((a, b) => a.x - b.x || a.y - b.y);
}
var CellHeap = class _CellHeap {
  a = [];
  get size() {
    return this.a.length;
  }
  static before(p, q) {
    return p.cost < q.cost || p.cost === q.cost && (p.x < q.x || p.x === q.x && p.y < q.y);
  }
  push(n) {
    const a = this.a;
    let i = a.length;
    a.push(n);
    while (i > 0) {
      const parent = i - 1 >> 1;
      if (!_CellHeap.before(n, a[parent])) break;
      a[i] = a[parent];
      i = parent;
    }
    a[i] = n;
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0) {
      let i = 0;
      for (; ; ) {
        let child = 2 * i + 1;
        if (child >= a.length) break;
        if (child + 1 < a.length && _CellHeap.before(a[child + 1], a[child])) child += 1;
        if (!_CellHeap.before(a[child], last)) break;
        a[i] = a[child];
        i = child;
      }
      a[i] = last;
    }
    return top;
  }
};
function dijkstra(start, step, visit, maxCost = Number.POSITIVE_INFINITY, previous, onRelax) {
  const dist = /* @__PURE__ */ new Map([[key(start), 0]]);
  const heap = new CellHeap();
  heap.push({ x: start.x, y: start.y, cost: 0 });
  const settled = /* @__PURE__ */ new Set();
  while (heap.size > 0) {
    const cur = heap.pop();
    const id3 = key(cur);
    if (settled.has(id3)) continue;
    settled.add(id3);
    if (visit(cur, cur.cost) === true) return;
    if (cur.cost >= maxCost) continue;
    for (const dir of STEP_DIRS) {
      const nxtCell = { x: cur.x + dir.x, y: cur.y + dir.y };
      if (settled.has(key(nxtCell))) continue;
      const s = step(cur, nxtCell);
      if (s === null) continue;
      const cost = cur.cost + s;
      if (cost > maxCost) continue;
      const prev = dist.get(key(nxtCell));
      if (prev !== void 0 && prev <= cost) continue;
      dist.set(key(nxtCell), cost);
      previous?.set(key(nxtCell), { x: cur.x, y: cur.y });
      onRelax?.(cur, nxtCell, cost);
      heap.push({ x: nxtCell.x, y: nxtCell.y, cost });
    }
  }
}
function pathRoute(state, from, to, mover, opts) {
  if (eq2(from, to)) return { cost: 0, cells: [{ ...from }] };
  if (!inb(to) || water(state, to)) return null;
  const passes = (occ) => occ === "empty" || occ === mover || opts?.alliesPass === true && MECH_IDS.includes(occ);
  if (!passes(occupant(state, to))) return null;
  const parents = /* @__PURE__ */ new Map();
  let found = null;
  dijkstra(from, (cur, nxt) => {
    if (!inb(nxt) || !passes(occupant(state, nxt))) return null;
    return stepCost(state, cur, nxt, mover);
  }, (cell4, cost) => {
    if (!eq2(cell4, to)) return false;
    found = cost;
    return true;
  }, Number.POSITIVE_INFINITY, void 0, (cur, nxt) => {
    parents.set(key(nxt), { x: cur.x, y: cur.y });
  });
  if (found === null) return null;
  const cells = [{ ...to }];
  while (!eq2(cells[0], from)) {
    const parent = parents.get(key(cells[0]));
    if (!parent || cells.length > BOARD * BOARD) return null;
    cells.unshift(parent);
  }
  return { cost: found, cells };
}
function route(state, from, to, mover, opts) {
  if (eq2(from, to)) return { cost: 0, cells: [{ ...from }] };
  if (!inb(to) || water(state, to)) return null;
  const passes = (occ) => occ === "empty" || occ === mover || opts?.alliesPass === true && MECH_IDS.includes(occ);
  const destOcc = occupant(state, to);
  if (!passes(destOcc)) return null;
  let found = null;
  const previous = /* @__PURE__ */ new Map();
  dijkstra(
    from,
    (cur, nxt) => {
      if (!inb(nxt)) return null;
      if (!passes(occupant(state, nxt))) return null;
      return stepCost(state, cur, nxt, mover);
    },
    (cell4, cost) => {
      if (!eq2(cell4, to)) return false;
      found = cost;
      return true;
    },
    Number.POSITIVE_INFINITY,
    previous
  );
  if (found === null) return null;
  const cells = [{ ...to }];
  while (!eq2(cells[cells.length - 1], from)) cells.push(previous.get(key(cells[cells.length - 1])));
  return { cost: found, cells: cells.reverse() };
}
function pathDistance(state, from, to, mover, opts) {
  return route(state, from, to, mover, opts)?.cost ?? null;
}
function movementPath(state, from, to, mover, opts) {
  return route(state, from, to, mover, opts)?.cells ?? null;
}
function rescueReachable(state, target) {
  return living(state).some((m) => {
    const distance2 = pathDistance(state, m.pos, target, m.id, { alliesPass: true });
    return distance2 !== null && distance2 <= moveBudget(m.id) * 3;
  });
}
function selectRescueTarget(state, deploymentZone = []) {
  const candidates3 = [];
  for (let y = 0; y < BOARD; y++) for (let x = 0; x < BOARD; x++) {
    const cell4 = { x, y };
    if (occupant(state, cell4) !== "empty" || living(state).some((m) => eq2(m.pos, cell4))) continue;
    if (rescueReachable(state, cell4)) candidates3.push(cell4);
  }
  candidates3.sort((a, b) => Number(deploymentZone.some((c) => eq2(c, a))) - Number(deploymentZone.some((c) => eq2(c, b))) || a.y - b.y || a.x - b.x);
  if (!candidates3.length) throw new Error("rescue_unavailable");
  return candidates3[0];
}
var { createCorrodeState, prepareCorrode, reprojectCorrode, resolveCorrode, endCorrodeTurn } = /* @__PURE__ */ (() => {
  const MAX_BOARD = 64;
  const MAX_FIELDS = 64;
  const MAX_UNITS = 256;
  const MAX_ROUND = 1e6;
  const MAX_DURATION = 5;
  const VOID_REASONS = [
    "finished",
    "caster_dead",
    "stale",
    "outside_board",
    "blocked",
    "already_corroded",
    "capacity"
  ];
  function invalid() {
    throw new Error("invalid_corrode_input");
  }
  function record(value, keys) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return invalid();
    const own = Reflect.ownKeys(value);
    if (own.length !== keys.length || own.some((key2) => typeof key2 !== "string" || !keys.includes(key2))) return invalid();
    const result = /* @__PURE__ */ Object.create(null);
    for (const key2 of keys) {
      const desc = Object.getOwnPropertyDescriptor(value, key2);
      if (!desc || !desc.enumerable || !("value" in desc)) return invalid();
      result[key2] = desc.value;
    }
    return result;
  }
  function list(value, max) {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > max) return invalid();
    if (Reflect.ownKeys(value).length !== value.length + 1) return invalid();
    const result = [];
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, String(i));
      if (!desc || !desc.enumerable || !("value" in desc)) return invalid();
      result.push(desc.value);
    }
    return result;
  }
  function integer(value, min, max) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || Object.is(value, -0) || value < min || value > max) return invalid();
    return value;
  }
  function bool(value) {
    return typeof value === "boolean" ? value : invalid();
  }
  function id3(value) {
    return typeof value === "string" && /^[A-Za-z0-9._:-]{1,64}$/.test(value) ? value : invalid();
  }
  function cell4(value) {
    const v = record(value, ["x", "y"]);
    return { x: integer(v.x, -MAX_BOARD, MAX_BOARD), y: integer(v.y, -MAX_BOARD, MAX_BOARD) };
  }
  function same2(a, b) {
    return a.x === b.x && a.y === b.y;
  }
  function inside(c, s) {
    return c.x >= 0 && c.y >= 0 && c.x < s.width && c.y < s.height;
  }
  function cellKey(c) {
    return `${c.x},${c.y}`;
  }
  function fieldId(round, c) {
    return `corrode:${round}:${c.x}:${c.y}`;
  }
  function compareFields(a, b) {
    return a.cell.y - b.cell.y || a.cell.x - b.cell.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  function parseState(value) {
    const v = record(value, ["version", "width", "height", "nextRound", "fields"]);
    if (v.version !== 1) return invalid();
    const state = {
      version: 1,
      width: integer(v.width, 1, MAX_BOARD),
      height: integer(v.height, 1, MAX_BOARD),
      nextRound: integer(v.nextRound, 1, MAX_ROUND + 1),
      fields: []
    };
    const cells = /* @__PURE__ */ new Set();
    for (const item of list(v.fields, MAX_FIELDS)) {
      const f = record(item, ["id", "sourceId", "cell", "createdRound", "expiresAfterRound"]);
      const c = cell4(f.cell);
      const createdRound = integer(f.createdRound, 1, state.nextRound);
      const expiresAfterRound = integer(f.expiresAfterRound, state.nextRound, MAX_ROUND);
      if (!inside(c, state) || expiresAfterRound < createdRound || expiresAfterRound - createdRound >= MAX_DURATION || cells.has(cellKey(c))) return invalid();
      const expectedId = fieldId(createdRound, c);
      if (f.id !== expectedId) return invalid();
      cells.add(cellKey(c));
      state.fields.push({ id: expectedId, sourceId: id3(f.sourceId), cell: c, createdRound, expiresAfterRound });
    }
    state.fields.sort(compareFields);
    return state;
  }
  function parseWorld(value, state) {
    const v = record(value, ["round", "blocked", "casterAlive", "finished"]);
    const round = integer(v.round, 1, MAX_ROUND + 1);
    const finished = bool(v.finished);
    if (round !== state.nextRound || round > MAX_ROUND && !finished) return invalid();
    const blocked2 = list(v.blocked, state.width * state.height).map(cell4);
    const seen = /* @__PURE__ */ new Set();
    for (const c of blocked2) {
      if (!inside(c, state) || seen.has(cellKey(c))) return invalid();
      seen.add(cellKey(c));
    }
    return { round, blocked: blocked2, casterAlive: bool(v.casterAlive), finished };
  }
  function parseRequest(value, round) {
    const v = record(value, ["sourceId", "target", "durationTurns"]);
    const durationTurns = integer(v.durationTurns, 1, MAX_DURATION);
    if (round + durationTurns - 1 > MAX_ROUND) return invalid();
    return { sourceId: id3(v.sourceId), target: cell4(v.target), durationTurns };
  }
  function parseIntent(value) {
    const v = record(value, ["skillId", "version", "sourceId", "target", "durationTurns", "preparedRound", "status", "projected", "reason"]);
    if (v.skillId !== "corrode_cell" || v.version !== 1) return invalid();
    const preparedRound = integer(v.preparedRound, 1, MAX_ROUND);
    const request = parseRequest({ sourceId: v.sourceId, target: v.target, durationTurns: v.durationTurns }, preparedRound);
    if (v.status !== "planned" && v.status !== "reprojected" && v.status !== "void") return invalid();
    const projected = v.projected === null ? null : cell4(v.projected);
    if (v.status === "void") {
      if (projected !== null || typeof v.reason !== "string" || !VOID_REASONS.includes(v.reason)) return invalid();
    } else if (v.reason !== null || projected === null || !same2(projected, request.target)) return invalid();
    return {
      skillId: "corrode_cell",
      version: 1,
      ...request,
      preparedRound,
      status: v.status,
      projected,
      reason: v.reason
    };
  }
  function parseUnits(value, state) {
    const seen = /* @__PURE__ */ new Set();
    const units2 = list(value, MAX_UNITS).map((item) => {
      const v = record(item, ["id", "cell", "hp"]);
      const unit = { id: id3(v.id), cell: cell4(v.cell), hp: integer(v.hp, 0, 1e6) };
      if (!inside(unit.cell, state) || seen.has(unit.id)) return invalid();
      seen.add(unit.id);
      return unit;
    });
    return units2.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  function reasonFor(state, world, intent) {
    if (world.finished) return "finished";
    if (!world.casterAlive) return "caster_dead";
    if (intent.preparedRound !== world.round) return "stale";
    if (intent.status === "void") return intent.reason;
    if (!inside(intent.target, state)) return "outside_board";
    if (world.blocked.some((c) => same2(c, intent.target))) return "blocked";
    if (state.fields.some((f) => same2(f.cell, intent.target))) return "already_corroded";
    if (state.fields.length >= MAX_FIELDS) return "capacity";
    return null;
  }
  function project4(state, world, intent, status) {
    const reason = reasonFor(state, world, intent);
    return {
      ...intent,
      target: { ...intent.target },
      status: reason ? "void" : status,
      projected: reason ? null : { ...intent.target },
      reason
    };
  }
  function createCorrodeState2(width, height, round) {
    integer(round, 1, MAX_ROUND);
    return parseState({ version: 1, width, height, nextRound: round, fields: [] });
  }
  function prepareCorrode3(state, world, request) {
    const s = parseState(state), w = parseWorld(world, s), r = parseRequest(request, w.round);
    const intent = {
      skillId: "corrode_cell",
      version: 1,
      ...r,
      preparedRound: w.round,
      status: "planned",
      projected: { ...r.target },
      reason: null
    };
    return project4(s, w, intent, "planned");
  }
  function reprojectCorrode3(state, world, intent) {
    const s = parseState(state), w = parseWorld(world, s), i = parseIntent(intent);
    return project4(s, w, i, "reprojected");
  }
  function resolveCorrode3(state, world, intent) {
    const s = parseState(state), w = parseWorld(world, s), i = project4(s, w, parseIntent(intent), "reprojected");
    if (i.reason !== null) return { state: s, intent: i, events: [{ type: "corrode_void", sourceId: i.sourceId, target: { ...i.target }, reason: i.reason }] };
    const field = {
      id: fieldId(w.round, i.target),
      sourceId: i.sourceId,
      cell: { ...i.target },
      createdRound: w.round,
      expiresAfterRound: w.round + i.durationTurns - 1
    };
    s.fields.push(field);
    s.fields.sort(compareFields);
    return { state: s, intent: i, events: [{ type: "corrode_created", field: { ...field, cell: { ...field.cell } } }] };
  }
  function endCorrodeTurn2(state, world, units2) {
    const s = parseState(state), w = parseWorld(world, s), actors = parseUnits(units2, s);
    const events = [];
    if (w.finished) {
      for (const field of s.fields) events.push({ type: "corrode_expired", fieldId: field.id, reason: "finished" });
      s.fields = [];
      return { state: s, events };
    }
    const retained = [];
    for (const field of s.fields) {
      for (const unit of actors) if (unit.hp > 0 && same2(unit.cell, field.cell)) {
        events.push({ type: "corrode_trigger", fieldId: field.id, unitId: unit.id, damage: 1 });
      }
      if (field.expiresAfterRound === w.round) events.push({ type: "corrode_expired", fieldId: field.id, reason: "duration" });
      else retained.push(field);
    }
    s.fields = retained;
    s.nextRound += 1;
    return { state: s, events };
  }
  return { createCorrodeState: createCorrodeState2, prepareCorrode: prepareCorrode3, reprojectCorrode: reprojectCorrode3, resolveCorrode: resolveCorrode3, endCorrodeTurn: endCorrodeTurn2 };
})();
var { prepareDisplacement, reprojectDisplacement, resolveDisplacement } = /* @__PURE__ */ (() => {
  const cell4 = (p) => ({ x: p.x, y: p.y });
  const integer = (value) => Number.isSafeInteger(value);
  const validCell = (value) => {
    if (!value || typeof value !== "object") return false;
    const p = value;
    return integer(p.x) && integer(p.y);
  };
  const validId = (value) => typeof value === "string" && value.length > 0 && value.length <= 128;
  const key2 = (p) => `${p.x},${p.y}`;
  const same2 = (a, b) => a.x === b.x && a.y === b.y;
  function footprint2(p, size) {
    const cells = [];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) cells.push({ x: p.x + x, y: p.y + y });
    return cells;
  }
  function inside(state, p) {
    return p.x >= 0 && p.y >= 0 && p.x < state.width && p.y < state.height;
  }
  function validateState(state) {
    if (!state || !integer(state.width) || !integer(state.height) || state.width < 1 || state.height < 1 || state.width > 128 || state.height > 128 || typeof state.terminal !== "boolean" || !Array.isArray(state.water) || !Array.isArray(state.obstacles) || !Array.isArray(state.entities) || state.water.length > 16384 || state.obstacles.length > 16384 || state.entities.length > 128) return "invalid_state";
    if (state.terminal) return "terminal";
    if ([...state.water, ...state.obstacles].some((p) => !validCell(p) || !inside(state, p))) return "invalid_state";
    if (state.collisionTerrain !== void 0) {
      if (!Array.isArray(state.collisionTerrain) || state.collisionTerrain.length > 16384) return "invalid_state";
      const obstacleKeys = new Set(state.obstacles.map(key2)), collisionKeys = /* @__PURE__ */ new Set();
      for (const item of state.collisionTerrain) {
        if (!item || item.kind !== "building" && item.kind !== "obstacle" || !validId(item.id) || !validCell(item.cell) || !inside(state, item.cell) || !obstacleKeys.has(key2(item.cell)) || collisionKeys.has(key2(item.cell))) return "invalid_state";
        collisionKeys.add(key2(item.cell));
      }
    }
    const ids2 = /* @__PURE__ */ new Set(), occupied = /* @__PURE__ */ new Set();
    for (const entity of state.entities) {
      if (!entity || !validId(entity.id) || ids2.has(entity.id) || !validCell(entity.position) || entity.size !== 1 && entity.size !== 2 || typeof entity.alive !== "boolean") return "invalid_state";
      ids2.add(entity.id);
      for (const p of footprint2(entity.position, entity.size)) {
        if (!inside(state, p)) return "invalid_state";
        if (entity.alive && occupied.has(key2(p))) return "invalid_state";
        if (entity.alive) occupied.add(key2(p));
      }
    }
    return null;
  }
  function validateRequest(request) {
    return !!request && (request.skillId === "phase_swap" || request.skillId === "gravity_well") && validId(request.actorId) && Array.isArray(request.targetIds) && request.targetIds.length >= 1 && request.targetIds.length <= 128 && request.targetIds.every(validId) && new Set(request.targetIds).size === request.targetIds.length && !request.targetIds.includes(request.actorId) && (request.skillId !== "phase_swap" || request.targetIds.length === 1) && integer(request.radius) && request.radius >= 0 && request.radius <= 256 && integer(request.steps) && request.steps >= 1 && request.steps <= 16 && Array.isArray(request.attackOffsets) && request.attackOffsets.length <= 256 && request.attackOffsets.every((p) => validCell(p) && Math.abs(p.x) <= 256 && Math.abs(p.y) <= 256);
  }
  function copyRequest2(request) {
    return {
      skillId: request.skillId,
      actorId: request.actorId,
      targetIds: [...request.targetIds],
      radius: request.radius,
      steps: request.steps,
      attackOffsets: request.attackOffsets.map(cell4)
    };
  }
  function failure(reason, effects = []) {
    return { status: "void", reason, effects, attackCells: [] };
  }
  function voidEffect(id3, reason, from = null, to = null, path = [], collision) {
    return {
      entityId: id3,
      status: "void",
      reason,
      from: from && cell4(from),
      to: to && cell4(to),
      path: path.map(cell4),
      ...collision ? { collision: { cell: cell4(collision.cell), blocker: { ...collision.blocker } } } : {}
    };
  }
  function moveEffect(id3, from, to, path) {
    return { entityId: id3, status: "move", reason: null, from: cell4(from), to: cell4(to), path: path.map(cell4) };
  }
  function blocked2(state, positions, entity, to, excluded) {
    const water2 = new Set(state.water.map(key2)), obstacles = new Set(state.obstacles.map(key2));
    const occupants = /* @__PURE__ */ new Set();
    for (const other of state.entities) {
      if (!other.alive || excluded.has(other.id)) continue;
      const position = positions.get(other.id);
      for (const p of footprint2(position, other.size)) occupants.add(key2(p));
    }
    for (const p of footprint2(to, entity.size)) {
      if (!inside(state, p)) return "out_of_bounds";
      if (water2.has(key2(p))) return "water";
      if (obstacles.has(key2(p))) return "obstacle";
      if (occupants.has(key2(p))) return "occupied";
    }
    return null;
  }
  function distance2(a, ap, b, bp) {
    const dx = Math.max(0, ap.x - (bp.x + b.size - 1), bp.x - (ap.x + a.size - 1));
    const dy = Math.max(0, ap.y - (bp.y + b.size - 1), bp.y - (ap.y + a.size - 1));
    return dx + dy;
  }
  function calculate2(state, request) {
    const invalid = validateState(state);
    if (invalid) return failure(invalid);
    if (!validateRequest(request)) return failure("invalid_request");
    const actor = state.entities.find((e) => e.id === request.actorId && e.alive);
    if (!actor) return failure("actor_unavailable");
    if (actor.size !== 2) return failure("invalid_actor_footprint");
    const positions = new Map(state.entities.filter((e) => e.alive).map((e) => [e.id, cell4(e.position)]));
    const actorPositionFailure = blocked2(state, positions, actor, actor.position, /* @__PURE__ */ new Set([actor.id]));
    if (request.skillId === "gravity_well" && actorPositionFailure) return failure(`actor_${actorPositionFailure}`);
    const effects = [];
    let actorDestination = cell4(actor.position);
    if (request.skillId === "phase_swap") {
      const target = state.entities.find((e) => e.id === request.targetIds[0] && e.alive);
      if (!target) return failure("target_unavailable", [voidEffect(request.targetIds[0], "target_unavailable")]);
      if (distance2(actor, actor.position, target, target.position) > request.radius) return failure("out_of_range");
      const excluded = /* @__PURE__ */ new Set([actor.id, target.id]);
      const actorFailure = blocked2(state, positions, actor, target.position, excluded);
      const targetFailure = blocked2(state, positions, target, actor.position, excluded);
      const newActorCells = new Set(footprint2(target.position, actor.size).map(key2));
      const overlap = footprint2(actor.position, target.size).some((p) => newActorCells.has(key2(p)));
      const reason = actorFailure || targetFailure || (overlap ? "occupied" : null);
      if (reason) return failure(reason, [
        voidEffect(actor.id, reason, actor.position, target.position, [target.position]),
        voidEffect(target.id, reason, target.position, actor.position, [actor.position])
      ]);
      actorDestination = cell4(target.position);
      effects.push(
        moveEffect(actor.id, actor.position, target.position, [target.position]),
        moveEffect(target.id, target.position, actor.position, [actor.position])
      );
    } else {
      for (const id3 of request.targetIds) {
        const target = state.entities.find((e) => e.id === id3 && e.alive);
        if (!target) {
          effects.push(voidEffect(id3, "target_unavailable"));
          continue;
        }
        const from = positions.get(id3);
        const sourceFailure = blocked2(state, positions, target, from, /* @__PURE__ */ new Set([id3]));
        if (sourceFailure) {
          effects.push(voidEffect(id3, sourceFailure, from, from));
          continue;
        }
        if (distance2(actor, actor.position, target, from) > request.radius) {
          effects.push(voidEffect(id3, "out_of_range", from, from));
          continue;
        }
        let current = cell4(from), reason = null, collision;
        const path = [];
        for (let i = 0; i < request.steps; i++) {
          const dx = current.x > actor.position.x + 1 ? -1 : current.x + target.size - 1 < actor.position.x ? 1 : 0;
          const dy = current.y > actor.position.y + 1 ? -1 : current.y + target.size - 1 < actor.position.y ? 1 : 0;
          const gapX = dx ? Math.abs(dx === -1 ? current.x - (actor.position.x + 1) : actor.position.x - (current.x + target.size - 1)) : 0;
          const gapY = dy ? Math.abs(dy === -1 ? current.y - (actor.position.y + 1) : actor.position.y - (current.y + target.size - 1)) : 0;
          if (!dx && !dy) {
            reason = "occupied";
            break;
          }
          const next = { x: current.x + (gapX >= gapY ? dx : 0), y: current.y + (gapY > gapX ? dy : 0) };
          path.push(next);
          reason = blocked2(state, positions, target, next, /* @__PURE__ */ new Set([id3]));
          if (reason) {
            if (state.collisionTerrain && reason === "obstacle") {
              const hit = state.collisionTerrain.find((item) => same2(item.cell, next));
              if (hit) collision = { cell: next, blocker: { kind: hit.kind, id: hit.id } };
            } else if (state.collisionTerrain && reason === "occupied") {
              const hit = state.entities.find((other) => other.alive && other.id !== id3 && footprint2(positions.get(other.id), other.size).some((p) => same2(p, next)));
              if (hit?.id === "boss") collision = { cell: next, blocker: { kind: "boss", id: "boss" } };
              else if (hit?.id.startsWith("mech:")) collision = { cell: next, blocker: { kind: "mech", id: hit.id.slice(5) } };
              else if (hit?.id.startsWith("raider:")) collision = { cell: next, blocker: { kind: "raider", id: hit.id.slice(7) } };
            }
            break;
          }
          current = next;
        }
        if (reason || same2(from, current)) {
          effects.push(voidEffect(id3, reason || "no_displacement", from, path.length ? path[path.length - 1] : from, path, collision));
        } else {
          positions.set(id3, current);
          effects.push(moveEffect(id3, from, current, path));
        }
      }
      const hasCollision = state.collisionTerrain !== void 0 && effects.some((effect) => !!effect.collision);
      if (!effects.some((effect) => effect.status === "move") && !hasCollision) return failure("no_legal_displacement", effects);
    }
    const attackCells = request.attackOffsets.map((offset) => ({ x: actorDestination.x + offset.x, y: actorDestination.y + offset.y }));
    if (attackCells.some((p) => !inside(state, p))) return failure("attack_out_of_bounds", effects.map((e) => voidEffect(e.entityId, "attack_out_of_bounds", e.from, e.to, e.path)));
    return { status: "reprojected", reason: null, effects, attackCells };
  }
  function prepareDisplacement3(state, request) {
    const projection = calculate2(state, request);
    if (projection.status === "void") return { status: "void", reason: projection.reason, projection };
    return { status: "planned", intent: { contentVersion: 1, request: copyRequest2(request), declared: projection } };
  }
  function reprojectDisplacement3(state, intent) {
    if (!intent || intent.contentVersion !== 1 || !validateRequest(intent.request)) return failure("invalid_intent");
    return calculate2(state, intent.request);
  }
  function equalCell(a, b) {
    return a === null ? b === null : validCell(b) && same2(a, b);
  }
  function equalProjection(a, b) {
    if (!b || a.status !== b.status || a.reason !== b.reason || !Array.isArray(b.effects) || !Array.isArray(b.attackCells) || a.effects.length !== b.effects.length || a.attackCells.length !== b.attackCells.length) return false;
    return a.attackCells.every((p, i) => validCell(b.attackCells[i]) && same2(p, b.attackCells[i])) && a.effects.every((e, i) => {
      const other = b.effects[i];
      return !!other && e.entityId === other.entityId && e.status === other.status && e.reason === other.reason && (e.collision ? !!other.collision && equalCell(e.collision.cell, other.collision.cell) && e.collision.blocker.kind === other.collision.blocker?.kind && e.collision.blocker.id === other.collision.blocker?.id : other.collision === void 0) && equalCell(e.from, other.from) && equalCell(e.to, other.to) && Array.isArray(other.path) && e.path.length === other.path.length && e.path.every((p, n) => validCell(other.path[n]) && same2(p, other.path[n]));
    });
  }
  function resolveDisplacement3(state, intent, expectedProjection) {
    const projection = reprojectDisplacement3(state, intent);
    if (expectedProjection !== void 0 && !equalProjection(projection, expectedProjection)) {
      return { status: "void", reason: "stale_projection", effects: [], attackCells: [] };
    }
    if (projection.status === "void") return { status: "void", reason: projection.reason, effects: [], attackCells: [] };
    return { status: "resolved", effects: projection.effects, attackCells: projection.attackCells };
  }
  return { prepareDisplacement: prepareDisplacement3, reprojectDisplacement: reprojectDisplacement3, resolveDisplacement: resolveDisplacement3 };
})();
function corrodeWorld(state, finished = !!state.outcome) {
  const blocked2 = [];
  for (let y = 0; y < BOARD; y++) for (let x = 0; x < BOARD; x++) {
    const c = { x, y };
    if (noSpawn(state, c) || state.obstacles.some((v) => eq2(v, c)) || state.covers.some((v) => eq2(v, c)) || state.buildings.some((b) => b.cells.some((v) => eq2(v, c)))) blocked2.push(c);
  }
  return { round: finished ? state.corrode.nextRound : state.turn, blocked: blocked2, casterAlive: state.boss.hp > 0, finished };
}
function displacementWorld(state) {
  const waterCells = [], obstacles = [], collisionTerrain = [];
  const statusEnabled = state.statusEncounter?.schema === "mecha-status-encounter:v1";
  for (let y = 0; y < BOARD; y++) for (let x = 0; x < BOARD; x++) {
    const c = { x, y };
    if (water(state, c)) waterCells.push(c);
    else if (terrainAt(state, c) === "mountain" || state.obstacles.some((v) => eq2(v, c)) || state.covers.some((v) => eq2(v, c)) || state.buildings.some((b) => b.cells.some((v) => eq2(v, c)))) {
      obstacles.push(c);
      if (statusEnabled) {
        const building = livingBuildingAt(state, c);
        if (building) collisionTerrain.push({ cell: c, kind: "building", id: building.id });
        else if (state.obstacles.some((v) => eq2(v, c)) || state.covers.some((v) => eq2(v, c))) collisionTerrain.push({ cell: c, kind: "obstacle", id: `${c.x},${c.y}` });
      }
    }
  }
  return {
    width: BOARD,
    height: BOARD,
    terminal: !!state.outcome,
    water: waterCells,
    obstacles,
    ...statusEnabled ? { collisionTerrain } : {},
    entities: [
      { id: "boss", position: { ...state.boss.anchor }, size: 2, alive: state.boss.hp > 0 },
      ...state.mechs.map((m) => ({ id: `mech:${m.id}`, position: { ...m.pos }, size: 1, alive: m.hp > 0 })),
      ...state.raiders.map((r) => ({ id: `raider:${r.id}`, position: { ...r.pos }, size: 1, alive: r.hp > 0 }))
    ]
  };
}
function swarmCandidates(origin) {
  const cells = [];
  for (let y = origin.y - 1; y <= origin.y + 2; y++) for (let x = origin.x - 1; x <= origin.x + 2; x++) {
    if (x >= origin.x && x <= origin.x + 1 && (y === origin.y - 1 || y === origin.y + 2) || y >= origin.y && y <= origin.y + 1 && (x === origin.x - 1 || x === origin.x + 2)) cells.push({ x, y });
  }
  return cells;
}
function validSwarmBinding(state, intent) {
  const binding = intent.swarm, origin = intent.swarmOrigin, r = binding?.request;
  if (!origin || !Number.isInteger(origin.x) || !Number.isInteger(origin.y) || !inb(origin) || !binding || binding.version !== 1 || binding.round !== state.turn || !r || r.skillId !== "split_swarm") return false;
  return r.actionId === `split:${state.turn}` && r.actorId === "boss" && r.speciesId === "swarm_child" && r.maxSpawn === 2 && r.summonCap === 4 && r.spawnRange === 1 && r.hp === SWARM_CHILD_HP && r.lifetime === 2 && Array.isArray(r.candidates) && JSON.stringify(r.candidates) === JSON.stringify(swarmCandidates(origin));
}
function swarmWorld(state, protectedCells = []) {
  const blocked2 = [];
  for (let y = 0; y < BOARD; y++) for (let x = 0; x < BOARD; x++) {
    const c = { x, y };
    if (noSpawn(state, c) || state.obstacles.some((v) => eq2(v, c)) || state.covers.some((v) => eq2(v, c)) || state.buildings.some((b) => b.cells.some((v) => eq2(v, c))) || state.deployment?.zone.some((v) => eq2(v, c)) || state.deployment?.reservedCells.some((v) => eq2(v, c)) || state.assaultTerrainSafety?.unsafeCells.some((v) => eq2(v, c)) || protectedCells.some((v) => eq2(v, c))) blocked2.push(c);
  }
  return {
    version: 1,
    width: BOARD,
    height: BOARD,
    round: state.turn,
    finished: !!state.outcome || state.phase === "finished",
    blocked: blocked2,
    links: [],
    nextSpawnId: state.swarm.nextSpawnId,
    nextLinkId: 0,
    resolvedActions: [...state.swarm.resolvedActions],
    units: [
      { id: "boss", side: "enemy", cell: { ...state.boss.anchor }, width: 2, height: 2, hp: state.boss.hp },
      ...state.mechs.filter((m) => m.hp > 0).map((m) => ({ id: `mech:${m.id}`, side: "player", cell: { ...m.pos }, width: 1, height: 1, hp: m.hp })),
      ...state.raiders.filter((r) => r.hp > 0 || r.summon).map((r) => ({
        id: r.id,
        side: "enemy",
        cell: { ...r.pos },
        width: 1,
        height: 1,
        hp: r.hp,
        ...r.summon ? { summon: { ...r.summon } } : {}
      }))
    ]
  };
}
function swarmPreservesPaths(state, births) {
  const occupied = /* @__PURE__ */ new Set();
  if (state.boss.hp > 0) for (const c of footprint(state.boss.anchor)) occupied.add(key(c));
  for (const r of state.raiders) if (r.hp > 0) occupied.add(key(r.pos));
  const removed = new Set(births.map(key));
  const passable = (c, after) => inb(c) && !water(state, c) && !occupied.has(key(c)) && !state.obstacles.some((v) => eq2(v, c)) && !state.covers.some((v) => eq2(v, c)) && !state.buildings.some((b) => b.cells.some((v) => eq2(v, c))) && (!after || !removed.has(key(c)));
  const reach = (start, after, assault) => {
    const seen2 = /* @__PURE__ */ new Set();
    if (!passable(start, after)) return seen2;
    const queue = [start];
    seen2.add(key(start));
    for (let i = 0; i < queue.length; i++) for (const dir of STEP_DIRS) {
      const from = queue[i], to = { x: from.x + dir.x, y: from.y + dir.y }, k = key(to);
      if (seen2.has(k) || !passable(to, after) || assault && assaultTerrainBlocked(state, from, to)) continue;
      seen2.add(k);
      queue.push(to);
    }
    return seen2;
  };
  const seen = /* @__PURE__ */ new Set();
  for (let y = 0; y < BOARD; y++) for (let x = 0; x < BOARD; x++) {
    const c = { x, y }, k = key(c);
    if (!passable(c, false) || seen.has(k)) continue;
    const before = reach(c, false, false);
    for (const p of before) seen.add(p);
    const survivors = [...before].filter((p) => !removed.has(p));
    if (survivors.length) {
      const [x0, y0] = survivors[0].split(",").map(Number);
      const after = reach({ x: x0, y: y0 }, true, false);
      if (survivors.some((p) => !after.has(p))) return false;
    }
  }
  for (const m of living(state)) {
    const before = reach(m.pos, false, m.id === "Assault"), after = reach(m.pos, true, m.id === "Assault");
    if ([...before].some((p) => !removed.has(p) && !after.has(p)) || before.size > 1 && after.size <= 1) return false;
    for (const b of livingStakeBuildings(state)) {
      const perimeter = b.cells.flatMap((c) => STEP_DIRS.map((d) => ({ x: c.x + d.x, y: c.y + d.y })));
      if (perimeter.some((c) => before.has(key(c))) && !perimeter.some((c) => after.has(key(c)))) return false;
    }
  }
  return true;
}
function projectSwarm(state, intent) {
  const protectedCells = [];
  for (; ; ) {
    const world = swarmWorld(state, protectedCells);
    const projection = validSwarmBinding(state, intent) ? reprojectSwarmLink(world, intent.swarm) : { status: "void", reason: "invalid_intent" };
    if (projection.status === "void" || projection.skillId !== "split_swarm") return { world, projection, protectedCells };
    const accepted = [];
    let rejected;
    for (const slot of projection.slots) if (slot.unit) {
      if (!swarmPreservesPaths(state, [...accepted, slot.cell])) {
        rejected = slot.cell;
        break;
      }
      accepted.push(slot.cell);
    }
    if (!rejected) return { world, projection, protectedCells };
    protectedCells.push({ ...rejected });
  }
}
function prepareSwarmIntent(state) {
  const origin = { ...state.boss.anchor };
  const result = prepareSwarmLink(swarmWorld(state), {
    skillId: "split_swarm",
    actionId: `split:${state.turn}`,
    actorId: "boss",
    speciesId: "swarm_child",
    candidates: swarmCandidates(origin),
    maxSpawn: 2,
    summonCap: 4,
    spawnRange: 1,
    hp: SWARM_CHILD_HP,
    lifetime: 2
  });
  if (result.status === "void") return { skillId: "split_swarm", local: [], projected: [], cdSweep: state.boss.cdSweep, status: "void" };
  const intent = {
    skillId: "split_swarm",
    local: [],
    projected: [],
    cdSweep: state.boss.cdSweep,
    status: "planned",
    swarm: result.intent,
    swarmOrigin: origin
  };
  const projected = projectSwarm(state, intent);
  intent.swarmProjection = visibleSwarmProjection(projected);
  intent.projected = intent.swarmProjection.status === "reprojected" && intent.swarmProjection.skillId === "split_swarm" ? intent.swarmProjection.slots.filter((s) => !!s.unit).map((s) => ({ ...s.cell })) : [];
  return intent;
}
function visibleSwarmProjection(result) {
  if (result.projection.status === "void" || result.projection.skillId !== "split_swarm") return result.projection;
  return { ...result.projection, slots: result.projection.slots.map((slot) => slot.reason === "blocked" && result.protectedCells.some((c) => eq2(c, slot.cell)) ? { ...slot, reason: "protected_path" } : slot) };
}
function resolveSwarmIntent(state, intent) {
  const result = projectSwarm(state, intent);
  if (result.projection.status === "void") return;
  const resolved = resolveSwarmLink(result.world, intent.swarm, result.projection);
  if (resolved.status !== "resolved") throw new Error(`swarm_resolution_failed:${resolved.reason}`);
  state.swarm.nextSpawnId = resolved.state.nextSpawnId;
  state.swarm.resolvedActions = resolved.state.resolvedActions;
  for (const effect of resolved.events) if (effect.type === "summon_spawned") {
    const u = effect.unit;
    const child = {
      id: u.id,
      pos: { ...u.cell },
      hp: u.hp,
      intent: null,
      summon: { parentId: "boss", speciesId: "swarm_child", expiresAtRound: u.summon.expiresAtRound }
    };
    state.raiders.push(child);
    emit({ type: "raider_spawn", sequence: 0, unit: { id: child.id, pos: { ...child.pos }, hp: child.hp } });
  }
}
function reconcileSwarm(state) {
  if (!state.swarm) return;
  for (let i = 0; i < state.raiders.length; ) {
    const r = state.raiders[i];
    if (!r.summon || r.hp > 0 && state.turn < r.summon.expiresAtRound) {
      i++;
      continue;
    }
    emit({ type: "raider_remove", sequence: 0, unit: { id: r.id, pos: { ...r.pos }, hp: r.hp }, reason: r.hp <= 0 ? "death" : "expired" });
    state.raiders.splice(i, 1);
  }
}
var NEURAL_RANGE = 3;
var NEURAL_BONUS = 2;
var NEURAL_LIFETIME = 2;
var neuralNode = (id3) => `raider:${id3}`;
var neuralAction = (round) => `neural:${round}`;
function neuralRecord(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const actual = Reflect.ownKeys(value);
  return actual.length === keys.length && keys.every((k) => {
    const d = Object.getOwnPropertyDescriptor(value, k);
    return !!d && d.enumerable === true && "value" in d;
  });
}
function neuralArray(value, cap) {
  if (!Array.isArray(value) || value.length > cap || Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !d.enumerable || !("value" in d)) return false;
  }
  return true;
}
function neuralLinkShape(link) {
  if (!neuralRecord(link, ["id", "sourceId", "targetId", "range", "attackBonus", "expiresAtRound"])) return false;
  return typeof link.id === "string" && /^neural-link:(0|[1-9][0-9]*)$/.test(link.id) && link.sourceId === "boss" && typeof link.targetId === "string" && link.targetId.startsWith("raider:") && link.targetId.length > 7 && link.targetId.length <= 128 && link.range === NEURAL_RANGE && link.attackBonus === NEURAL_BONUS && Number.isSafeInteger(link.expiresAtRound);
}
function validNeuralBinding(state, intent) {
  const d = Object.getOwnPropertyDescriptor(intent, "swarm");
  const i = d && "value" in d && d.enumerable ? d.value : void 0;
  if (!neuralRecord(i, ["version", "round", "request"]) || i.version !== 1 || i.round !== state.turn || !neuralRecord(i.request, ["skillId", "actionId", "actorId", "targetId", "range", "attackBonus", "lifetime"])) return false;
  const r = i.request;
  return r.skillId === "neural_link" && r.actionId === neuralAction(state.turn) && r.actorId === "boss" && typeof r.targetId === "string" && r.targetId.startsWith("raider:") && r.targetId.length > 7 && r.targetId.length <= 128 && r.range === NEURAL_RANGE && r.attackBonus === NEURAL_BONUS && r.lifetime === NEURAL_LIFETIME;
}
function validNeuralProjection(state, intent) {
  const desc = Object.getOwnPropertyDescriptor(intent, "swarmProjection");
  if (!desc || !desc.enumerable || !("value" in desc)) return false;
  const p = desc.value;
  const status = p && Object.getOwnPropertyDescriptor(p, "status");
  if (!status || !("value" in status)) return false;
  if (status.value === "void") return neuralRecord(p, ["status", "reason"]) && ["actor_dead", "target_dead", "out_of_range"].includes(p.reason);
  if (!neuralRecord(p, ["status", "skillId", "linkId", "sourceId", "targetId", "range", "attackBonus", "expiresAtRound", "breakConditions"]) || p.status !== "reprojected" || p.skillId !== "neural_link" || p.linkId !== `neural-link:${state.neural.nextLinkId}` || p.sourceId !== "boss" || p.targetId !== intent.swarm.request.targetId || p.range !== NEURAL_RANGE || p.attackBonus !== NEURAL_BONUS || p.expiresAtRound !== state.turn + NEURAL_LIFETIME || !neuralArray(p.breakConditions, NEURAL_LINK_BREAK_CONDITIONS.length) || JSON.stringify(p.breakConditions) !== JSON.stringify(NEURAL_LINK_BREAK_CONDITIONS)) return false;
  return true;
}
function validNeuralState(state, intent) {
  try {
    if (intent !== null) {
      if (typeof intent !== "object") return false;
      for (const key2 of ["skillId", "status", "local", "projected"]) {
        const d = Object.getOwnPropertyDescriptor(intent, key2);
        if (!d?.enumerable || !("value" in d)) return false;
      }
    }
    const descriptor = Object.getOwnPropertyDescriptor(state, "neural");
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return false;
    const n = descriptor.value;
    if (!neuralRecord(n, ["version", "nextLinkId", "links", "resolvedActions", "pending", "journal"]) || n.version !== 1 || !Number.isSafeInteger(n.nextLinkId) || n.nextLinkId < 0 || n.nextLinkId > MAX_TURNS || !Number.isSafeInteger(state.turn) || state.turn < 1 || state.turn > MAX_TURNS + 1 || !neuralArray(n.links, MAX_TURNS) || !neuralArray(n.resolvedActions, MAX_TURNS) || !neuralArray(n.journal, MAX_TURNS * 2) || new Set(state.raiders.map((r) => r.id)).size !== state.raiders.length || state.raiders.some((r) => typeof r.id !== "string" || !r.id || neuralNode(r.id).length > 128 || "summon" in r)) return false;
    const active = /* @__PURE__ */ new Map(), actions = [];
    let nextId = 0, previousRound = 0;
    for (const e of n.journal) {
      if (!e || typeof e !== "object") return false;
      const type = Object.getOwnPropertyDescriptor(e, "type");
      if (!type || !("value" in type)) return false;
      if (type.value === "link_created") {
        if (!neuralRecord(e, ["type", "round", "actionId", "link"]) || !neuralLinkShape(e.link) || e.link.id !== `neural-link:${nextId++}` || e.actionId !== neuralAction(e.round) || e.round > MAX_TURNS || !state.raiders.some((r) => neuralNode(r.id) === e.link.targetId) || e.link.expiresAtRound !== e.round + NEURAL_LIFETIME || [...active.values()].some((l) => l.targetId === e.link.targetId)) return false;
        active.set(e.link.id, e.link);
        actions.push(e.actionId);
      } else if (type.value === "link_broken") {
        if (!neuralRecord(e, ["type", "round", "linkId", "reason"]) || !active.has(e.linkId) || !["source_dead", "target_dead", "side_changed", "expired", "out_of_range", "finished"].includes(e.reason)) return false;
        active.delete(e.linkId);
      } else if (type.value === "link_void") {
        if (!neuralRecord(e, ["type", "round", "actionId", "targetId", "reason"]) || e.actionId !== neuralAction(e.round) || typeof e.targetId !== "string" || !e.targetId.startsWith("raider:") || e.targetId.length <= 7 || e.targetId.length > 128 || e.round > MAX_TURNS || !state.raiders.some((r) => neuralNode(r.id) === e.targetId) || !["actor_dead", "target_dead", "out_of_range", "finished"].includes(e.reason)) return false;
        actions.push(e.actionId);
      } else return false;
      if (!Number.isSafeInteger(e.round) || e.round < previousRound || e.round > state.turn || e.round < 1) return false;
      previousRound = e.round;
    }
    if (nextId !== n.nextLinkId || actions.length !== n.resolvedActions.length || actions.some((a, i) => a !== n.resolvedActions[i] || i > 0 && Number(a.slice(7)) <= Number(actions[i - 1].slice(7))) || active.size !== n.links.length || n.links.some((l) => !neuralLinkShape(l) || JSON.stringify(active.get(l.id)) !== JSON.stringify(l)) || new Set(n.links.map((l) => l.id)).size !== n.links.length) return false;
    if (n.pending !== null) {
      if (!intent || state.turn > MAX_TURNS || state.phase !== "player_plan" && state.phase !== "resolving_boss" || intent.skillId !== "neural_link" || !validNeuralBinding(state, intent) || !validNeuralBinding(state, { swarm: n.pending }) || !validNeuralProjection(state, intent) || !neuralArray(intent.local, 0) || !neuralArray(intent.projected, 0) || !["planned", "reprojected", "void"].includes(intent.status) || JSON.stringify(n.pending) !== JSON.stringify(intent.swarm) || n.resolvedActions.includes(neuralAction(state.turn)) || !state.raiders.some((r) => neuralNode(r.id) === n.pending.request.targetId)) return false;
    } else if (intent?.skillId === "neural_link" && intent.status !== "void") return false;
    if ((state.outcome || state.phase === "finished") && (n.pending || n.links.length)) return false;
    const reconciled = reconcileSwarmLink(neuralWorld(state));
    if (reconciled.status !== "resolved" || reconciled.events.length) return false;
    return true;
  } catch {
    return false;
  }
}
function neuralWorld(state) {
  const n = state.neural;
  return {
    version: 1,
    width: BOARD,
    height: BOARD,
    round: state.turn,
    finished: false,
    blocked: [],
    nextSpawnId: 0,
    nextLinkId: n.nextLinkId,
    resolvedActions: [...n.resolvedActions],
    links: structuredClone(n.links),
    units: [
      { id: "boss", side: "enemy", cell: { ...state.boss.anchor }, width: 2, height: 2, hp: state.boss.hp },
      ...state.raiders.map((r) => ({ id: neuralNode(r.id), side: "enemy", cell: { ...r.pos }, width: 1, height: 1, hp: r.hp })),
      ...state.mechs.map((m) => ({ id: `mech:${m.id}`, side: "player", cell: { ...m.pos }, width: 1, height: 1, hp: m.hp }))
    ]
  };
}
function prepareNeuralIntent(state) {
  const n = state.neural;
  if (n.pending || n.resolvedActions.includes(neuralAction(state.turn))) throw new Error("unsupported_neural_state");
  const empty = { skillId: "neural_link", local: [], projected: [], cdSweep: state.boss.cdSweep, status: "void" };
  for (const raider of [...state.raiders].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    const r = prepareSwarmLink(neuralWorld(state), {
      skillId: "neural_link",
      actionId: neuralAction(state.turn),
      actorId: "boss",
      targetId: neuralNode(raider.id),
      range: NEURAL_RANGE,
      attackBonus: NEURAL_BONUS,
      lifetime: NEURAL_LIFETIME
    });
    if (r.status === "void") {
      if (["target_dead", "out_of_range", "target_already_linked"].includes(r.reason)) continue;
      throw new Error(`neural_prepare_failed:${r.reason}`);
    }
    n.pending = structuredClone(r.intent);
    return { ...empty, status: "planned", swarm: r.intent, swarmProjection: r.projection };
  }
  return empty;
}
function projectNeural(state, intent) {
  if (!state.neural || !state.neural.pending || !validNeuralBinding(state, intent) || JSON.stringify(state.neural.pending) !== JSON.stringify(intent.swarm)) return { status: "void", reason: "invalid_intent" };
  return reprojectSwarmLink(neuralWorld(state), intent.swarm);
}
function recordNeuralEvent(state, event) {
  state.neural.journal.push(event);
  emit({ type: "neural_event", event: structuredClone(event) });
}
function voidNeuralPending(state, reason) {
  const n = state.neural, pending = n.pending;
  if (!pending || pending.request.skillId !== "neural_link") return;
  n.resolvedActions.push(pending.request.actionId);
  recordNeuralEvent(state, { type: "link_void", round: state.turn, actionId: pending.request.actionId, targetId: pending.request.targetId, reason });
  n.pending = null;
}
function resolveNeuralIntent(state, intent) {
  const n = state.neural;
  if (!n.pending) return;
  const projection = projectNeural(state, intent);
  if (projection.status === "void") {
    if (!["actor_dead", "target_dead", "out_of_range"].includes(projection.reason)) throw new Error(`neural_resolution_failed:${projection.reason}`);
    voidNeuralPending(state, projection.reason);
    return;
  }
  const result = resolveSwarmLink(neuralWorld(state), n.pending, projection);
  if (result.status !== "resolved") throw new Error(`neural_resolution_failed:${result.reason}`);
  const actionId = n.pending.request.actionId;
  n.pending = null;
  n.nextLinkId = result.state.nextLinkId;
  n.links = result.state.links;
  n.resolvedActions = result.state.resolvedActions;
  for (const event of result.events) if (event.type === "link_created") recordNeuralEvent(state, { type: "link_created", round: state.turn, actionId, link: event.link });
}
function reconcileNeural(state) {
  if (!state.neural) return;
  const n = state.neural, result = reconcileSwarmLink(neuralWorld(state));
  if (result.status !== "resolved") throw new Error(`neural_reconcile_failed:${result.reason}`);
  n.links = result.state.links;
  for (const e of result.events) if (e.type === "link_broken") recordNeuralEvent(state, { type: "link_broken", round: state.turn, linkId: e.linkId, reason: e.reason });
  if (state.outcome || state.phase === "finished") {
    voidNeuralPending(state, "finished");
    for (const link of n.links) recordNeuralEvent(state, { type: "link_broken", round: state.turn, linkId: link.id, reason: "finished" });
    n.links = [];
  } else if (state.boss.hp <= 0 && n.pending) {
    voidNeuralPending(state, "actor_dead");
    if (state.boss.intent) {
      state.boss.intent.status = "void";
      state.boss.intent.projected = [];
    }
  }
}
function neuralBonus(state, raiderId, includePending = false) {
  if (!state.neural || state.outcome || state.phase === "finished") return 0;
  const targetId = neuralNode(raiderId), current = linkedAttackBonus(neuralWorld(state), targetId);
  if (current || !includePending || !state.boss.intent || state.boss.intent.status === "void") return current;
  const projected = projectNeural(state, state.boss.intent);
  return projected.status === "reprojected" && projected.skillId === "neural_link" && projected.targetId === targetId ? projected.attackBonus : 0;
}

// src/skillEffects.ts
var meleeEffects = {
  melee: [{ kind: "strike", bonus: 0 }, { kind: "push_living_boss" }],
  charge: [{ kind: "strike", bonus: 2 }, { kind: "push_living_boss" }]
};
function executeMeleeEffects(skill, target, effects) {
  for (const effect of meleeEffects[skill]) {
    if (effect.kind === "strike") effects.strike(effect.bonus);
    else if (target === "boss" && effects.bossAlive()) effects.pushBoss();
  }
}
function applyDamage(hp, amount) {
  return Math.max(0, hp - amount);
}
function applyHealing(hp, amount, maxHp) {
  return Math.min(maxHp, hp + amount);
}
function projectBuildingCollision(cells, buildings, amount) {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("invalid_collision_damage");
  const impacted = new Set(cells.map((cell4) => `${cell4.x},${cell4.y}`));
  const seen = /* @__PURE__ */ new Set();
  const result = [];
  for (const building of buildings) {
    if (!building.id || seen.has(building.id) || !Number.isSafeInteger(building.hp) || building.hp < 0) throw new Error("invalid_collision_building");
    seen.add(building.id);
    if (building.hp === 0 || !building.cells.some((cell4) => impacted.has(`${cell4.x},${cell4.y}`))) continue;
    result.push({ id: building.id, before: building.hp, after: applyDamage(building.hp, amount) });
  }
  return result;
}

// src/statusEffects.ts
var kinds = /* @__PURE__ */ new Set(["poison", "burn", "freeze", "stun"]);
function valid(s) {
  return !!s && kinds.has(s.kind) && typeof s.target === "string" && s.target.length > 0 && s.target.length <= 128 && typeof s.source === "string" && s.source.length > 0 && s.source.length <= 128 && Number.isSafeInteger(s.magnitude) && s.magnitude >= 0 && s.magnitude <= 1e3 && Number.isSafeInteger(s.remainingTurns) && s.remainingTurns > 0 && s.remainingTurns <= 100;
}
function validList(statuses) {
  if (!Array.isArray(statuses) || statuses.length > 1024 || !statuses.every(valid)) return false;
  const keys = new Set(statuses.map((s) => JSON.stringify([s.target, s.kind, s.source])));
  return keys.size === statuses.length;
}
function copy(s) {
  return { kind: s.kind, target: s.target, source: s.source, magnitude: s.magnitude, remainingTurns: s.remainingTurns };
}
function applyStatus(statuses, status) {
  if (!validList(statuses) || !valid(status)) return { ok: false, reason: "invalid_status" };
  const next = statuses.map(copy);
  const index = next.findIndex((s) => s.target === status.target && s.kind === status.kind && s.source === status.source);
  const previous = index < 0 ? null : next[index];
  const applied = previous ? { ...previous, magnitude: Math.max(previous.magnitude, status.magnitude), remainingTurns: Math.max(previous.remainingTurns, status.remainingTurns) } : copy(status);
  if (index < 0) next.push(applied);
  else next[index] = applied;
  return { ok: true, statuses: next, events: [{ type: previous ? "status_refreshed" : "status_applied", status: copy(applied) }] };
}
function endStatusTurn(statuses, target) {
  if (!validList(statuses) || typeof target !== "string" || !target || target.length > 128) return { ok: false, reason: "invalid_status" };
  const next = [], events = [];
  for (const entry of statuses) {
    const s = copy(entry);
    if (s.target !== target) {
      next.push(s);
      continue;
    }
    if ((s.kind === "poison" || s.kind === "burn") && s.magnitude > 0) events.push({ type: "status_damage", target: s.target, source: s.source, kind: s.kind, amount: s.magnitude });
    if (--s.remainingTurns === 0) events.push({ type: "status_expired", status: copy(entry) });
    else {
      next.push(s);
      events.push({ type: "status_advanced", status: copy(s) });
    }
  }
  return { ok: true, statuses: next, events };
}
function statusBlocks(statuses, target) {
  if (!validList(statuses) || typeof target !== "string" || !target || target.length > 128) return null;
  return { move: statuses.some((s) => s.target === target && (s.kind === "freeze" || s.kind === "stun")), action: statuses.some((s) => s.target === target && s.kind === "stun") };
}

// src/statusEncounter.ts
var STATUS_ENCOUNTER_VERSION = "mecha-status-encounter:v1";
var skillStatuses = {
  spore_leap: { kind: "poison", magnitude: 1, remainingTurns: 2 },
  ring_pierce: { kind: "burn", magnitude: 1, remainingTurns: 2 },
  prism_frost: { kind: "freeze", magnitude: 0, remainingTurns: 1 },
  gravity_collision: { kind: "stun", magnitude: 0, remainingTurns: 1 }
};
function applyEncounterHit(statuses, hit) {
  if (!hit || !Object.hasOwn(skillStatuses, hit.skill) || typeof hit.hit !== "boolean" || typeof hit.targetAlive !== "boolean") throw new Error("invalid_status_hit");
  const template = skillStatuses[hit.skill];
  const result = applyStatus(statuses, { ...template, source: hit.source, target: hit.target });
  if (!result.ok) throw new Error(result.reason);
  return hit.hit && hit.targetAlive ? result : { statuses: structuredClone(statuses), events: [] };
}
function finishEncounterStatusTurn(statuses, target) {
  const result = endStatusTurn(statuses, target);
  if (!result.ok) throw new Error(result.reason);
  return result;
}
function encounterStatusBlocks(statuses, target) {
  const result = statusBlocks(statuses, target);
  if (!result) throw new Error("invalid_status");
  return result;
}

// src/statusBattle.ts
function applyConfirmedStatusHit(state, skill, target) {
  const ledger = state.statusEncounter;
  if (!ledger) return;
  const species = skill === "spore_leap" ? "spore_leaper" : skill === "ring_pierce" ? "flux_lancer" : skill === "prism_frost" ? "prism_warden" : "gravity_core";
  if (state.ruleset !== "mecha-v1.5" || ledger.schema !== STATUS_ENCOUNTER_VERSION || state.monsterContent?.speciesId !== species) throw new Error("invalid_status_encounter");
  const hit = applyEncounterHit(ledger.statuses, { skill, source: "boss", target, hit: true, targetAlive: Boolean(mech(state, target)) });
  const unit = mech(state, target);
  if (unit && skill !== "gravity_collision")
    emit({ type: "status_hit", schema: "mecha-status-hit:v1", skill, source: "boss", target, cell: { ...unit.pos } });
  ledger.statuses = hit.statuses;
  for (const event of hit.events) emit({ type: "status_effect", schema: "mecha-status-event:v1", event });
}

// src/sporeUnitProjection.ts
function projectSporeUnitPure(state, source) {
  const intent = structuredClone(source);
  if (intent.status === "void") return intent;
  const offset = intent.landingOffset;
  const target = offset && { x: state.boss.anchor.x + offset.x, y: state.boss.anchor.y + offset.y };
  if (!target || state.boss.hp <= 0 || !sporeLeapReachable(state, target)) {
    intent.status = "void";
    intent.projected = [];
  } else {
    intent.projected = sporeLeapCells(target);
    intent.status = "reprojected";
  }
  return intent;
}
function projectSporeUnit(state, intent) {
  const projected = projectSporeUnitPure(state, intent);
  intent.status = projected.status;
  intent.projected = projected.projected;
}
function declareSporeUnit(state, objectiveGap2) {
  const start = state.boss.anchor;
  const candidates3 = [];
  for (let dx = -2; dx <= 2; dx += 1) for (let dy = -2; dy <= 2; dy += 1) {
    const target2 = { x: start.x + dx, y: start.y + dy };
    if (sporeLeapReachable(state, target2)) candidates3.push(target2);
  }
  candidates3.sort((a, b) => objectiveGap2(state, a) - objectiveGap2(state, b) || a.x - b.x || a.y - b.y);
  const target = candidates3[0];
  if (!target) return { skillId: "spore_leap", local: [], projected: [], cdSweep: state.boss.cdSweep, status: "void" };
  const projected = sporeLeapCells(target);
  return {
    skillId: "spore_leap",
    landingOffset: { x: target.x - start.x, y: target.y - start.y },
    local: projected.map((c) => ({ x: c.x - start.x, y: c.y - start.y })),
    projected,
    cdSweep: state.boss.cdSweep,
    status: "planned"
  };
}
function resolveSporeUnit(state, intent, ops) {
  const { hurtMech: hurtMech2, hurtRaider: hurtRaider2, strike: strike2, refresh: refresh2 } = ops;
  const offset = intent.landingOffset;
  if (intent.status === "void" || !offset) return;
  const effects = [{
    kind: "move",
    from: { ...state.boss.anchor },
    to: { x: state.boss.anchor.x + offset.x, y: state.boss.anchor.y + offset.y }
  }];
  const seen = /* @__PURE__ */ new Set();
  for (const cell4 of intent.projected) {
    const occ = occupant(state, cell4);
    const target = occ === "building" ? { target: "building", id: livingBuildingAt(state, cell4)?.id } : occ === "raider" ? { target: "raider", id: raiderAt(state, cell4)?.id } : occ === "Assault" || occ === "Gunner" || occ === "Support" ? { target: "mech", id: occ } : null;
    if (!target?.id || seen.has(`${target.target}:${target.id}`)) continue;
    seen.add(`${target.target}:${target.id}`);
    effects.push({ kind: "damage", target: target.target, id: target.id });
  }
  let event = null;
  for (const effect of effects) {
    if (state.outcome) break;
    if (effect.kind === "move") {
      state.boss.anchor = { ...effect.to };
      emit({ type: "boss_move", from: effect.from, to: effect.to });
      event = { type: "enemy", actor: "boss", skill: "spore_leap", cells: intent.projected.map((c) => ({ ...c })), damage: 0 };
      emit(event);
      continue;
    }
    const target = effect.target === "mech" ? mech(state, effect.id) : effect.target === "raider" ? state.raiders.find((r) => r.id === effect.id && r.hp > 0) : state.buildings.find((b) => b.id === effect.id && b.hp > 0);
    if (!target || !event) continue;
    const before = target.hp;
    if (effect.target === "mech") hurtMech2(state, effect.id, strike2(enemyStatsOf(state).bossAtk, STATS[effect.id].def));
    else if (effect.target === "raider") hurtRaider2(target, strike2(enemyStatsOf(state).bossAtk, RAIDER_DEF));
    else target.hp = applyDamage(target.hp, strike2(enemyStatsOf(state).bossAtk, BUILDING_DEF));
    event.damage += before - target.hp;
    if (target.hp !== before) (event.effects ??= []).push(orderedHealthEffect({ kind: effect.target, id: effect.id, before, after: target.hp }));
    refresh2(state);
    if (effect.target === "mech") applyConfirmedStatusHit(state, "spore_leap", effect.id);
  }
}
var sporeUnit = { declare: declareSporeUnit, project: projectSporeUnit, resolve: resolveSporeUnit };

// src/corrodeUnit.ts
function declare(state) {
  const world = corrodeWorld(state);
  const goals = [...living(state).map((m) => m.pos), ...livingStakeBuildings(state).flatMap((b) => b.cells)];
  const cells = [];
  for (let y = 0; y < BOARD; y++) for (let x = 0; x < BOARD; x++) cells.push({ x, y });
  cells.sort((a, b) => (goals.length ? Math.min(...goals.map((g) => manh(a, g))) - Math.min(...goals.map((g) => manh(b, g))) : 0) || a.y - b.y || a.x - b.x);
  for (const target of cells) {
    const corrode = prepareCorrode(state.corrode, world, { sourceId: "boss", target, durationTurns: 2 });
    if (corrode.status !== "void") return { skillId: "corrode_cell", corrode, local: [], projected: [{ ...target }], cdSweep: state.boss.cdSweep, status: "planned" };
  }
  return { skillId: "corrode_cell", local: [], projected: [], cdSweep: state.boss.cdSweep, status: "void" };
}
function project(state, intent) {
  if (intent.status === "void") return;
  if (!state.corrode || !intent.corrode || intent.corrode.sourceId !== "boss" || intent.corrode.durationTurns !== 2) {
    intent.status = "void";
    intent.projected = [];
    return;
  }
  const projection = reprojectCorrode(state.corrode, corrodeWorld(state), intent.corrode);
  intent.corrode = projection;
  intent.projected = projection.projected ? [{ ...projection.projected }] : [];
  intent.status = projection.status;
  return;
}
function resolve(state, intent) {
  if (intent.status !== "void" && intent.corrode && state.corrode) {
    const result = resolveCorrode(state.corrode, corrodeWorld(state), intent.corrode);
    state.corrode = result.state;
    for (const effect of result.events) if (effect.type === "corrode_created") {
      emit({ type: "corrode_field", change: "created", field: effect.field });
    }
  }
}
var corrodeUnit = { declare, project, resolve };

// src/prismUnit.ts
var PRISM_FROST_RANGE = 4;
function frostCells(state, direction, lane) {
  return ringPierceCells(state, state.boss.anchor, direction, lane).slice(0, PRISM_FROST_RANGE);
}
function guard(state) {
  return {
    skillId: "prism_guard",
    targetId: "boss",
    shieldHits: 1,
    local: [],
    projected: [],
    cdSweep: state.boss.cdSweep,
    status: "planned"
  };
}
var prismUnit = {
  declare(state) {
    if (state.ruleset !== "mecha-v1.5" || !state.statusEncounter || state.turn % 2 === 0) return guard(state);
    const choices = [];
    for (const direction of STEP_DIRS) for (const lane of [0, 1]) {
      const cells = frostCells(state, direction, lane);
      const index = cells.findIndex((cell4) => state.mechs.some((m) => m.hp > 0 && eq2(m.pos, cell4)));
      if (index >= 0) choices.push({ direction, lane, cells, index });
    }
    choices.sort((a, b) => a.index - b.index);
    const chosen = choices[0];
    if (!chosen) return guard(state);
    return {
      skillId: "prism_frost",
      direction: { ...chosen.direction },
      lane: chosen.lane,
      local: chosen.cells.map((c) => ({ x: c.x - state.boss.anchor.x, y: c.y - state.boss.anchor.y })),
      projected: chosen.cells,
      cdSweep: state.boss.cdSweep,
      status: "planned"
    };
  },
  project(state, intent) {
    if (intent.status === "void") return;
    if (intent.skillId === "prism_frost") {
      const direction = intent.direction, lane = intent.lane;
      if (state.ruleset !== "mecha-v1.5" || !state.statusEncounter || state.boss.hp <= 0 || !direction || !(Math.abs(direction.x) === 1 && direction.y === 0 || Math.abs(direction.y) === 1 && direction.x === 0) || lane !== 0 && lane !== 1) {
        intent.status = "void";
        intent.projected = [];
        return;
      }
      intent.projected = frostCells(state, direction, lane);
      intent.status = intent.projected.length ? "reprojected" : "void";
    } else if (state.boss.hp <= 0 || intent.targetId !== "boss" || intent.shieldHits !== 1) {
      intent.status = "void";
      intent.projected = [];
    } else {
      intent.status = "reprojected";
      intent.projected = [];
    }
  },
  resolve(state, intent, ops) {
    if (intent.status === "void") return;
    if (intent.skillId === "prism_frost") {
      const event = { type: "enemy", actor: "boss", skill: "prism_frost", cells: intent.projected.map((c) => ({ ...c })), damage: 0 };
      emit(event);
      for (const cell4 of intent.projected) {
        const id3 = occupant(state, cell4);
        if (id3 !== "Assault" && id3 !== "Gunner" && id3 !== "Support") continue;
        const unit = mech(state, id3);
        if (!unit) continue;
        const before = unit.hp;
        ops.hurtMech(state, id3, ops.strike(enemyStatsOf(state).bossAtk, STATS[id3].def));
        event.damage = before - unit.hp;
        if (unit.hp !== before) event.effects = [orderedHealthEffect({ kind: "mech", id: id3, before, after: unit.hp })];
        ops.refresh(state);
        applyConfirmedStatusHit(state, "prism_frost", id3);
        break;
      }
    } else {
      state.boss.shield = { kind: "prism_guard", hits: 1 };
      emit({ type: "monster_status", actor: "boss", status: "prism_guard", change: "applied", remaining: 1 });
    }
  }
};

// src/neuralUnit.ts
var neuralUnit = {
  declare(state) {
    return prepareNeuralIntent(state);
  },
  project(state, intent) {
    if (!state.neural?.pending) return;
    const projection = projectNeural(state, intent);
    intent.swarmProjection = projection;
    intent.projected = [];
    intent.status = projection.status;
  },
  resolve(state, intent) {
    resolveNeuralIntent(state, intent);
  }
};

// src/swarmUnit.ts
var swarmUnit = {
  declare(state) {
    return prepareSwarmIntent(state);
  },
  project(state, intent) {
    if (intent.status === "void") return;
    intent.swarmProjection = visibleSwarmProjection(projectSwarm(state, intent));
    intent.projected = intent.swarmProjection.status === "reprojected" && intent.swarmProjection.skillId === "split_swarm" ? intent.swarmProjection.slots.filter((s) => !!s.unit).map((s) => ({ ...s.cell })) : [];
    intent.status = intent.swarmProjection.status;
  },
  resolve(state, intent) {
    if (intent.status !== "void") resolveSwarmIntent(state, intent);
  }
};

// src/ringUnit.ts
function declare2(state) {
  const goals = [...living(state).map((m) => m.pos), ...livingStakeBuildings(state).flatMap((b) => b.cells)];
  const choices = [];
  for (const direction of STEP_DIRS) for (const lane of [0, 1]) {
    const cells = ringPierceCells(state, state.boss.anchor, direction, lane);
    if (!cells.length) continue;
    const hits = goals.filter((g) => cells.some((c) => eq2(c, g))).length;
    const gap = goals.length ? Math.min(...goals.flatMap((g) => cells.map((c) => manh(c, g)))) : 0;
    choices.push({ direction, lane, cells, hits, gap });
  }
  choices.sort((a, b) => b.hits - a.hits || a.gap - b.gap);
  const choice = choices[0];
  if (!choice) return { skillId: "ring_pierce", local: [], projected: [], cdSweep: state.boss.cdSweep, status: "void" };
  return {
    skillId: "ring_pierce",
    direction: { ...choice.direction },
    lane: choice.lane,
    local: choice.cells.map((c) => ({ x: c.x - state.boss.anchor.x, y: c.y - state.boss.anchor.y })),
    projected: choice.cells,
    cdSweep: state.boss.cdSweep,
    status: "planned"
  };
}
function project2(state, intent) {
  if (intent.status === "void") return;
  const cells = intent.direction && intent.lane !== void 0 ? ringPierceCells(state, state.boss.anchor, intent.direction, intent.lane) : [];
  intent.projected = cells;
  intent.status = state.boss.hp > 0 && cells.length ? "reprojected" : "void";
  return;
}
function resolve2(state, intent, ops) {
  const { hurtMech: hurtMech2, hurtRaider: hurtRaider2, strike: strike2, refresh: refresh2 } = ops;
  if (intent.status === "void") return;
  const effects = [];
  const seen = /* @__PURE__ */ new Set();
  for (const cell4 of intent.projected) {
    const occ = occupant(state, cell4);
    const target = occ === "building" ? { target: "building", id: livingBuildingAt(state, cell4)?.id } : occ === "raider" ? { target: "raider", id: raiderAt(state, cell4)?.id } : occ === "Assault" || occ === "Gunner" || occ === "Support" ? { target: "mech", id: occ } : null;
    if (!target?.id || seen.has(`${target.target}:${target.id}`)) continue;
    seen.add(`${target.target}:${target.id}`);
    effects.push({ kind: "damage", target: target.target, id: target.id });
  }
  const event = { type: "enemy", actor: "boss", skill: intent.skillId, cells: intent.projected.map((c) => ({ ...c })), damage: 0 };
  emit(event);
  for (const effect of effects) {
    if (state.outcome) break;
    const target = effect.target === "mech" ? mech(state, effect.id) : effect.target === "raider" ? state.raiders.find((r) => r.id === effect.id && r.hp > 0) : state.buildings.find((b) => b.id === effect.id && b.hp > 0);
    if (!target) continue;
    const before = target.hp;
    if (effect.target === "mech") hurtMech2(state, effect.id, strike2(enemyStatsOf(state).bossAtk, STATS[effect.id].def));
    else if (effect.target === "raider") hurtRaider2(target, strike2(enemyStatsOf(state).bossAtk, RAIDER_DEF));
    else target.hp = applyDamage(target.hp, strike2(enemyStatsOf(state).bossAtk, BUILDING_DEF));
    event.damage += before - target.hp;
    if (target.hp !== before) (event.effects ??= []).push(orderedHealthEffect({ kind: effect.target, id: effect.id, before, after: target.hp }));
    refresh2(state);
    if (effect.target === "mech" && intent.skillId === "ring_pierce") applyConfirmedStatusHit(state, "ring_pierce", effect.id);
  }
}
var ringUnit = { declare: declare2, project: project2, resolve: resolve2 };

// src/displacementUnit.ts
function displacementIntent(state, skillId) {
  const origin = state.boss.anchor;
  const candidates3 = living(state).slice().sort((a, b) => Math.min(...footprint(origin).map((c) => manh(c, a.pos))) - Math.min(...footprint(origin).map((c) => manh(c, b.pos))) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const world = displacementWorld(state);
  const groups = skillId === "phase_swap" ? candidates3.map((m) => [m]) : [candidates3];
  for (const targets of groups) {
    if (!targets.length) continue;
    const anchor = skillId === "phase_swap" ? targets[0].pos : origin;
    const attackOffsets = sporeLeapCells(anchor).map((c) => ({ x: c.x - anchor.x, y: c.y - anchor.y }));
    const result = prepareDisplacement(world, {
      skillId,
      actorId: "boss",
      targetIds: targets.map((m) => `mech:${m.id}`),
      radius: skillId === "phase_swap" ? 5 : 3,
      steps: 1,
      attackOffsets
    });
    if (result.status === "planned") return {
      skillId,
      displacement: result.intent,
      displacementProjection: result.intent.declared,
      local: [],
      projected: result.intent.declared.attackCells.map((c) => ({ ...c })),
      cdSweep: state.boss.cdSweep,
      status: "planned"
    };
  }
  return { skillId, local: [], projected: [], cdSweep: state.boss.cdSweep, status: "void" };
}
function project3(state, intent) {
  if (intent.status === "void") return;
  const binding = intent.displacement;
  const request = binding?.request;
  const perimeter = /* @__PURE__ */ new Set(["-1,0", "-1,1", "0,-1", "1,-1", "2,0", "2,1", "0,2", "1,2"]);
  if (!request || request.skillId !== intent.skillId || request.actorId !== "boss" || request.radius !== (intent.skillId === "phase_swap" ? 5 : 3) || request.steps !== 1 || !Array.isArray(request.targetIds) || request.targetIds.length > 3 || request.targetIds.some((id3) => !MECH_IDS.some((m) => id3 === `mech:${m}`)) || !Array.isArray(request.attackOffsets) || !request.attackOffsets.length || request.attackOffsets.length > 8 || request.attackOffsets.some((c) => !c || !perimeter.has(`${c.x},${c.y}`)) || new Set(request.attackOffsets.map((c) => `${c.x},${c.y}`)).size !== request.attackOffsets.length) {
    intent.status = "void";
    intent.projected = [];
    return;
  }
  const projection = reprojectDisplacement(displacementWorld(state), binding);
  intent.displacementProjection = projection;
  intent.projected = projection.attackCells.map((c) => ({ ...c }));
  intent.status = projection.status;
  return;
}
function gravityCollision(state, effect) {
  if (!state.statusEncounter || effect.status !== "void" || !effect.collision || !effect.path.length || !effect.entityId.startsWith("mech:")) return null;
  const target = effect.entityId.slice(5), cell4 = effect.path[effect.path.length - 1];
  if (!eq2(cell4, effect.collision.cell) || !MECH_IDS.includes(target) || !state.mechs.some((m) => m.id === target && m.hp > 0 && effect.from && eq2(m.pos, effect.from))) return null;
  let blocker = null;
  if (effect.reason === "obstacle") {
    const building = livingBuildingAt(state, cell4);
    if (building) blocker = { kind: "building", id: building.id };
    else if (state.obstacles.some((c) => eq2(c, cell4)) || state.covers.some((c) => eq2(c, cell4))) blocker = { kind: "obstacle", id: `${cell4.x},${cell4.y}` };
  } else if (effect.reason === "occupied") {
    const occupied = occupant(state, cell4);
    if (occupied === "boss") blocker = { kind: "boss", id: "boss" };
    else if (occupied === "raider") {
      const raider = raiderAt(state, cell4);
      if (raider) blocker = { kind: "raider", id: raider.id };
    } else if (MECH_IDS.some((id3) => id3 === occupied)) blocker = { kind: "mech", id: occupied };
  }
  return blocker && blocker.kind === effect.collision.blocker.kind && blocker.id === effect.collision.blocker.id ? { type: "gravity_collision", schema: "mecha-gravity-collision:v1", target, cell: { ...cell4 }, blocker } : null;
}
function executeDisplacement(state, intent, ops) {
  if (intent.status === "void" || !intent.displacement || !intent.displacementProjection) return;
  const result = resolveDisplacement(displacementWorld(state), intent.displacement, intent.displacementProjection);
  if (result.status !== "resolved") {
    intent.status = "void";
    intent.projected = [];
    return;
  }
  const skill = intent.skillId;
  const moves = result.effects.filter((e) => e.status === "move" && e.from && e.to).map((e) => ({ unit: e.entityId, from: { ...e.from }, to: { ...e.to } }));
  if (skill === "gravity_well") for (const effect of result.effects) {
    if (effect.status === "move" && effect.from && effect.to) {
      const unit = state.mechs.find((m) => `mech:${m.id}` === effect.entityId);
      if (unit) {
        unit.pos = { ...effect.to };
        emit({ type: "monster_displacement", skill, moves: [{ unit: effect.entityId, from: { ...effect.from }, to: { ...effect.to } }] });
      }
    } else {
      const collision = gravityCollision(state, effect);
      if (collision) {
        emit(collision);
        applyConfirmedStatusHit(state, "gravity_collision", collision.target);
      }
    }
  }
  if (skill === "phase_swap") for (const move of moves) {
    if (move.unit === "boss") state.boss.anchor = { ...move.to };
    else {
      const unit = state.mechs.find((m) => `mech:${m.id}` === move.unit);
      if (unit) unit.pos = { ...move.to };
    }
  }
  if (skill === "phase_swap") emit({ type: "monster_displacement", skill, moves });
  ringUnit.resolve(state, intent, ops);
}
var phaseUnit = { declare: (s) => displacementIntent(s, "phase_swap"), project: project3, resolve: executeDisplacement };
var gravityUnit = { declare: (s) => displacementIntent(s, "gravity_well"), project: project3, resolve: executeDisplacement };

// src/unitRegistry.ts
var units = {
  spore_leaper: sporeUnit,
  flux_lancer: ringUnit,
  porous_shaper: corrodeUnit,
  prism_warden: prismUnit,
  swarm_mantle: swarmUnit,
  neural_weaver: neuralUnit,
  phase_stalker: phaseUnit,
  gravity_core: gravityUnit
};
var skills = { spore_leap: sporeUnit, ring_pierce: ringUnit, corrode_cell: corrodeUnit, prism_guard: prismUnit, prism_frost: prismUnit, split_swarm: swarmUnit, neural_link: neuralUnit, phase_swap: phaseUnit, gravity_well: gravityUnit };
function unitForSpecies(id3) {
  return id3 && Object.hasOwn(units, id3) ? units[id3] : void 0;
}
function unitForSkill(id3) {
  return Object.hasOwn(skills, id3) ? skills[id3] : void 0;
}
function resolveRegisteredUnitEffect(state, intent, ops) {
  const handler = unitForSkill(intent.skillId);
  if (!handler) return "unregistered";
  handler.resolve(state, intent, ops);
  return "handled";
}
function projectUnitPure(unit, state, intent) {
  const copy3 = structuredClone({ state, intent });
  unit.project(copy3.state, copy3.intent);
  return copy3.intent;
}

// src/combat.ts
function knockbackFromBoss(anchor, target) {
  const f = footprintCenter(anchor);
  const t = attackerCenter(target);
  return primaryAxis(t.x - f.x, t.y - f.y);
}
function strike(atk, def) {
  return Math.max(1, atk - def);
}
function bossDamageTo(id3, state) {
  return strike(enemyStatsOf(state ?? {}).bossAtk, STATS[id3].def);
}
function raiderDamageTo(id3, state, raiderId) {
  return strike(enemyStatsOf(state ?? {}).raiderAtk + (state && raiderId ? neuralBonus(state, raiderId, true) : 0), STATS[id3].def);
}
function incomingDamage(state, id3, cell4) {
  let total = 0;
  if (state.boss.hp > 0 && state.boss.intent?.skillId !== "split_swarm" && state.boss.intent?.skillId !== "neural_link" && state.boss.intent?.projected.some((c) => eq2(c, cell4))) {
    total += state.boss.intent.skillId === "corrode_cell" ? 1 : bossDamageTo(id3, state);
  }
  if (state.corrode?.fields.some((field) => eq2(field.cell, cell4))) total += 1;
  for (const raider of state.raiders) {
    if (raider.hp > 0 && raider.intent?.projected.some((c) => eq2(c, cell4))) total += raiderDamageTo(id3, state, raider.id);
  }
  return total;
}
function buildingDamage(state) {
  return strike(enemyStatsOf(state ?? {}).bossAtk, BUILDING_DEF);
}
function hurtMech(state, id3, amount) {
  const m = state.mechs.find((x) => x.id === id3);
  if (!m || m.hp <= 0) return;
  m.hp = applyDamage(m.hp, amount);
}
function hurtBoss(state, amount) {
  if (state.boss.hp <= 0) return;
  if (amount > 0 && state.boss.shield?.kind === "prism_guard" && state.boss.shield.hits === 1) {
    delete state.boss.shield;
    emit({ type: "monster_status", actor: "boss", status: "prism_guard", change: "absorbed", remaining: 0 });
    return;
  }
  state.boss.hp = applyDamage(state.boss.hp, amount);
  if (state.boss.hp === 0 && state.boss.intent) {
    state.boss.intent.status = "void";
    state.boss.intent.projected = [];
  }
}
function hurtRaider(raider, amount) {
  if (raider.hp <= 0) return;
  raider.hp = applyDamage(raider.hp, amount);
  if (raider.hp === 0 && raider.intent) {
    raider.intent.status = "void";
    raider.intent.projected = [];
  }
}
function refresh(state) {
  reconcileSwarm(state);
  reconcileNeural(state);
  if (!state.outcome) {
    if (state.mission?.kind === "rescue:v1") {
      if (living(state).length === 0) state.outcome = "defeat_wipe";
    } else if (!enemiesRemain(state) && !(state.waves && state.waves.remaining > 0)) state.outcome = "victory";
    else if (living(state).length === 0) state.outcome = "defeat_wipe";
    else if (stakeBuildings(state).length > 0 && livingStakeBuildings(state).length === 0) state.outcome = "defeat_buildings";
  }
  if (state.outcome) reconcileNeural(state);
  if (state.boss.shield && (state.outcome || state.boss.hp <= 0)) {
    delete state.boss.shield;
    emit({ type: "monster_status", actor: "boss", status: "prism_guard", change: "expired", remaining: 0 });
  }
  if (state.outcome && state.corrode?.fields.length) {
    const fields3 = new Map(state.corrode.fields.map((f) => [f.id, f]));
    const result = endCorrodeTurn(state.corrode, corrodeWorld(state, true), []);
    state.corrode = result.state;
    for (const effect of result.events) if (effect.type === "corrode_expired") {
      const field = fields3.get(effect.fieldId);
      emit({ type: "corrode_field", change: "expired", field, reason: effect.reason });
    }
  }
  if (state.outcome) {
    if (state.boss.intent && (state.boss.intent.skillId === "prism_frost" || Object.values(MONSTER_SKILLS).some((skill) => skill === state.boss.intent.skillId))) {
      state.boss.intent.status = "void";
      state.boss.intent.projected = [];
    }
    state.phase = "finished";
  }
}
function beginEnemyPhase(state, options = {}) {
  for (const unit of state.mechs) {
    if (unit.skillUsed) unit.skillUsed = false;
    else if (unit.cd > 0) unit.cd -= 1;
  }
  if (options.advanceRevision) state.revision += 1;
  state.phase = "resolving_boss";
  refresh(state);
}
function tickCorrode(state) {
  if (!state.corrode || state.outcome) return;
  const units2 = [];
  const actors = /* @__PURE__ */ new Map();
  for (const [i, m] of state.mechs.entries()) {
    const id3 = `m${i}`;
    units2.push({ id: id3, cell: m.pos, hp: m.hp });
    actors.set(id3, { kind: "mech", id: m.id });
  }
  for (const [i, r] of state.raiders.entries()) {
    const id3 = `r${i}`;
    units2.push({ id: id3, cell: r.pos, hp: r.hp });
    actors.set(id3, { kind: "raider", id: r.id });
  }
  for (const [i, cell4] of footprint(state.boss.anchor).entries()) {
    const id3 = `b${i}`;
    units2.push({ id: id3, cell: cell4, hp: state.boss.hp });
    actors.set(id3, { kind: "boss", id: "boss" });
  }
  const fields3 = new Map(state.corrode.fields.map((f) => [f.id, f]));
  const result = endCorrodeTurn(state.corrode, corrodeWorld(state), units2);
  state.corrode = result.state;
  for (const effect of result.events) {
    if (effect.type === "corrode_expired") {
      emit({ type: "corrode_field", change: "expired", field: fields3.get(effect.fieldId), reason: effect.reason });
    } else if (effect.type === "corrode_trigger" && !state.outcome) {
      const actor = actors.get(effect.unitId);
      const target = actor.kind === "boss" ? state.boss : actor.kind === "mech" ? state.mechs.find((m) => m.id === actor.id) : state.raiders.find((r) => r.id === actor.id);
      if (target.hp <= 0) continue;
      const before = target.hp;
      if (actor.kind === "mech") hurtMech(state, actor.id, 1);
      else if (actor.kind === "raider") hurtRaider(target, 1);
      else {
        state.boss.hp = applyDamage(state.boss.hp, 1);
        if (!state.boss.hp && state.boss.intent) {
          state.boss.intent.status = "void";
          state.boss.intent.projected = [];
        }
      }
      emit({
        type: "corrode_tick",
        fieldId: effect.fieldId,
        unit: actor.id,
        damage: before - target.hp,
        effects: [orderedHealthEffect({ kind: actor.kind, id: actor.id, before, after: target.hp })]
      });
      refresh(state);
    }
  }
}
function reproject(state) {
  assertMonsterState(state);
  const intent = state.boss.intent;
  if (!intent || intent.skillId === "skip") return;
  const unit = unitForSkill(intent.skillId);
  if (unit) {
    Object.assign(intent, projectUnitPure(unit, state, intent));
    return;
  }
  const projected = intent.local.map((off) => ({ x: state.boss.anchor.x + off.x, y: state.boss.anchor.y + off.y })).filter(inb);
  intent.projected = projected;
  intent.status = projected.length === 0 ? "void" : "reprojected";
}
function tryTranslateBoss(state, dir) {
  assertMonsterState(state);
  const healthBefore = healthCapture(state);
  if (state.boss.hp <= 0) return false;
  const anchor = state.boss.anchor;
  const dests = footprint(anchor).map((c) => ({ x: c.x + dir.x, y: c.y + dir.y }));
  let wall = false;
  const raiders = /* @__PURE__ */ new Map();
  const mechs = /* @__PURE__ */ new Set();
  for (const nc of dests) {
    if (!inb(nc) || blocksTerrain(state, nc) || shoveWall(state, nc)) {
      wall = true;
      continue;
    }
    if (onFootprint(anchor, nc)) continue;
    const rider = raiderAt(state, nc);
    if (rider) {
      raiders.set(rider.id, rider);
      continue;
    }
    const occ = occupant(state, nc);
    if (occ === "Assault" || occ === "Gunner" || occ === "Support") mechs.add(occ);
  }
  if (wall || raiders.size > 0 || mechs.size > 0) {
    const before = state.boss.hp;
    hurtBoss(state, 2);
    const hitIds = [];
    if (wall) hitIds.push("wall");
    for (const id3 of [...raiders.keys()].sort()) {
      hurtRaider(raiders.get(id3), 2);
      hitIds.push(id3);
    }
    for (const id3 of MECH_IDS) {
      if (!mechs.has(id3)) continue;
      hurtMech(state, id3, 2);
      hitIds.push(id3);
    }
    if (state.ruleset === BUILDING_COLLISION_RULESET) {
      const entered = dests.filter((cell4) => !onFootprint(anchor, cell4));
      for (const effect of projectBuildingCollision(entered, state.buildings, 2)) {
        const building = state.buildings.find((item) => item.id === effect.id);
        building.hp = effect.after;
      }
    }
    emit({ type: "shove", unit: "boss", dir, hit: hitIds.join(","), damage: before - state.boss.hp, ...healthEffectFields(healthBefore, state) });
    refresh(state);
    return false;
  }
  state.boss.anchor = { x: anchor.x + dir.x, y: anchor.y + dir.y };
  reconcileNeural(state);
  reproject(state);
  emit({ type: "shove", unit: "boss", dir, damage: 0 });
  return true;
}
function tryPushMech(state, id3, dir) {
  const healthBefore = healthCapture(state);
  const m = mech(state, id3);
  if (!m) return false;
  const dest = { x: m.pos.x + dir.x, y: m.pos.y + dir.y };
  const before = m.hp;
  if (!inb(dest) || blocksTerrain(state, dest) || shoveWall(state, dest)) {
    hurtMech(state, id3, 2);
    if (state.ruleset === BUILDING_COLLISION_RULESET) {
      for (const effect of projectBuildingCollision([dest], state.buildings, 2)) {
        const building = state.buildings.find((item) => item.id === effect.id);
        building.hp = effect.after;
      }
    }
    emit({ type: "shove", unit: id3, dir, hit: "wall", damage: before - m.hp, ...healthEffectFields(healthBefore, state) });
    refresh(state);
    return false;
  }
  if (state.boss.hp > 0 && onFootprint(state.boss.anchor, dest)) {
    hurtMech(state, id3, 2);
    hurtBoss(state, 2);
    emit({ type: "shove", unit: id3, dir, hit: "boss", damage: before - m.hp, ...healthEffectFields(healthBefore, state) });
    refresh(state);
    return false;
  }
  const rider = raiderAt(state, dest);
  if (rider) {
    hurtMech(state, id3, 2);
    hurtRaider(rider, 2);
    emit({ type: "shove", unit: id3, dir, hit: rider.id, damage: before - m.hp, ...healthEffectFields(healthBefore, state) });
    refresh(state);
    return false;
  }
  const occ = occupant(state, dest);
  if (occ !== "empty") {
    hurtMech(state, id3, 2);
    if (occ === "Assault" || occ === "Gunner" || occ === "Support") hurtMech(state, occ, 2);
    if (occ === "boss") hurtBoss(state, 2);
    emit({ type: "shove", unit: id3, dir, hit: occ, damage: before - m.hp, ...healthEffectFields(healthBefore, state) });
    refresh(state);
    return false;
  }
  m.pos = dest;
  emit({ type: "shove", unit: id3, dir, damage: 0 });
  return true;
}
function meleeTargets(state, pos) {
  const ids2 = [];
  if (state.boss.hp > 0 && adjacentToFootprint(state.boss.anchor, pos)) ids2.push("boss");
  for (const raider of livingRaiders(state)) if (cheb(pos, raider.pos) === 1) ids2.push(raider.id);
  return ids2;
}
function strikeEnemy(state, target, atk) {
  if (target === "boss") hurtBoss(state, strike(atk, BOSS_DEF));
  else {
    const raider = state.raiders.find((r) => r.id === target && r.hp > 0);
    if (raider) hurtRaider(raider, strike(atk, RAIDER_DEF));
  }
}
function enemyHp(state, target) {
  return target === "boss" ? state.boss.hp : state.raiders.find((r) => r.id === target)?.hp ?? 0;
}
function meleeEnemy(state, id3, target, kind) {
  const m = mech(state, id3);
  if (!m) return;
  const from = m.pos;
  executeMeleeEffects(kind, target, {
    strike(bonus) {
      const healthBefore = healthCapture(state);
      const before = enemyHp(state, target);
      strikeEnemy(state, target, STATS[id3].atk + bonus);
      emit({ type: "act", mechId: id3, action: kind, target, damage: before - enemyHp(state, target), ...healthEffectFields(healthBefore, state) });
      refresh(state);
    },
    bossAlive: () => state.boss.hp > 0,
    pushBoss: () => {
      tryTranslateBoss(state, knockbackFromAttacker(from, state.boss.anchor));
    }
  });
}
function shootEnemy(state, id3, target, kind) {
  if (!mech(state, id3)) return;
  const healthBefore = healthCapture(state);
  const before = enemyHp(state, target);
  strikeEnemy(state, target, STATS[id3].atk);
  emit({ type: "act", mechId: id3, action: kind, target, damage: before - enemyHp(state, target), ...healthEffectFields(healthBefore, state) });
  refresh(state);
}
function shotCellCheck(state, from, to, range, ignoreCovers) {
  const distance2 = cheb(from, to);
  if (distance2 < 1) return { status: "same_cell" };
  if (distance2 > range) return { status: "out_of_range" };
  if (from.x !== to.x && from.y !== to.y) return { status: "not_aligned" };
  const cells = [];
  if (from.x === to.x) {
    const [a, b] = from.y < to.y ? [from.y + 1, to.y] : [to.y + 1, from.y];
    for (let y = a; y < b; y += 1) cells.push({ x: from.x, y });
  } else {
    const [a, b] = from.x < to.x ? [from.x + 1, to.x] : [to.x + 1, from.x];
    for (let x = a; x < b; x += 1) cells.push({ x, y: from.y });
  }
  if (from.x > to.x || from.y > to.y) cells.reverse();
  let covers2 = 0;
  for (const cell4 of cells) {
    if (terrainAt(state, cell4) === "mountain") return { status: "blocked_terrain", cell: cell4 };
    const occ = occupant(state, cell4);
    if (occ === "obstacle") return { status: "blocked_obstacle", cell: cell4 };
    if (occ === "cover" || occ === "building" || occ === "rubble") {
      covers2 += 1;
      if (covers2 > ignoreCovers) return { status: "blocked_cover", cell: cell4 };
    } else if (occ !== "empty" && !eq2(cell4, to)) return { status: "blocked_unit", cell: cell4 };
  }
  return { status: "available" };
}
function aimCell(from, cells) {
  let best = null;
  for (const c of cells) {
    if (c.x !== from.x && c.y !== from.y) continue;
    const d = cheb(from, c);
    if (!best || d < best.d) best = { d, c };
  }
  return best?.c ?? null;
}
function shotTargetDiagnostics(state, from, range, ignore) {
  const targets = [];
  if (state.boss.hp > 0) {
    const aim = aimCell(from, footprint(state.boss.anchor));
    targets.push({ id: "boss", targetCell: { ...state.boss.anchor }, check: aim ? shotCellCheck(state, from, aim, range, ignore) : { status: "not_aligned" } });
  }
  for (const raider of livingRaiders(state)) {
    targets.push({ id: raider.id, targetCell: { ...raider.pos }, check: shotCellCheck(state, from, raider.pos, range, ignore) });
  }
  return targets;
}
function shotTargets(state, from, range, ignore) {
  return shotTargetDiagnostics(state, from, range, ignore).filter(({ check }) => check.status === "available").map(({ id: id3 }) => id3);
}
function tagged(kind, ids2) {
  if (ids2.length === 1) return [{ kind }];
  return ids2.map((target) => ({ kind, target }));
}
function legalActions(state, id3) {
  const m = mech(state, id3);
  if (!m) return [{ kind: "skip" }];
  const stats = STATS[id3];
  const out = [{ kind: "skip" }];
  if (stats.melee) {
    const ids2 = meleeTargets(state, m.pos);
    if (ids2.length > 0) {
      out.push(...tagged("melee", ids2));
      if (id3 === "Assault" && m.cd === 0) out.push(...tagged("charge", ids2));
    }
  }
  if (stats.shoot > 0) {
    const shots = shotTargets(state, m.pos, stats.shoot, 0);
    if (shots.length > 0) out.push(...tagged("shoot", shots));
    if (id3 === "Gunner" && m.cd === 0) {
      const pierced = shotTargets(state, m.pos, stats.shoot, 1);
      if (pierced.length > 0) out.push(...tagged("pierce", pierced));
    }
  }
  if (id3 === "Support" && m.cd === 0) {
    for (const ally of living(state)) {
      if (ally.id !== id3 && cheb(m.pos, ally.pos) === 1) out.push({ kind: "repair", target: ally.id });
    }
  }
  return out;
}
function applyAction(state, id3, action) {
  const m = mech(state, id3);
  if (!m) return "mech is not alive";
  const stats = STATS[id3];
  if (action.kind === "skip") return null;
  if (action.kind === "melee" || action.kind === "charge") {
    if (action.kind === "charge" && id3 !== "Assault") return "charge is Assault-only";
    if (action.kind === "charge" && m.cd !== 0) return "skill on cooldown";
    if (!stats.melee) return "this mech has no melee";
    const meleeIds = meleeTargets(state, m.pos);
    const target = action.target ?? (meleeIds.length === 1 ? meleeIds[0] : void 0);
    if (!target || !meleeIds.includes(target)) return "not adjacent to an enemy";
    meleeEnemy(state, id3, target, action.kind);
    if (action.kind === "charge") {
      m.cd = 1;
      m.skillUsed = true;
    }
    return null;
  }
  if (action.kind === "shoot" || action.kind === "pierce") {
    if (action.kind === "pierce" && id3 !== "Gunner") return "pierce is Gunner-only";
    if (action.kind === "pierce" && m.cd !== 0) return "skill on cooldown";
    const ignore = action.kind === "pierce" ? 1 : 0;
    const shots = shotTargets(state, m.pos, stats.shoot, ignore);
    const target = action.target ?? (shots.length === 1 ? shots[0] : void 0);
    if (!target || !shots.includes(target)) return "shot blocked or out of range";
    shootEnemy(state, id3, target, action.kind);
    if (action.kind === "pierce") {
      m.cd = 1;
      m.skillUsed = true;
    }
    return null;
  }
  if (id3 !== "Support") return "repair is Support-only";
  if (m.cd !== 0) return "skill on cooldown";
  const ally = mech(state, action.target);
  if (!ally || cheb(m.pos, ally.pos) !== 1) return "repair target not adjacent";
  const healthBefore = healthCapture(state);
  ally.hp = applyHealing(ally.hp, 4, STATS[action.target].maxHp);
  emit({ type: "act", mechId: id3, action: "repair", target: action.target, damage: 0, ...healthEffectFields(healthBefore, state) });
  m.cd = 1;
  m.skillUsed = true;
  return null;
}
function actionFaultCause(reason, action, start, trial2, shooter) {
  if (reason === "mech is not alive") return "mech_dead";
  if (reason === "skill on cooldown") return "cooldown";
  const enemies = (s) => new Set(["boss", ...s.raiders.map((r) => r.id)].filter((id3) => enemyHp(s, id3) > 0));
  const startAlive = enemies(start);
  const nowAlive = enemies(trial2);
  if (reason === "shot blocked or out of range") {
    if ("target" in action && action.target !== void 0) {
      return startAlive.has(action.target) && !nowAlive.has(action.target) ? "target_gone" : "other";
    }
    if (!shooter) return "other";
    const probe = structuredClone(start);
    const who = probe.mechs.find((m) => m.id === shooter.id);
    if (!who) return "other";
    who.pos = { ...shooter.pos };
    const pierce = action.kind === "pierce" ? 1 : 0;
    return shotTargets(probe, who.pos, STATS[shooter.id].shoot, pierce).some((id3) => !nowAlive.has(id3)) ? "target_gone" : "other";
  }
  if (reason === "not adjacent to an enemy") {
    return "target" in action && action.target !== void 0 && startAlive.has(action.target) && !nowAlive.has(action.target) ? "target_gone" : "not_adjacent";
  }
  if (reason === "repair target not adjacent") return "not_adjacent";
  return "other";
}
function quiet(fn) {
  const outer = swapEventSink(null);
  try {
    return fn();
  } finally {
    swapEventSink(outer);
  }
}
function kindTargets(state, id3, kind) {
  const m = mech(state, id3);
  if (!m) return [];
  if (kind === "melee" || kind === "charge") return meleeTargets(state, m.pos);
  return shotTargets(state, m.pos, STATS[id3].shoot, kind === "pierce" ? 1 : 0);
}
function actionIsLegal(state, id3, action) {
  if (action.kind === "skip") return true;
  const legal = legalActions(state, id3).filter((a) => a.kind === action.kind);
  if (action.kind === "repair") return legal.some((a) => a.kind === "repair" && a.target === action.target);
  const target = action.target;
  if (target === void 0) return legal.some((a) => !("target" in a) || a.target === void 0) || legal.length === 1;
  if (legal.some((a) => "target" in a && a.target === target)) return true;
  if (legal.some((a) => !("target" in a) || a.target === void 0)) return kindTargets(state, id3, action.kind).includes(target);
  return false;
}
function bindActionTarget(state, id3, action) {
  if (action.kind === "skip" || action.kind === "repair" || action.target !== void 0) return action;
  const only = kindTargets(state, id3, action.kind);
  return only.length === 1 ? { kind: action.kind, target: only[0] } : action;
}
function fizzleCause(state, id3, action, reason) {
  if (reason === "mech is not alive") return "mech_dead";
  if (reason === "skill on cooldown") return "cooldown";
  if (action.kind === "repair") return mech(state, action.target) ? "not_adjacent" : "target_gone";
  if (action.kind === "skip") return "other";
  if (action.target !== void 0 && enemyHp(state, action.target) <= 0) return "target_gone";
  if (action.kind === "shoot" || action.kind === "pierce") return "out_of_reach";
  return "not_adjacent";
}
function validateAndApplyPlan(state, plan) {
  assertMonsterState(state);
  if (state.phase !== "player_plan") return { code: "PLAN_PACK_REJECTED", reason: "not player_plan", cause: "other" };
  if (plan.revision !== state.revision) return { code: "STALE_REVISION", reason: "revision mismatch", cause: "other" };
  const alive = living(state).map((m) => m.id);
  const seen = new Set(plan.items.map((i) => i.mechId));
  if (seen.size !== plan.items.length || seen.size !== alive.length || alive.some((id3) => !seen.has(id3))) {
    return { code: "NEED_ALL_OR_CONFIRM", reason: "pack must name every living mech once", cause: "other" };
  }
  const canonical = MECH_IDS.filter((id3) => seen.has(id3));
  const itemOf = (id3) => {
    const index = plan.items.findIndex((i) => i.mechId === id3);
    return { item: plan.items[index], index };
  };
  const fault = (id3, reason, cause) => ({
    code: "PLAN_PACK_REJECTED",
    reason,
    mechId: id3,
    index: itemOf(id3).index,
    cause
  });
  const finals = /* @__PURE__ */ new Map();
  for (const id3 of canonical) {
    const who = mech(state, id3);
    const dest = itemOf(id3).item.moveTo ?? who.pos;
    if (!eq2(dest, who.pos)) {
      const dist = pathDistance(state, who.pos, dest, id3, { alliesPass: true });
      if (dist === null) {
        const occ = occupant(state, dest);
        return occ === "empty" ? fault(id3, "no path within move range", "out_of_reach") : fault(id3, "destination occupied", "occupied");
      }
      if (dist > moveBudget(id3)) return fault(id3, "move exceeds move_range", "out_of_reach");
    }
    finals.set(id3, { ...dest });
  }
  const claimed = [];
  for (const id3 of canonical) {
    const mine = finals.get(id3);
    const clash = claimed.find((other) => eq2(finals.get(other), mine));
    if (clash) {
      const culprit = eq2(mine, mech(state, id3).pos) ? clash : id3;
      return fault(culprit, "destination occupied", "occupied");
    }
    claimed.push(id3);
  }
  const trial2 = structuredClone(state);
  for (const id3 of canonical) {
    const who = mech(trial2, id3);
    const dest = finals.get(id3);
    if (!eq2(dest, who.pos)) {
      emit({ type: "move", mechId: id3, from: { ...who.pos }, to: { ...dest } });
      who.pos = dest;
    }
  }
  const actions = /* @__PURE__ */ new Map();
  for (const id3 of canonical) {
    const action = itemOf(id3).item.action;
    if (!actionIsLegal(trial2, id3, action)) {
      const probe = structuredClone(trial2);
      const err = quiet(() => applyAction(probe, id3, action)) ?? "action not legal";
      return fault(id3, err, actionFaultCause(err, action, state, trial2, { id: id3, pos: { ...mech(trial2, id3).pos } }));
    }
    actions.set(id3, bindActionTarget(trial2, id3, action));
  }
  if (trial2.mission?.kind === "rescue:v1" && living(trial2).some((m) => eq2(m.pos, trial2.mission.target))) {
    trial2.revision += 1;
    trial2.outcome = "victory";
    trial2.phase = "finished";
    Object.assign(state, trial2);
    return { ok: true };
  }
  for (const id3 of canonical) {
    const action = actions.get(id3);
    if (action.kind === "skip") continue;
    const err = applyAction(trial2, id3, action);
    if (err) {
      emit({
        type: "act",
        mechId: id3,
        action: action.kind,
        ...action.target !== void 0 ? { target: action.target } : {},
        damage: 0,
        fizzled: true,
        cause: fizzleCause(trial2, id3, action, err)
      });
    }
  }
  beginEnemyPhase(trial2, { advanceRevision: true });
  Object.assign(state, trial2);
  return { ok: true };
}

// src/enemy.ts
function threat(state, c) {
  const occ = occupant(state, c);
  if (occ === "Assault" || occ === "Gunner" || occ === "Support") return 3;
  if (occ === "building") return 2;
  return 1;
}
function anchorClear(state, anchor) {
  for (const c of footprint(anchor)) {
    if (!inb(c) || water(state, c)) return false;
    if (onFootprint(state.boss.anchor, c)) continue;
    if (occupant(state, c) !== "empty") return false;
  }
  return true;
}
function bossStepCost(state, anchor, dir) {
  const nxt = { x: anchor.x + dir.x, y: anchor.y + dir.y };
  if (!anchorClear(state, nxt)) return null;
  let cost = 0;
  for (const cell4 of footprint(anchor)) {
    const step = stepCost(state, cell4, { x: cell4.x + dir.x, y: cell4.y + dir.y }, "boss");
    if (step === null) return null;
    if (step > cost) cost = step;
  }
  return cost;
}
function objectiveGap(state, anchor) {
  const goals = [];
  for (const b of livingStakeBuildings(state)) goals.push(...b.cells);
  for (const m of state.mechs) if (m.hp > 0) goals.push(m.pos);
  if (goals.length === 0) return 0;
  let best = 99;
  for (const f of footprint(anchor)) {
    for (const g of goals) {
      const d = manh(f, g);
      if (d < best) best = d;
    }
  }
  return best;
}
function stepBossTowardObjectives(state) {
  if (state.boss.hp <= 0) return;
  const start = state.boss.anchor;
  let best = { x: start.x, y: start.y, cost: 0, gap: objectiveGap(state, start) };
  dijkstra(
    start,
    (cur, nxt) => bossStepCost(state, cur, { x: nxt.x - cur.x, y: nxt.y - cur.y }),
    (cur, cost) => {
      const gap = objectiveGap(state, cur);
      if (closerThan(gap, cost, cur, best)) best = { x: cur.x, y: cur.y, cost, gap };
    },
    BOSS_MOVE * MOVE_QUANTUM
  );
  state.boss.anchor = { x: best.x, y: best.y };
}
function closerThan(gap, cost, cur, best) {
  return gap < best.gap || gap === best.gap && cost < best.cost || gap === best.gap && cost === best.cost && (cur.x < best.x || cur.x === best.x && cur.y < best.y);
}
function approachDistance(state, c) {
  let best = 99;
  for (const m of state.mechs) {
    if (m.hp <= 0) continue;
    const d = manh(c, m.pos);
    if (d < best) best = d;
  }
  return best;
}
function cellBefore(a, b) {
  return a.x < b.x || a.x === b.x && a.y < b.y;
}
function pickSmash(state) {
  let best = null;
  for (const c of adjacentCells(state.boss.anchor)) {
    if (isObstacle(state, c)) continue;
    const t = threat(state, c);
    const d = approachDistance(state, c);
    if (!best || t > best.t || t === best.t && (d < best.d || d === best.d && cellBefore(c, best.c))) best = { t, d, c };
  }
  return best?.c ?? null;
}
function pickSweep(state) {
  const cells = adjacentCells(state.boss.anchor).filter((c) => !isObstacle(state, c));
  let best = null;
  for (let i = 0; i < cells.length; i += 1) {
    for (let j = i + 1; j < cells.length; j += 1) {
      const a = cells[i];
      const b = cells[j];
      if (manh(a, b) > 2) continue;
      const ta = threat(state, a);
      const tb = threat(state, b);
      const sum = ta + tb;
      const mx = Math.max(ta, tb);
      const near = approachDistance(state, a) + approachDistance(state, b);
      const [c0, c1] = a.x < b.x || a.x === b.x && a.y <= b.y ? [a, b] : [b, a];
      const headTied = best !== null && c0.x === best.a.x && c0.y === best.a.y;
      const better = !best || sum > best.sum || sum === best.sum && mx > best.mx || sum === best.sum && mx === best.mx && near < best.near || sum === best.sum && mx === best.mx && near === best.near && (cellBefore(c0, best.a) || headTied && cellBefore(c1, best.b));
      if (better) best = { sum, mx, near, a: c0, b: c1 };
    }
  }
  return best ? [best.a, best.b] : null;
}
function smashIntent(state, cell4) {
  if (!cell4) return { skillId: "skip", local: [], projected: [], cdSweep: state.boss.cdSweep, status: "planned" };
  const local = [{ x: cell4.x - state.boss.anchor.x, y: cell4.y - state.boss.anchor.y }];
  return { skillId: "smash", local, projected: inb(cell4) ? [cell4] : [], cdSweep: state.boss.cdSweep, status: inb(cell4) ? "planned" : "void" };
}
function nearestBuilding(state, from) {
  let best = null;
  let bestD = 99;
  for (const building of livingStakeBuildings(state)) {
    const d = gapTo(from, building.cells);
    if (!best || d < bestD || d === bestD && building.id < best.id) {
      best = building;
      bestD = d;
    }
  }
  return best;
}
function gapTo(from, goals) {
  if (goals.length === 0) return 0;
  let best = 99;
  for (const cell4 of from) {
    for (const goal of goals) {
      const d = manh(cell4, goal);
      if (d < best) best = d;
    }
  }
  return best;
}
function raiderGoals(state) {
  const bossGoal = state.boss.hp > 0 ? nearestBuilding(state, footprint(state.boss.anchor)) : null;
  const pool = livingStakeBuildings(state).filter((b) => b.id !== bossGoal?.id);
  const left = [...pool.length > 0 ? pool : livingStakeBuildings(state)];
  const goals = /* @__PURE__ */ new Map();
  const rescueInterceptors = state.mission?.kind === "rescue:v1" && living(state).length > 0;
  const raiders = [...livingRaiders(state)].filter((raider) => !rescueInterceptors || raider.role !== "interceptor").sort((a, b) => a.id < b.id ? -1 : 1);
  for (const raider of raiders) {
    let best = null;
    let bestD = 99;
    for (const building of left) {
      const d = gapTo([raider.pos], building.cells);
      if (!best || d < bestD || d === bestD && building.id < best.id) {
        best = building;
        bestD = d;
      }
    }
    if (best) {
      goals.set(raider.id, best.cells.map((c) => ({ ...c })));
      const index = left.findIndex((b) => b.id === best?.id);
      if (index >= 0) left.splice(index, 1);
    } else {
      goals.set(raider.id, living(state).map((m) => ({ ...m.pos })));
    }
  }
  return goals;
}
function adjacentToUnit(pos) {
  const out = [];
  for (let y = pos.y - 1; y <= pos.y + 1; y += 1) {
    for (let x = pos.x - 1; x <= pos.x + 1; x += 1) {
      const cell4 = { x, y };
      if (inb(cell4) && !eq2(cell4, pos)) out.push(cell4);
    }
  }
  return out;
}
function stepRaider(state, raider, goals) {
  const start = raider.pos;
  let best = { x: start.x, y: start.y, cost: 0, gap: gapTo([start], goals) };
  dijkstra(
    start,
    (cur, nxt) => {
      if (!inb(nxt)) return null;
      const occ = occupant(state, nxt);
      if (occ !== "empty" && !eq2(nxt, raider.pos)) return null;
      return stepCost(state, cur, nxt, "raider");
    },
    (cur, cost) => {
      const gap = gapTo([cur], goals);
      if (closerThan(gap, cost, cur, best)) best = { x: cur.x, y: cur.y, cost, gap };
    },
    RAIDER_MOVE * MOVE_QUANTUM
  );
  raider.pos = { x: best.x, y: best.y };
}
function planRaiders(state) {
  const goals = raiderGoals(state);
  for (const raider of livingRaiders(state)) {
    const pursuit = state.mission?.kind === "rescue:v1" && raider.role === "interceptor" ? living(state).map((m) => ({ ...m.pos })) : [];
    stepRaider(state, raider, pursuit.length ? pursuit : goals.get(raider.id) ?? []);
    reconcileNeural(state);
    const cell4 = pickSmashCells(state, adjacentToUnit(raider.pos));
    raider.intent = cell4 ? { skillId: "smash", local: [{ x: cell4.x - raider.pos.x, y: cell4.y - raider.pos.y }], projected: [cell4], cdSweep: 0, status: "planned" } : { skillId: "skip", local: [], projected: [], cdSweep: 0, status: "planned" };
  }
}
function pickSmashCells(state, cells) {
  let best = null;
  for (const c of cells) {
    if (isObstacle(state, c)) continue;
    const t = threat(state, c);
    const d = approachDistance(state, c);
    if (!best || t > best.t || t === best.t && (d < best.d || d === best.d && cellBefore(c, best.c))) best = { t, d, c };
  }
  return best?.c ?? null;
}
function scriptedEnemyPrepare(state) {
  assertMonsterState(state);
  const skip = { skillId: "skip", local: [], projected: [], cdSweep: state.boss.cdSweep, status: "void" };
  if (state.phase !== "enemy_prepare") return skip;
  if (!enemiesRemain(state)) {
    if (spawnNextWave(state)) {
    } else {
      refresh(state);
      if (!state.outcome && state.mission?.kind === "rescue:v1") {
        state.phase = "player_plan";
        state.revision += 1;
      }
      return skip;
    }
  }
  let intent = skip;
  if (state.boss.hp > 0) {
    if (state.monsterContent?.speciesId !== "swarm_mantle" && state.monsterContent?.speciesId !== "neural_weaver" && unitForSpecies(state.monsterContent?.speciesId)) intent = unitForSpecies(state.monsterContent?.speciesId).declare(state, objectiveGap);
    else if (state.monsterContent?.speciesId === "swarm_mantle" || state.monsterContent?.speciesId === "neural_weaver") intent = skip;
    else if (state.monsterContent) throw new Error("unsupported_monster_content");
    else {
      if (state.script === "raid_ssw" || state.script === "siege") stepBossTowardObjectives(state);
      if (state.script === "stationary_smash") intent = smashIntent(state, pickSmash(state));
      else {
        const step = state.boss.cadence % 3;
        const wantSweep = step === 2;
        if (wantSweep && state.boss.cdSweep === 0) {
          const pair = pickSweep(state);
          if (pair) {
            const local = pair.map((c) => ({ x: c.x - state.boss.anchor.x, y: c.y - state.boss.anchor.y }));
            intent = { skillId: "sweep", local, projected: pair.filter(inb), cdSweep: state.boss.cdSweep, status: "planned" };
          } else intent = smashIntent(state, pickSmash(state));
        } else intent = smashIntent(state, pickSmash(state));
        state.boss.cadence = (step + 1) % 3;
      }
    }
  }
  state.boss.intent = intent;
  planRaiders(state);
  if (state.boss.hp > 0 && state.monsterContent?.speciesId === "swarm_mantle") {
    intent = unitForSpecies("swarm_mantle").declare(state, objectiveGap);
    state.boss.intent = intent;
  }
  if (state.boss.hp > 0 && state.monsterContent?.speciesId === "neural_weaver") {
    intent = unitForSpecies("neural_weaver").declare(state, objectiveGap);
    state.boss.intent = intent;
  }
  state.phase = "player_plan";
  state.revision += 1;
  return intent;
}
function resolveRaider(state, raider) {
  if (raider.hp <= 0) return;
  const intent = raider.intent;
  if (!intent || intent.skillId === "skip" || intent.status === "void") {
    raider.intent = null;
    return;
  }
  const struck = /* @__PURE__ */ new Set();
  const ev = { type: "enemy", actor: raider.id, skill: intent.skillId, cells: intent.projected.map((c) => ({ ...c })), damage: 0 };
  emit(ev);
  for (const cell4 of intent.projected) {
    const occ = occupant(state, cell4);
    if (occ === "building") {
      const hit = livingBuildingAt(state, cell4);
      if (hit && !struck.has(hit.id)) {
        struck.add(hit.id);
        const before = hit.hp;
        hit.hp = applyDamage(hit.hp, strike(enemyStatsOf(state).raiderAtk + neuralBonus(state, raider.id), BUILDING_DEF));
        ev.damage += before - hit.hp;
        if (hit.hp !== before) (ev.effects ??= []).push(orderedHealthEffect({ kind: "building", id: hit.id, before, after: hit.hp }));
        refresh(state);
      }
      continue;
    }
    if (occ === "Assault" || occ === "Gunner" || occ === "Support") {
      const before = state.mechs.find((x) => x.id === occ).hp;
      hurtMech(state, occ, strike(enemyStatsOf(state).raiderAtk + neuralBonus(state, raider.id), STATS[occ].def));
      const after = state.mechs.find((x) => x.id === occ).hp;
      ev.damage += before - after;
      if (after !== before) (ev.effects ??= []).push(orderedHealthEffect({ kind: "mech", id: occ, before, after }));
      refresh(state);
    }
  }
  raider.intent = null;
}
function bossExecute(state, traceActor) {
  assertMonsterState(state);
  if (state.outcome) {
    refresh(state);
    return;
  }
  if (state.boss.hp <= 0) {
    const bossBefore2 = traceActor ? structuredClone(state) : null;
    reconcileNeural(state);
    if (state.boss.intent && (state.boss.intent.skillId === "prism_frost" || Object.values(MONSTER_SKILLS).some((skill2) => skill2 === state.boss.intent.skillId))) {
      state.boss.intent.status = "void";
      state.boss.intent.projected = [];
      state.boss.intent = null;
    }
    if (bossBefore2) traceActor({ actor: "boss", before: bossBefore2, after: structuredClone(state) });
    for (const raider of [...state.raiders]) {
      if (state.outcome) break;
      const before = traceActor ? structuredClone(state) : null;
      resolveRaider(state, raider);
      if (before) traceActor({ actor: raider.id, before, after: structuredClone(state) });
    }
    refresh(state);
    tickCorrode(state);
    if (!state.outcome) {
      state.turn += 1;
      if (state.swarm || state.neural) refresh(state);
      if (state.outcome) return;
      if (state.turn > MAX_TURNS) {
        state.outcome = "defeat_timeout";
        state.phase = "finished";
        if (state.boss.shield || state.corrode || state.neural) refresh(state);
      } else {
        state.phase = "enemy_prepare";
        state.revision += 1;
      }
    }
    return;
  }
  const bossBefore = traceActor ? structuredClone(state) : null;
  const intent = state.boss.intent;
  const skill = intent?.skillId ?? "skip";
  if (skill === "spore_leap" && !state.monsterContent) throw new Error("unsupported_monster_content");
  reproject(state);
  const cells = state.boss.intent?.projected ?? [];
  let any = false;
  const struckBuildings = /* @__PURE__ */ new Set();
  const handled = intent && resolveRegisteredUnitEffect(state, intent, { hurtMech, hurtRaider, strike, refresh }) === "handled";
  if (!handled && intent && skill !== "skip" && intent.status !== "void") {
    const ev = { type: "enemy", actor: "boss", skill, cells: cells.map((c) => ({ ...c })), damage: 0 };
    emit(ev);
    for (const c of cells) {
      const occ = occupant(state, c);
      if (occ === "building") {
        const hit = livingBuildingAt(state, c);
        if (hit && !struckBuildings.has(hit.id)) {
          struckBuildings.add(hit.id);
          const before2 = hit.hp;
          hit.hp = applyDamage(hit.hp, strike(enemyStatsOf(state).bossAtk, BUILDING_DEF));
          ev.damage += before2 - hit.hp;
          if (hit.hp !== before2) (ev.effects ??= []).push(orderedHealthEffect({ kind: "building", id: hit.id, before: before2, after: hit.hp }));
          any = true;
          refresh(state);
        }
        continue;
      }
      if (occ === "empty" || occ === "obstacle" || occ === "cover" || occ === "boss" || occ === "rubble" || occ === "raider") continue;
      const target = mech(state, occ);
      if (!target) continue;
      const before = target.hp;
      hurtMech(state, occ, strike(enemyStatsOf(state).bossAtk, STATS[occ].def));
      const after = target.hp;
      ev.damage += before - after;
      if (after !== before) (ev.effects ??= []).push(orderedHealthEffect({ kind: "mech", id: occ, before, after }));
      refresh(state);
      if (skill === "smash" && mech(state, occ)) tryPushMech(state, occ, knockbackFromBoss(state.boss.anchor, target.pos));
      any = true;
    }
  }
  if (skill === "sweep") state.boss.cdSweep = 1;
  else if (state.boss.cdSweep > 0) state.boss.cdSweep -= 1;
  if (skill !== "spore_leap" && skill !== "ring_pierce" && skill !== "prism_guard" && skill !== "prism_frost" && skill !== "corrode_cell" && skill !== "phase_swap" && skill !== "gravity_well" && skill !== "split_swarm" && skill !== "neural_link" && !any && state.boss.intent) state.boss.intent.status = "void";
  state.boss.intent = null;
  if (bossBefore) traceActor({ actor: "boss", before: bossBefore, after: structuredClone(state) });
  for (const raider of [...state.raiders]) {
    if (state.outcome) break;
    const before = traceActor ? structuredClone(state) : null;
    resolveRaider(state, raider);
    if (before) traceActor({ actor: raider.id, before, after: structuredClone(state) });
  }
  refresh(state);
  tickCorrode(state);
  if (!state.outcome) {
    state.turn += 1;
    if (state.swarm || state.neural) refresh(state);
    if (state.outcome) return;
    if (state.turn > MAX_TURNS) {
      state.outcome = "defeat_timeout";
      state.phase = "finished";
      if (state.boss.shield || state.corrode || state.neural) refresh(state);
    } else {
      state.phase = "enemy_prepare";
      state.revision += 1;
    }
  }
}
function setScriptCounters(state, cadence, cdSweep) {
  state.boss.cadence = cadence % 3;
  state.boss.cdSweep = cdSweep;
}

// src/enemy/planner.ts
function skipIntent(state) {
  return { skillId: "skip", local: [], projected: [], cdSweep: state.boss.cdSweep, status: "void" };
}
var scriptedEnemyPlanner = {
  policy: "scripted:v1",
  plan(state) {
    assertMonsterState(state);
    const next = structuredClone(state);
    const outer = state.neural ? swapEventSink(null) : null;
    try {
      scriptedEnemyPrepare(next);
    } finally {
      if (state.neural) swapEventSink(outer);
    }
    return {
      policy: "scripted:v1",
      revision: state.revision,
      boss: {
        anchor: { ...next.boss.anchor },
        cadence: next.boss.cadence,
        cdSweep: next.boss.cdSweep,
        intent: structuredClone(next.boss.intent)
      },
      raiders: next.raiders.map((raider) => ({
        id: raider.id,
        pos: { ...raider.pos },
        intent: structuredClone(raider.intent)
      })),
      next: {
        phase: next.phase,
        revision: next.revision,
        outcome: next.outcome
      }
    };
  }
};
function plainNeuralPlan(value) {
  const seen = /* @__PURE__ */ new Set();
  let nodes = 0;
  const visit = (v, depth) => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return true;
    if (typeof v === "number") return Number.isFinite(v);
    if (typeof v !== "object" || depth > 16 || ++nodes > 2048 || seen.has(v)) return false;
    seen.add(v);
    const array = Array.isArray(v), proto = Object.getPrototypeOf(v);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return false;
    const keys = Reflect.ownKeys(v);
    if (keys.length > 1025 || keys.some((k) => typeof k !== "string")) return false;
    if (array && (v.length > 1024 || keys.length !== v.length + 1)) return false;
    for (const key2 of keys) {
      if (array && key2 === "length") continue;
      const d = Object.getOwnPropertyDescriptor(v, key2);
      if (!d?.enumerable || !("value" in d) || !visit(d.value, depth + 1)) return false;
    }
    return true;
  };
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}
function applyEnemyPlan(state, plan) {
  assertMonsterState(state);
  if (state.monsterContent?.speciesId === "neural_weaver" && !plainNeuralPlan(plan)) return false;
  if (state.monsterContent?.speciesId !== "neural_weaver") assertMonsterState(state, plan.boss.intent);
  if (state.phase !== "enemy_prepare" || state.revision !== plan.revision) return false;
  if (state.monsterContent?.speciesId === "swarm_mantle" || state.monsterContent?.speciesId === "neural_weaver") {
    const expected = scriptedEnemyPlanner.plan(state);
    if (JSON.stringify(plan) !== JSON.stringify(expected)) return false;
  }
  if (state.monsterContent?.speciesId === "swarm_mantle" && state.boss.hp > 0 && (!eq2(state.boss.anchor, plan.boss.anchor) || !plan.boss.intent || plan.boss.intent.skillId !== "split_swarm" || !validSwarmBinding(state, plan.boss.intent) || !eq2(plan.boss.intent.swarmOrigin, plan.boss.anchor))) return false;
  if (state.raiders.length !== plan.raiders.length) return false;
  for (let index = 0; index < state.raiders.length; index += 1) {
    if (state.raiders[index]?.id !== plan.raiders[index]?.id) return false;
  }
  state.boss.anchor = { ...plan.boss.anchor };
  state.boss.cadence = plan.boss.cadence;
  state.boss.cdSweep = plan.boss.cdSweep;
  state.boss.intent = structuredClone(plan.boss.intent);
  for (let index = 0; index < state.raiders.length; index += 1) {
    const raider = state.raiders[index];
    const planned = plan.raiders[index];
    raider.pos = { ...planned.pos };
    reconcileNeural(state);
    raider.intent = structuredClone(planned.intent);
  }
  if (state.neural && state.boss.intent?.skillId === "neural_link" && state.boss.intent.swarm) {
    state.neural.pending = structuredClone(state.boss.intent.swarm);
  }
  state.phase = plan.next.phase;
  state.revision = plan.next.revision;
  state.outcome = plan.next.outcome;
  if (state.neural) {
    reconcileNeural(state);
    assertMonsterState(state);
  }
  return true;
}
function prepareEnemy(state, planner = scriptedEnemyPlanner) {
  assertMonsterState(state);
  if (state.phase !== "enemy_prepare") return skipIntent(state);
  const isNeural = state.monsterContent?.speciesId === "neural_weaver";
  if (!enemiesRemain(state) && state.waves && state.waves.remaining > 0) spawnNextWave(state);
  const outer = swapEventSink(null);
  let plan;
  try {
    plan = planner.plan(isNeural ? structuredClone(state) : state);
  } finally {
    swapEventSink(outer);
  }
  if (!applyEnemyPlan(state, plan)) throw new Error("Enemy plan rejected");
  return state.boss.intent ?? skipIntent(state);
}
function bossPrepare(state) {
  return prepareEnemy(state);
}

// src/deployment.ts
var cellIsValid = (c) => Boolean(c && Number.isInteger(c.x) && Number.isInteger(c.y) && inb(c));
function rearDeployZone(firstRow = BOARD - 2) {
  const cells = [];
  for (let y = firstRow; y < BOARD; y++) for (let x = 0; x < BOARD; x++) cells.push({ x, y });
  return cells;
}
function deploymentCellFault(state, cell4) {
  if (!cellIsValid(cell4)) return { code: "invalid_cell" };
  if (!state.deployment?.zone.some((c) => key(c) === key(cell4))) return { code: "outside_zone" };
  if (noSpawn(state, cell4)) return { code: "terrain" };
  if (state.assaultTerrainSafety?.unsafeCells.some((c) => key(c) === key(cell4))) return { code: "unsafe" };
  if (state.deployment.reservedCells.some((c) => key(c) === key(cell4))) return { code: "reserved" };
  if ([
    ...state.covers,
    ...state.obstacles ?? [],
    ...state.buildings.flatMap((b) => b.cells),
    ...state.boss.hp > 0 ? footprint(state.boss.anchor) : [],
    ...state.raiders.filter((r) => r.hp > 0).map((r) => r.pos)
  ].some((c) => key(c) === key(cell4))) return { code: "occupied" };
  return null;
}
function deployableCells(state) {
  return (state.deployment?.zone ?? []).filter((c) => !deploymentCellFault(state, c)).map((c) => ({ ...c }));
}
function validateDeployPlan(state, plan) {
  const fail3 = (code, mechId) => ({ ok: false, fault: { code, ...mechId ? { mechId } : {} } });
  if (state.phase !== "deployment" || state.outcome || !state.deployment) return fail3("phase");
  if (!plan || !Number.isInteger(plan.revision) || plan.revision !== state.revision) return fail3("revision");
  if (deployableCells(state).length < MECH_IDS.length) return fail3("insufficient_space");
  if (!Array.isArray(plan.placements) || plan.placements.length !== MECH_IDS.length || state.mechs.length !== MECH_IDS.length) return fail3("incomplete");
  const ids2 = /* @__PURE__ */ new Set();
  const cells = /* @__PURE__ */ new Set();
  for (const p of plan.placements) {
    if (!p || !MECH_IDS.includes(p.mechId) || !state.mechs.some((m) => m.id === p.mechId)) return fail3("incomplete");
    if (ids2.has(p.mechId)) return fail3("duplicate_mech", p.mechId);
    ids2.add(p.mechId);
    const fault = deploymentCellFault(state, p.pos);
    if (fault) return { ok: false, fault: { ...fault, mechId: p.mechId } };
    if (cells.has(key(p.pos))) return fail3("duplicate_cell", p.mechId);
    cells.add(key(p.pos));
  }
  if (state.mission?.kind === "rescue:v1") {
    const opening = structuredClone(state);
    for (const placement of plan.placements) opening.mechs.find((m) => m.id === placement.mechId).pos = { ...placement.pos };
    opening.phase = "enemy_prepare";
    bossPrepare(opening);
    if (opening.outcome || String(opening.phase) !== "player_plan" || !rescueReachable(opening, state.mission.target)) return fail3("rescue_unreachable");
  }
  return { ok: true };
}
function applyDeployPlan(state, plan) {
  const validation = validateDeployPlan(state, plan);
  if (!validation.ok) return validation;
  const next = structuredClone(state);
  for (const placement of plan.placements) next.mechs.find((m) => m.id === placement.mechId).pos = { ...placement.pos };
  next.phase = "enemy_prepare";
  bossPrepare(next);
  delete next.deployment;
  next.revision = state.revision + 1;
  return { ok: true, state: next, log: [] };
}

// src/execution/enemyPhase.ts
function resolveEnemyPhase(state, options = {}) {
  const hpBefore = Object.fromEntries(state.mechs.map((mech2) => [mech2.id, mech2.hp]));
  if (state.phase === "resolving_boss") bossExecute(state, options.onActor);
  options.afterBoss?.();
  const afterEnemy = options.capturePresentation ? presentationSnapshot(state) : null;
  const hits = Object.fromEntries(MECH_IDS.map((id3) => [
    id3,
    Math.max(0, (hpBefore[id3] ?? 0) - (state.mechs.find((mech2) => mech2.id === id3)?.hp ?? 0))
  ]));
  options.afterEnemy?.(afterEnemy, hits);
  if (state.phase === "enemy_prepare") prepareEnemy(state, options.planner ?? scriptedEnemyPlanner);
  const afterPrepare = options.capturePresentation ? presentationSnapshot(state) : null;
  options.afterPrepare?.(afterPrepare);
  return { hits, afterEnemy, afterPrepare };
}

// src/rules.ts
function flatSpawnSpread(heights) {
  if (heights.length === 0) return 0;
  let lo = heights[0] ?? 0;
  let hi = lo;
  for (const h of heights) {
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  return hi - lo;
}
function standardDeploy() {
  return {
    mechs: [
      { id: "Assault", pos: { x: 2, y: 9 } },
      { id: "Gunner", pos: { x: 5, y: 9 } },
      { id: "Support", pos: { x: 8, y: 9 } }
    ],
    boss: { x: 4, y: 0 }
  };
}
function copyTerrain(grid) {
  const out = [];
  for (let y = 0; y < BOARD; y += 1) {
    const row = [];
    for (let x = 0; x < BOARD; x += 1) {
      const cell4 = grid?.[y]?.[x];
      row.push(cell4 === "water" || cell4 === "mountain" || cell4 === "road" ? cell4 : "land");
    }
    out.push(row);
  }
  return out;
}
function copyHeights(grid) {
  const out = [];
  for (let y = 0; y < BOARD; y += 1) {
    const row = [];
    for (let x = 0; x < BOARD; x += 1) {
      const height = grid?.[y]?.[x];
      row.push(typeof height === "number" && Number.isFinite(height) ? height : 0);
    }
    out.push(row);
  }
  return out;
}
function createMatch(opts) {
  if (opts.ruleset !== void 0 && opts.ruleset !== "mecha-v1.4" && opts.ruleset !== "mecha-v1.5") throw new Error("unsupported_ruleset");
  assertMonsterContent(opts);
  if (opts.raiders?.some((raider) => "summon" in raider)) throw new Error("unsupported_swarm_state");
  if (opts.monsterContent?.speciesId === "swarm_mantle" && opts.raiders?.some((r) => r.id.startsWith("swarm:") || r.id === "boss" || MECH_IDS.some((id3) => r.id === `mech:${id3}`))) throw new Error("unsupported_swarm_state");
  const deploy = standardDeploy();
  const placed = opts.mechs ?? deploy.mechs;
  const siege = opts.script === "siege";
  const enemy = ENEMY_STATS[opts.difficulty ?? "normal"];
  const state = {
    ruleset: opts.ruleset ?? GDD_RULESET,
    preset: opts.preset,
    script: opts.script,
    ...opts.difficulty ? { difficulty: opts.difficulty } : {},
    ...opts.monsterContent ? { monsterContent: { speciesId: opts.monsterContent.speciesId, contentVersion: 1 } } : {},
    ...opts.monsterContent?.speciesId === "neural_weaver" ? { neural: { version: 1, nextLinkId: 0, links: [], resolvedActions: [], pending: null, journal: [] } } : {},
    ...opts.monsterContent?.speciesId === "swarm_mantle" ? { swarm: { version: 1, nextSpawnId: 0, resolvedActions: [] } } : {},
    ...opts.monsterContent?.speciesId === "porous_shaper" ? { corrode: createCorrodeState(BOARD, BOARD, 1) } : {},
    covers: (opts.covers ?? (siege ? [] : COVERS[opts.preset])).map((c) => ({ ...c })),
    obstacles: (opts.obstacles ?? []).map((c) => ({ ...c })),
    terrain: copyTerrain(opts.terrain),
    heights: copyHeights(opts.heights),
    ...opts.assaultTerrainSafety ? { assaultTerrainSafety: structuredClone(opts.assaultTerrainSafety) } : {},
    buildings: (opts.buildings ?? (siege ? SIEGE_BUILDINGS : [])).map((b) => ({
      id: b.id,
      cells: b.cells.map((c) => ({ ...c })),
      hp: b.hp ?? BUILDING_HP,
      maxHp: b.hp ?? BUILDING_HP
    })),
    stake: opts.stake ?? "all",
    ...opts.waves ? { waves: {
      version: 1,
      total: opts.waves.count,
      remaining: opts.waves.count,
      spawned: 0,
      raidersPerWave: Math.max(1, opts.waves.raidersPerWave ?? 2),
      spawns: opts.waves.spawns.map((cell4) => ({ ...cell4 }))
    } } : {},
    raiders: (opts.raiders ?? (siege ? SIEGE_RAIDERS : [])).map((r) => ({
      id: r.id,
      pos: { ...r.pos },
      hp: r.hp ?? enemy.raiderHp,
      intent: null
    })),
    mechs: placed.map((m) => ({ id: m.id, pos: { ...m.pos }, hp: STATS[m.id].maxHp, cd: 0, skillUsed: false })),
    boss: { anchor: { ...opts.boss ?? deploy.boss }, hp: enemy.bossHp, cdSweep: 0, cadence: 0, intent: null },
    turn: 1,
    phase: opts.deployment ? "deployment" : "enemy_prepare",
    ...opts.deployment ? { deployment: { zone: (opts.deployZone ?? rearDeployZone()).map((c) => ({ ...c })), reservedCells: (opts.reservedDeployCells ?? []).map((c) => ({ ...c })) } } : {},
    revision: 0,
    outcome: null
  };
  if (siege && state.raiders.length > 0 && (!opts.raiders || opts.difficulty)) {
    state.raiders = state.raiders.slice(0, enemy.raiderCount);
    const sources = state.raiders.map((raider) => raider.pos);
    const occupied = /* @__PURE__ */ new Set();
    for (const cell4 of [...state.covers, ...state.obstacles ?? [], ...footprint(state.boss.anchor)]) occupied.add(key(cell4));
    for (const building of state.buildings) for (const cell4 of building.cells) occupied.add(key(cell4));
    for (const unit of [...state.mechs, ...state.raiders]) occupied.add(key(unit.pos));
    const cells = [];
    for (let y = 0; y < BOARD; y += 1) for (let x = 0; x < BOARD; x += 1) cells.push({ x, y });
    cells.sort((a, b) => {
      const distance2 = (cell4) => Math.min(...sources.map((source) => Math.abs(source.x - cell4.x) + Math.abs(source.y - cell4.y)));
      return distance2(a) - distance2(b) || a.y - b.y || a.x - b.x;
    });
    for (const cell4 of cells) {
      if (state.raiders.length >= enemy.raiderCount) break;
      if (occupied.has(key(cell4)) || noSpawn(state, cell4)) continue;
      state.raiders.push({ id: `raider-extra-${state.raiders.length}`, pos: cell4, hp: enemy.raiderHp, intent: null });
      occupied.add(key(cell4));
    }
  }
  if (opts.mission !== void 0) {
    if (opts.mission !== "rescue:v1") throw new Error("rescue_unavailable");
    state.mission = { kind: "rescue:v1", target: { x: 0, y: 0 } };
    const roster = [...state.raiders].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    roster.forEach((raider, index) => {
      raider.role = index % 2 === 0 ? "siege" : "interceptor";
    });
    const opening = structuredClone(state);
    const zone = opening.deployment?.zone ?? [];
    if (opening.deployment) {
      const cells = deployableCells(opening).filter((cell4, i, all) => all.findIndex((other) => key(other) === key(cell4)) === i);
      if (opening.mechs.length !== MECH_IDS.length || new Set(opening.mechs.map((m) => m.id)).size !== MECH_IDS.length || cells.length < MECH_IDS.length) throw new Error("rescue_unavailable");
      opening.mechs.forEach((m, i) => {
        m.pos = { ...cells[i] };
      });
      opening.phase = "enemy_prepare";
    }
    prepareEnemy(opening);
    if (opening.outcome || opening.phase !== "player_plan") throw new Error("rescue_unavailable");
    state.mission.target = selectRescueTarget(opening, zone);
  }
  if (state.neural) {
    assertMonsterState(state);
    reconcileNeural(state);
  }
  return state;
}
function spawnsAreOpenGround(state) {
  const blocked2 = /* @__PURE__ */ new Set();
  for (const c of state.covers) blocked2.add(key(c));
  for (const c of state.obstacles ?? []) blocked2.add(key(c));
  for (const b of state.buildings) for (const c of b.cells) blocked2.add(key(c));
  const seen = /* @__PURE__ */ new Set();
  const open = (cell4) => {
    const id3 = key(cell4);
    if (!inb(cell4) || noSpawn(state, cell4) || blocked2.has(id3) || seen.has(id3)) return false;
    seen.add(id3);
    return true;
  };
  for (const m of state.mechs) if (!open(m.pos)) return false;
  for (const c of footprint(state.boss.anchor)) if (!open(c)) return false;
  for (const raider of state.raiders) if (!open(raider.pos)) return false;
  return true;
}
function runTurn(state, plan, capturePresentation = false, enemyPlanner = scriptedEnemyPlanner) {
  assertMonsterState(state);
  const next = structuredClone(state);
  const before = capturePresentation ? presentationSnapshot(state) : null;
  const log = [];
  const outer = swapEventSink(log);
  try {
    const applied = validateAndApplyPlan(next, plan);
    if (!("ok" in applied)) return { ok: false, fault: applied };
    const afterMovement = before ? movementSnapshot(before, log) : null;
    const afterPlayer = capturePresentation ? presentationSnapshot(next) : null;
    let monsterProjection = null;
    if (capturePresentation && !next.outcome && next.phase === "resolving_boss" && next.boss.intent && ["corrode_cell", "phase_swap", "gravity_well", "split_swarm", "neural_link"].includes(next.boss.intent.skillId)) {
      const projectionState = structuredClone(next);
      reproject(projectionState);
      monsterProjection = projectionState.boss.intent;
    }
    let announced = false;
    const noteOutcome = () => {
      if (next.outcome && !announced) {
        announced = true;
        emit({ type: "outcome", outcome: next.outcome });
      }
    };
    noteOutcome();
    const enemyPhase = resolveEnemyPhase(next, {
      planner: enemyPlanner,
      capturePresentation,
      afterEnemy: noteOutcome,
      afterPrepare: noteOutcome
    });
    const { hits, afterEnemy, afterPrepare } = enemyPhase;
    const presentationStages = before && afterMovement && afterPlayer && afterEnemy && afterPrepare ? {
      before,
      afterMovement,
      afterPlayer,
      afterEnemy,
      afterPrepare,
      ...next.neural ? { neuralLogIndices: log.flatMap((event, index) => event.type === "neural_event" ? [index] : []) } : {}
    } : null;
    return { ok: true, state: next, log, hits, afterPlayer, presentationStages, monsterProjection };
  } finally {
    swapEventSink(outer);
  }
}
function playTurn(state, plan, enemyPlanner = scriptedEnemyPlanner) {
  const r = runTurn(state, plan, true, enemyPlanner);
  return r.ok ? { ok: true, state: r.state, log: r.log, presentationStages: r.presentationStages } : r;
}
function collectTelegraphs(state) {
  const seen = /* @__PURE__ */ new Set();
  const cells = [];
  const byActor = {};
  const sources = [
    ["boss", state.boss.intent],
    ...state.raiders.map((raider) => [raider.id, raider.intent])
  ];
  for (const [id3, intent] of sources) {
    if (!intent || intent.skillId === "skip" || intent.status === "void") continue;
    const own = [];
    for (const c of intent.projected) {
      const copy3 = { x: c.x, y: c.y };
      own.push(copy3);
      const idKey = key(copy3);
      if (!seen.has(idKey)) {
        seen.add(idKey);
        cells.push({ ...copy3 });
      }
    }
    if (own.length) byActor[id3] = own;
  }
  return { cells, byActor };
}
function previewPlan(state, plan) {
  const named = new Set(plan.items.map((i) => i.mechId));
  const assumed = living(state).map((m) => m.id).filter((id3) => !named.has(id3));
  const full = {
    revision: plan.revision,
    items: [...plan.items, ...assumed.map((mechId) => ({ mechId, moveTo: null, action: { kind: "skip" } }))]
  };
  const r = runTurn(state, full, true);
  if (!r.ok) return r;
  const afterPlayer = r.afterPlayer;
  const staked = new Set(stakeBuildings(state).map((building) => building.id));
  const buildings = state.buildings.map((building) => ({
    id: building.id,
    cells: building.cells.map((cell4) => ({ ...cell4 })),
    staked: staked.has(building.id),
    startHp: building.hp,
    afterPlayerHp: afterPlayer.buildings.find((item) => item.id === building.id).hp,
    endHp: r.state.buildings.find((item) => item.id === building.id).hp,
    maxHp: building.maxHp
  }));
  const enemyOrder = r.log.filter((event) => event.type === "enemy");
  const telegraphByActor = {};
  const telegraphAfter = [];
  const seen = /* @__PURE__ */ new Set();
  for (const event of enemyOrder) {
    const cells = event.cells.map((cell4) => ({ ...cell4 }));
    telegraphByActor[event.actor] = cells;
    for (const cell4 of cells) {
      const cellKey = key(cell4);
      if (!seen.has(cellKey)) {
        seen.add(cellKey);
        telegraphAfter.push({ ...cell4 });
      }
    }
  }
  return {
    ok: true,
    telegraphAfter,
    telegraphByActor,
    hitsAfter: r.hits,
    assumed,
    enemyOrder,
    buildings,
    outcome: r.state.outcome,
    stages: r.presentationStages,
    log: r.log,
    monsterProjection: r.monsterProjection
  };
}

// src/planning.ts
function blankDraft(state) {
  return {
    Assault: { moveTo: null, action: { kind: "skip" }, explicit: false },
    Gunner: { moveTo: null, action: { kind: "skip" }, explicit: false },
    Support: { moveTo: null, action: { kind: "skip" }, explicit: false },
    ...state ? Object.fromEntries(living(state).map((m) => [m.id, { moveTo: null, action: { kind: "skip" }, explicit: false }])) : {}
  };
}
function draftFromPlan(state, plan) {
  const next = blankDraft(state);
  for (const item of plan.items) next[item.mechId] = { moveTo: item.moveTo, action: item.action, explicit: true };
  return next;
}
function draftPlan(state, drafts, actions = "explicit") {
  return {
    revision: state.revision,
    items: living(state).map((m) => ({
      mechId: m.id,
      moveTo: drafts[m.id]?.moveTo ?? null,
      action: typeof actions === "object" ? m.id === actions.only.id ? actions.only.action : { kind: "skip" } : actions === "movement" ? { kind: "skip" } : drafts[m.id]?.explicit ? drafts[m.id]?.action ?? { kind: "skip" } : { kind: "skip" }
    }))
  };
}
function settledDraftBoard(state, drafts) {
  const scratch = structuredClone(state);
  for (const m of scratch.mechs) {
    const dest = m.hp > 0 ? drafts[m.id]?.moveTo : null;
    if (dest) m.pos = { ...dest };
  }
  return scratch;
}
function checkDraftPlan(plan, authority) {
  try {
    const result = authority(plan);
    return result.ok ? { status: "ok" } : { status: "rejected", fault: result.fault };
  } catch {
    return { status: "unknown" };
  }
}
function checkDraftAction(state, drafts, id3, action, authority) {
  try {
    return checkDraftPlan(draftPlan(state, drafts, { only: { id: id3, action } }), authority);
  } catch {
    return { status: "unknown" };
  }
}

// src/ai/shared.ts
function same(a, b) {
  return a.x === b.x && a.y === b.y;
}
function mechAt(state, id3) {
  const found = state.mechs.find((mech2) => mech2.id === id3);
  if (!found) throw new Error(id3);
  return found;
}
function threatened(state, dest) {
  if (state.boss.intent?.projected.some((cell4) => same(cell4, dest))) return true;
  return state.raiders.some((raider) => raider.hp > 0 && raider.intent?.projected.some((cell4) => same(cell4, dest)));
}
function manh2(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}
var APPROACH_DIRS = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }];
function boardChargesTerrain(state) {
  if (state.terrain) {
    for (const row of state.terrain) for (const cell4 of row) if (cell4 !== "land") return true;
  }
  if (!state.heights) return false;
  for (let y = 0; y < BOARD; y += 1) {
    for (let x = 0; x < BOARD; x += 1) {
      const height = state.heights[y]?.[x];
      if (height === void 0) continue;
      for (const dir of APPROACH_DIRS) {
        const next = state.heights[y + dir.y]?.[x + dir.x];
        if (next !== void 0 && next - height > FLAT_SPAWN_MAX_DELTA) return true;
      }
    }
  }
  return false;
}
function approachCost(state, from, focus, mover) {
  const direct = pathDistance(state, from, focus, mover);
  if (direct !== null) return direct;
  let best = Number.POSITIVE_INFINITY;
  for (const dir of APPROACH_DIRS) {
    const dist = pathDistance(state, from, { x: focus.x + dir.x, y: focus.y + dir.y }, mover);
    if (dist !== null && dist < best) best = dist;
  }
  return best;
}
function rankToward(state, id3, focus, bias) {
  const terrain = boardChargesTerrain(state);
  const biasOf = (cell4) => bias === "center" ? Math.abs(cell4.x + 0.5 - focus.x) + Math.abs(cell4.y + 0.5 - focus.y) : manh2(cell4, focus);
  return (a, b) => {
    if (terrain) {
      const cost = approachCost(state, a, focus, id3) - approachCost(state, b, focus, id3);
      if (cost !== 0) return cost;
    }
    return biasOf(a) - biasOf(b) || a.x - b.x || a.y - b.y;
  };
}
function nearestBuildingDist(state, cell4) {
  let best = 99;
  for (const building of livingStakeBuildings(state)) {
    for (const other of building.cells) best = Math.min(best, manh2(cell4, other));
  }
  return best;
}
function nearestStakeCell(state, from) {
  let best = null;
  let bestDistance = 99;
  for (const building of livingStakeBuildings(state)) {
    for (const cell4 of building.cells) {
      const dist = manh2(from, cell4);
      const closer = !best || dist < bestDistance || dist === bestDistance && (cell4.y < best.y || cell4.y === best.y && cell4.x < best.x);
      if (closer) {
        best = cell4;
        bestDistance = dist;
      }
    }
  }
  return best;
}
function threatFocus(state) {
  const raiders = state.raiders.filter((raider) => raider.hp > 0);
  if (raiders.length === 0) return { cell: footprintCenter(state.boss.anchor), id: "boss" };
  raiders.sort((a, b) => nearestBuildingDist(state, a.pos) - nearestBuildingDist(state, b.pos) || a.pos.y - b.pos.y || a.pos.x - b.pos.x || (a.id < b.id ? -1 : 1));
  const first = raiders[0];
  if (!first) return { cell: footprintCenter(state.boss.anchor), id: "boss" };
  return { cell: first.pos, id: first.id };
}

// src/ai/candidates.ts
function reachable(state, id3) {
  const mech2 = mechAt(state, id3);
  const cap = moveBudget(id3);
  const out = [];
  for (let y = 0; y < BOARD; y += 1) {
    for (let x = 0; x < BOARD; x += 1) {
      const dist = pathDistance(state, mech2.pos, { x, y }, id3);
      if (dist !== null && dist <= cap) out.push({ x, y });
    }
  }
  return out;
}
function localScore(state, id3, dest, action) {
  let score = 0;
  if (action.kind === "charge") score += 100;
  else if (action.kind === "melee") score += 80;
  else if (action.kind === "pierce") score += 60;
  else if (action.kind === "shoot") score += 50;
  else if (action.kind === "repair") score += 40;
  const center = footprintCenter(state.boss.anchor);
  if (boardChargesTerrain(state)) score -= approachCost(state, dest, center, id3);
  else {
    score -= Math.abs(dest.x + 0.5 - center.x) + Math.abs(dest.y + 0.5 - center.y);
    if (id3 === "Assault") score -= Math.abs(dest.x + 0.5 - center.x);
  }
  if (threatened(state, dest)) score -= 8;
  return score;
}
function optionsFor(state, id3) {
  const origin = mechAt(state, id3).pos;
  const center = footprintCenter(state.boss.anchor);
  const ranked = reachable(state, id3).filter((cell4) => !same(cell4, origin)).sort(rankToward(state, id3, center, "center"));
  const dests = [origin, ...ranked.slice(0, 3)];
  const opts = [];
  for (const dest of dests) {
    const scratch = structuredClone(state);
    mechAt(scratch, id3).pos = dest;
    for (const action of legalActions(scratch, id3)) opts.push({ dest, action, score: localScore(state, id3, dest, action) });
  }
  opts.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.dest.x !== b.dest.x) return a.dest.x - b.dest.x;
    if (a.dest.y !== b.dest.y) return a.dest.y - b.dest.y;
    const ka = JSON.stringify(a.action);
    const kb = JSON.stringify(b.action);
    if (ka < kb) return -1;
    if (ka > kb) return 1;
    return 0;
  });
  return withStayOption(state, id3, opts);
}
function peelLocalScore(state, id3, dest, action) {
  const focus = threatFocus(state);
  const aimed = action.kind !== "skip" && action.kind !== "repair" && (!("target" in action) || action.target === void 0 || action.target === focus.id);
  let score = 0;
  if (aimed && action.kind === "charge") score += 100;
  else if (aimed && action.kind === "melee") score += 80;
  else if (aimed && action.kind === "pierce") score += 60;
  else if (aimed && action.kind === "shoot") score += 50;
  else if (action.kind === "repair") score += 20;
  else if (action.kind !== "skip") score += 8;
  score -= boardChargesTerrain(state) ? approachCost(state, dest, focus.cell, id3) : manh2(dest, focus.cell);
  if (threatened(state, dest)) score -= 8;
  return score;
}
function peelOptions(state, id3) {
  const origin = mechAt(state, id3).pos;
  const focus = threatFocus(state).cell;
  const ranked = reachable(state, id3).filter((cell4) => !same(cell4, origin)).sort(rankToward(state, id3, focus, "cell"));
  const dests = [origin, ...ranked.slice(0, 3)];
  const opts = [];
  for (const dest of dests) {
    const scratch = structuredClone(state);
    mechAt(scratch, id3).pos = dest;
    for (const action of legalActions(scratch, id3)) opts.push({ dest, action, score: peelLocalScore(state, id3, dest, action) });
  }
  opts.sort((a, b) => b.score - a.score || a.dest.x - b.dest.x || a.dest.y - b.dest.y || JSON.stringify(a.action).localeCompare(JSON.stringify(b.action)));
  return withStayOption(state, id3, opts);
}
function withStayOption(state, id3, opts) {
  const origin = mechAt(state, id3).pos;
  const top = opts.slice(0, 5);
  const stay = opts.find((opt) => same(opt.dest, origin) && opt.action.kind === "skip");
  if (stay && !top.some((opt) => same(opt.dest, origin) && opt.action.kind === "skip")) top.push(stay);
  return top;
}
function createCandidateSource(doctrine) {
  return {
    id: `${doctrine}-candidates:v1`,
    candidates(state) {
      const options = doctrine === "peel" ? peelOptions : optionsFor;
      return living(state).flatMap((mech2) => options(state, mech2.id).map((opt) => ({
        mechId: mech2.id,
        moveTo: same(opt.dest, mech2.pos) ? null : { x: opt.dest.x, y: opt.dest.y },
        action: structuredClone(opt.action)
      })));
    }
  };
}

// src/ai/simulate.ts
var rulePlanSimulator = {
  apply(state, plan) {
    const outer = swapEventSink(null);
    try {
      const clone2 = structuredClone(state);
      const result = validateAndApplyPlan(clone2, plan);
      if (!("ok" in result)) return null;
      if (clone2.phase === "resolving_boss") bossExecute(clone2);
      return clone2;
    } finally {
      swapEventSink(outer);
    }
  }
};

// src/ai/score.ts
var TUNNEL_WEIGHTS = { boss: 20, raider: 12, building: -4, mech: -3, victory: 5e3, wipe: -3e3, buildings: -3e3, timeout: -100 };
var PEEL_WEIGHTS = { boss: 8, raider: 24, building: -16, mech: -3, victory: 5e3, wipe: -3e3, buildings: -4e3, timeout: -150 };
function createPlanScorer(doctrine, simulator = rulePlanSimulator) {
  const weights = doctrine === "peel" ? PEEL_WEIGHTS : TUNNEL_WEIGHTS;
  return {
    weightVersion: "ai-weights:v1",
    score(state, plan) {
      const beforeIds = new Set(state.raiders.map((raider) => raider.id));
      if (beforeIds.size !== state.raiders.length || state.raiders.some((raider) => "summon" in raider)) return null;
      const result = simulator.apply(state, plan);
      if (!result) return null;
      const afterIds = new Set(result.raiders.map((raider) => raider.id));
      if (afterIds.size !== result.raiders.length || beforeIds.size !== afterIds.size || [...beforeIds].some((id3) => !afterIds.has(id3)) || result.raiders.some((raider) => "summon" in raider)) return null;
      const enemy = enemyStatsOf(result);
      const factors = [];
      const add = (id3, value, weight, note) => {
        factors.push({ id: id3, value, weight, score: value * weight, ...note ? { note } : {} });
      };
      add("boss_damage", enemy.bossHp - result.boss.hp, weights.boss);
      add("raider_damage", result.raiders.reduce((sum, raider) => sum + enemy.raiderHp - raider.hp, 0), weights.raider);
      add("building_damage", result.buildings.reduce((sum, building) => sum + building.maxHp - building.hp, 0), weights.building);
      add("mech_damage", result.mechs.reduce((sum, mech2) => sum + STATS[mech2.id].maxHp - mech2.hp, 0), weights.mech);
      const center = doctrine === "peel" ? threatFocus(result).cell : footprintCenter(result.boss.anchor);
      let position = 0;
      for (const mech2 of result.mechs) {
        if (mech2.hp > 0) position += boardChargesTerrain(result) ? approachCost(result, mech2.pos, center, mech2.id) : doctrine === "peel" ? manh2(mech2.pos, center) : Math.abs(mech2.pos.x + 0.5 - center.x) + Math.abs(mech2.pos.y + 0.5 - center.y);
      }
      add("position", position, -1);
      if (!result.outcome && result.corrode?.fields.length) {
        const fieldCells = new Set(result.corrode.fields.map((field) => `${field.cell.x},${field.cell.y}`));
        const exposed = result.mechs.filter((mech2) => mech2.hp > 0 && fieldCells.has(`${mech2.pos.x},${mech2.pos.y}`)).length;
        if (exposed) add("threat", exposed, -1, "remaining corrode exposure; avoidable next round");
      }
      if (result.outcome === "victory") add("victory", 1, weights.victory);
      else if (result.outcome === "defeat_wipe") add("defeat", 1, weights.wipe, result.outcome);
      else if (result.outcome === "defeat_buildings") add("defeat", 1, weights.buildings, result.outcome);
      else if (result.outcome === "defeat_timeout") add("defeat", 1, weights.timeout, result.outcome);
      return {
        plan,
        score: factors.reduce((sum, factor) => sum + factor.score, 0),
        factors,
        deterministicKey: JSON.stringify(plan.items)
      };
    }
  };
}

// src/ai/planner.ts
function holdPlan(state) {
  return {
    revision: state.revision,
    items: living(state).map((mech2) => ({ mechId: mech2.id, moveTo: null, action: { kind: "skip" } }))
  };
}
function bestEvaluation(evaluations) {
  let best = null;
  for (const evaluation of evaluations) {
    if (!best || evaluation.score > best.score || evaluation.score === best.score && evaluation.deterministicKey < best.deterministicKey) best = evaluation;
  }
  return best;
}
function createMatchPlanner(doctrine, source = createCandidateSource(doctrine), scorer = createPlanScorer(doctrine)) {
  const evaluate2 = (state) => {
    const candidates3 = source.candidates(state);
    const ids2 = living(state).map((mech2) => mech2.id);
    const groups = ids2.map((id3) => candidates3.filter((candidate) => candidate.mechId === id3));
    const evaluations = [];
    const consider = (items) => {
      const plan = { revision: state.revision, items };
      const evaluation = scorer.score(state, plan);
      if (evaluation) evaluations.push(evaluation);
    };
    const walk = (index, items) => {
      if (index === ids2.length) {
        consider(items);
        return;
      }
      const id3 = ids2[index];
      if (!id3) return;
      for (const candidate of groups[index] ?? []) {
        walk(index + 1, items.concat({
          mechId: id3,
          moveTo: candidate.moveTo ? { ...candidate.moveTo } : null,
          action: structuredClone(candidate.action)
        }));
      }
    };
    walk(0, []);
    consider(holdPlan(state).items);
    return evaluations;
  };
  return {
    doctrine,
    evaluate: evaluate2,
    plan(state) {
      return bestEvaluation(evaluate2(state))?.plan ?? holdPlan(state);
    }
  };
}

// src/ai.ts
var tunnelPlanner = createMatchPlanner("tunnel");
var peelPlanner = createMatchPlanner("peel");
function evaluatePlansForDoctrine(state, doctrine) {
  return (doctrine === "peel" ? peelPlanner : tunnelPlanner).evaluate(state);
}
function evaluatePlan(state, plan, doctrine) {
  const outer = swapEventSink(null);
  try {
    const evaluation = createPlanScorer(doctrine).score(state, plan);
    if (!evaluation) return { ok: false, reason: "rejected" };
    const factors = { boss: 0, raiders: 0, mechs: 0, position: 0, buildings: 0, outcome: 0 };
    for (const factor of evaluation.factors) {
      if (factor.id === "boss_damage") factors.boss += factor.score;
      else if (factor.id === "raider_damage") factors.raiders += factor.score;
      else if (factor.id === "mech_damage") factors.mechs += factor.score;
      else if (factor.id === "building_damage") factors.buildings += factor.score;
      else if (factor.id === "position") factors.position += factor.score;
      else if (factor.id === "victory" || factor.id === "defeat") factors.outcome += factor.score;
    }
    factors.mechs += state.mechs.reduce((sum, mech2) => sum + STATS[mech2.id].maxHp * 3, 0);
    factors.buildings += state.buildings.reduce((sum, building) => sum + building.maxHp * (doctrine === "peel" ? 16 : 4), 0);
    const score = Object.values(factors).reduce((sum, value) => sum + value, 0);
    if (!Number.isFinite(score) || Object.values(factors).some((value) => !Number.isFinite(value))) return { ok: false, reason: "nonfinite" };
    return { ok: true, score, factors };
  } catch {
    return { ok: false, reason: "unavailable" };
  } finally {
    swapEventSink(outer);
  }
}
function squadPlan(state) {
  return tunnelPlanner.plan(state);
}
function bossTunnelPlan(state) {
  return squadPlan(state);
}
function peelPlan(state) {
  return peelPlanner.plan(state);
}
function planForDoctrine(state, doctrine) {
  return doctrine === "peel" ? peelPlan(state) : squadPlan(state);
}
function doctrineFocus(state, doctrine) {
  if (doctrine !== "peel") return { kind: "boss", id: "boss", cell: footprintCenter(state.boss.anchor), building: null };
  const threat2 = threatFocus(state);
  if (threat2.id === "boss") return { kind: "boss", id: "boss", cell: threat2.cell, building: null };
  return { kind: "raider", id: threat2.id, cell: threat2.cell, building: nearestStakeCell(state, threat2.cell) };
}
function doctrineFocusCells(state, doctrine) {
  const focus = doctrineFocus(state, doctrine);
  if (focus.kind === "boss") {
    const anchor = state.boss.anchor;
    return [anchor, { x: anchor.x + 1, y: anchor.y }, { x: anchor.x, y: anchor.y + 1 }, { x: anchor.x + 1, y: anchor.y + 1 }];
  }
  const cells = [focus.cell];
  if (focus.building && (focus.building.x !== focus.cell.x || focus.building.y !== focus.cell.y)) cells.push(focus.building);
  return cells;
}

// src/statusTurn.ts
function removeDeadEncounterStatuses(state) {
  const ledger = state.statusEncounter;
  if (!ledger) return;
  const removed = ledger.statuses.filter((status) => !mech(state, status.target));
  ledger.statuses = ledger.statuses.filter((status) => mech(state, status.target));
  for (const status of removed) emit({ type: "status_effect", schema: "mecha-status-event:v1", event: { type: "status_removed", status } });
}
function finishPlayerEncounterStatuses(state) {
  const ledger = state.statusEncounter;
  if (!ledger) return;
  ledger.statuses.sort((a, b) => a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.source < b.source ? -1 : a.source > b.source ? 1 : 0);
  const ids2 = ["Assault", "Gunner", "Support"];
  for (const id3 of ids2) {
    if (state.outcome) break;
    if (!mech(state, id3)) continue;
    const active = ledger.statuses.filter((status) => status.target === id3);
    for (const entry of active) {
      if (!mech(state, id3) || state.outcome) break;
      const result = finishEncounterStatusTurn([entry], id3);
      for (const event of result.events) {
        if (!mech(state, id3) || state.outcome) break;
        if (event.type === "status_damage") {
          const unit = mech(state, id3), before = unit.hp;
          hurtMech(state, id3, event.amount);
          const effects = unit.hp !== before ? [orderedHealthEffect({ kind: "mech", id: id3, before, after: unit.hp })] : [];
          emit({ type: "status_effect", schema: "mecha-status-event:v1", event, ...effects.length ? { effects } : {} });
          refresh(state);
          removeDeadEncounterStatuses(state);
        } else emit({ type: "status_effect", schema: "mecha-status-event:v1", event });
      }
      const index = ledger.statuses.indexOf(entry);
      if (index >= 0) ledger.statuses.splice(index, 1, ...result.statuses);
    }
  }
}

// src/sequentialTurn.ts
var clone = (v) => structuredClone(v);
var ids = ["Assault", "Gunner", "Support"];
function validateStatusLedger(state) {
  const ledger = state.statusEncounter;
  if (ledger === void 0) return;
  if (!plainFields(ledger, ["schema", "statuses"]) || ledger.schema !== STATUS_ENCOUNTER_VERSION || !Array.isArray(ledger.statuses) || ledger.statuses.some((status) => !plainFields(status, ["kind", "target", "source", "magnitude", "remainingTurns"]) || !validMech(status.target) || !mech(state, status.target))) throw new Error("invalid_status_ledger");
  encounterStatusBlocks(ledger.statuses, "Assault");
}
function statusRestrictions(state, id3) {
  return state.statusEncounter ? encounterStatusBlocks(state.statusEncounter.statuses, id3) : { move: false, action: false };
}
function plainFields(value, names) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value), own = Reflect.ownKeys(value);
  return (proto === Object.prototype || proto === null) && own.length === names.length && names.every((name) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    return Boolean(descriptor?.enumerable && "value" in descriptor);
  });
}
function validMech(value) {
  return typeof value === "string" && ids.some((id3) => id3 === value);
}
function validAction(value) {
  if (!value || typeof value !== "object") return false;
  const kind = Object.getOwnPropertyDescriptor(value, "kind");
  if (!kind?.enumerable || !("value" in kind) || typeof kind.value !== "string") return false;
  if (kind.value === "skip") return plainFields(value, ["kind"]);
  if (!["melee", "charge", "shoot", "pierce", "repair"].includes(kind.value)) return false;
  const hasTarget = Object.hasOwn(value, "target");
  if (!plainFields(value, hasTarget ? ["kind", "target"] : ["kind"])) return false;
  if (kind.value === "repair") return hasTarget && validMech(value.target);
  return !hasTarget || typeof value.target === "string" && value.target.length > 0 && value.target.length <= 128;
}
function validSequentialCommand(value) {
  if (!value || typeof value !== "object") return false;
  const kind = Object.getOwnPropertyDescriptor(value, "kind");
  if (!kind?.enumerable || !("value" in kind) || typeof kind.value !== "string") return false;
  const fields3 = kind.value === "move" ? ["kind", "id", "revision", "mech", "to"] : kind.value === "act" ? ["kind", "id", "revision", "mech", "action"] : kind.value === "end" ? ["kind", "id", "revision", "confirmUnused"] : kind.value === "undo" || kind.value === "reset" ? ["kind", "id", "revision"] : [];
  if (!fields3.length || !plainFields(value, fields3) || typeof value.id !== "string" || !value.id || value.id.length > 128 || !Number.isSafeInteger(value.revision) || value.revision < 0) return false;
  if (kind.value === "move") return validMech(value.mech) && plainFields(value.to, ["x", "y"]) && Number.isSafeInteger(value.to.x) && Number.isSafeInteger(value.to.y) && inb(value.to);
  if (kind.value === "act") return validMech(value.mech) && validAction(value.action);
  if (kind.value === "end") return typeof value.confirmUnused === "boolean";
  return true;
}
var SequentialTurn = class _SequentialTurn {
  current;
  checkpoint;
  pendingUndo = [];
  checkpointPendingUndo = [];
  journal = /* @__PURE__ */ new Map();
  history = [];
  enemyPlanner;
  constructor(state, options = {}) {
    this.enemyPlanner = options.enemyPlanner;
    if (state.ruleset !== BUILDING_COLLISION_RULESET || state.phase !== "player_plan" || state.outcome) throw new Error("invalid_sequential_start");
    assertMonsterState(state);
    validateStatusLedger(state);
    const rights = Object.fromEntries(ids.map((id3) => [id3, { move: Boolean(mech(state, id3)), action: Boolean(mech(state, id3)) }]));
    this.current = { match: clone(state), rights, undo: [], resetUsed: false };
    this.checkpoint = clone(this.current);
  }
  snapshot() {
    return clone(this.current);
  }
  undoMech() {
    return this.pendingUndo[this.findUndoIndex(this.current, this.pendingUndo)]?.mech ?? null;
  }
  canUndo() {
    return this.undoMech() !== null;
  }
  /** Committed player actions since the latest turn boundary or reset. */
  turnActivity() {
    const moved = /* @__PURE__ */ new Set(), acted = /* @__PURE__ */ new Set(), seenMovement = /* @__PURE__ */ new Set();
    for (let index = this.history.length - 1; index >= 0; index--) {
      const { command, causalEvent } = this.history[index];
      if (command.kind === "end" || command.kind === "reset") break;
      if (command.kind === "act") acted.add(command.mech);
      if (causalEvent?.kind === "undo_move") seenMovement.add(causalEvent.mech);
      if (command.kind === "move" && !seenMovement.has(command.mech)) {
        moved.add(command.mech);
        seenMovement.add(command.mech);
      }
    }
    return { moved: [...moved], acted: [...acted] };
  }
  records() {
    return clone(this.history);
  }
  recordCount() {
    return this.history.length;
  }
  /** Detached search branch: same authority state, rights, undo, reset and history count. */
  branch() {
    const fork = new _SequentialTurn(this.current.match, this.enemyPlanner ? { enemyPlanner: this.enemyPlanner } : {});
    fork.current = clone(this.current);
    fork.checkpoint = clone(this.checkpoint);
    fork.pendingUndo = clone(this.pendingUndo);
    fork.checkpointPendingUndo = clone(this.checkpointPendingUndo);
    fork.history.length = this.history.length;
    return fork;
  }
  /** Evaluate one command against a detached branch. */
  trial(command) {
    return this.branch().execute(command);
  }
  findUndoIndex(snapshot, candidates3) {
    for (let index = candidates3.length - 1; index >= 0; index--) {
      const move = candidates3[index], unit = mech(snapshot.match, move.mech);
      if (unit && (unit.hp ?? 0) > 0 && snapshot.rights[move.mech]?.action && eq2(unit.pos, move.to) && occupant(snapshot.match, move.from) === "empty") return index;
    }
    return -1;
  }
  /** Re-run only committed commands; refuse unverified, duplicate or altered evidence. */
  static replay(initial, records, options = {}) {
    if (!Array.isArray(records) || records.length > 4096) throw new Error("invalid_sequential_replay");
    const session = new _SequentialTurn(initial, options);
    const seen = /* @__PURE__ */ new Set();
    for (const record of records) {
      if (!record || !record.command || seen.has(record.command.id)) throw new Error("invalid_sequential_replay");
      seen.add(record.command.id);
      const result = session.execute(record.command);
      if (!result.ok || result.snapshot.match.revision !== record.revision || JSON.stringify(result.events) !== JSON.stringify(record.events) || JSON.stringify(result.causalEvent) !== JSON.stringify(record.causalEvent) || JSON.stringify(result.presentationStages) !== JSON.stringify(record.presentationStages) || JSON.stringify(result.snapshot) !== JSON.stringify(record.snapshot)) throw new Error("invalid_sequential_replay");
    }
    return session;
  }
  execute(command) {
    if (!validSequentialCommand(command)) return { ok: false, reason: "invalid_command" };
    const fingerprint = JSON.stringify(command, (_key, value) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
    const prior = this.journal.get(command.id);
    if (prior) return prior.fingerprint === fingerprint ? clone(prior.result) : { ok: false, reason: "duplicate_command" };
    if (this.history.length >= 4096) return { ok: false, reason: "history_full" };
    if (command.revision !== this.current.match.revision) return { ok: false, reason: "stale_revision" };
    if (command.revision >= Number.MAX_SAFE_INTEGER) return { ok: false, reason: "revision_exhausted" };
    if (this.current.match.phase !== "player_plan" || this.current.match.outcome) return { ok: false, reason: "not_player_turn" };
    const next = clone(this.current), nextPendingUndo = clone(this.pendingUndo), events = [], before = presentationSnapshot(this.current.match);
    const outer = swapEventSink(events);
    let failure = null;
    let advanceCheckpoint = false;
    let causalEvent = null;
    let afterPlayer = null, afterEnemy = null;
    try {
      if (command.kind === "move") {
        const unit = mech(next.match, command.mech), target = command.to;
        if (statusRestrictions(next.match, command.mech).move) failure = "status_blocks_move";
        else if (!unit || !next.rights[command.mech]?.move || !target || !Number.isInteger(target.x) || !Number.isInteger(target.y) || !inb(target) || eq2(unit.pos, target) || occupant(next.match, target) !== "empty") failure = "invalid_move";
        else {
          const distance2 = pathDistance(next.match, unit.pos, target, unit.id, { alliesPass: true });
          if (distance2 === null || distance2 > moveBudget(unit.id)) failure = "invalid_move";
          else {
            const from = { ...unit.pos };
            unit.pos = { ...target };
            next.rights[unit.id].move = false;
            next.undo.push({ mech: unit.id, from, to: { ...target } });
            for (let index = nextPendingUndo.length - 1; index >= 0; index--) if (nextPendingUndo[index].mech === unit.id) nextPendingUndo.splice(index, 1);
            nextPendingUndo.push({ mech: unit.id, from, to: { ...target } });
            emit({ type: "move", mechId: unit.id, from, to: { ...target } });
            if (next.match.mission?.kind === "rescue:v1" && eq2(unit.pos, next.match.mission.target)) {
              next.match.outcome = "victory";
              next.match.phase = "finished";
              next.undo = [];
              nextPendingUndo.length = 0;
              emit({ type: "outcome", outcome: "victory" });
            }
          }
        }
      } else if (command.kind === "undo") {
        const undoIndex = this.findUndoIndex(next, nextPendingUndo), last = undoIndex >= 0 ? nextPendingUndo[undoIndex] : void 0;
        const unit = last && mech(next.match, last.mech);
        if (!last || !unit) failure = "cannot_undo";
        else {
          unit.pos = { ...last.from };
          next.rights[last.mech].move = true;
          nextPendingUndo.splice(undoIndex, 1);
          const serializedUndoIndex = next.undo.findIndex((move) => move.mech === last.mech && eq2(move.from, last.from) && eq2(move.to, last.to));
          if (serializedUndoIndex >= 0) next.undo.splice(serializedUndoIndex, 1);
          emit({ type: "move", mechId: last.mech, from: { ...last.to }, to: { ...last.from } });
          causalEvent = { schema: "mecha-sequential-event:v1", ruleset: "mecha-v1.5", kind: "undo_move", commandId: command.id, baseRevision: command.revision, revision: command.revision + 1, mech: last.mech, from: { ...last.to }, to: { ...last.from } };
        }
      } else if (command.kind === "act") {
        const unit = mech(next.match, command.mech);
        if (statusRestrictions(next.match, command.mech).action) failure = "status_blocks_action";
        else if (!unit || !next.rights[command.mech]?.action || !command.action || !["skip", "melee", "charge", "shoot", "pierce", "repair"].includes(command.action.kind)) failure = "invalid_action";
        else {
          failure = applyAction(next.match, command.mech, command.action);
          if (!failure) {
            if (command.action.kind === "skip") emit({ type: "act", mechId: command.mech, action: "skip", damage: 0 });
            next.rights[command.mech] = { move: false, action: false };
            for (let index = nextPendingUndo.length - 1; index >= 0; index--) if (nextPendingUndo[index].mech === command.mech) nextPendingUndo.splice(index, 1);
            next.undo = [];
            if (next.match.outcome) {
              nextPendingUndo.length = 0;
              emit({ type: "outcome", outcome: next.match.outcome });
            }
          }
        }
      } else if (command.kind === "reset") {
        if (next.resetUsed) failure = "reset_used";
        else {
          const revision2 = next.match.revision, checkpointRevision = this.checkpoint.match.revision;
          Object.assign(next, clone(this.checkpoint));
          next.match.revision = revision2;
          next.resetUsed = true;
          nextPendingUndo.splice(0, nextPendingUndo.length, ...clone(this.checkpointPendingUndo));
          causalEvent = { schema: "mecha-sequential-event:v1", ruleset: "mecha-v1.5", kind: "reset_turn", commandId: command.id, baseRevision: revision2, revision: revision2 + 1, checkpointRevision };
        }
      } else if (command.kind === "end") {
        if (typeof command.confirmUnused !== "boolean") failure = "invalid_command";
        else if (!command.confirmUnused && ids.some((id3) => mech(next.match, id3) && next.rights[id3].action && !statusRestrictions(next.match, id3).action)) failure = "confirmation_required";
        else {
          finishPlayerEncounterStatuses(next.match);
          if (next.match.statusEncounter) emit({ type: "status_boundary", schema: "mecha-status-event:v1", phase: "player_end" });
          if (!next.match.outcome) beginEnemyPhase(next.match);
          afterPlayer = presentationSnapshot(next.match);
          const enemyPhase = resolveEnemyPhase(next.match, {
            planner: this.enemyPlanner,
            capturePresentation: true,
            afterBoss: () => {
              removeDeadEncounterStatuses(next.match);
            }
          });
          afterEnemy = enemyPhase.afterEnemy ?? presentationSnapshot(next.match);
          if (next.match.outcome) emit({ type: "outcome", outcome: next.match.outcome });
          next.undo = [];
          nextPendingUndo.length = 0;
          for (const id3 of ids) {
            const alive = Boolean(mech(next.match, id3)) && !next.match.outcome;
            next.rights[id3] = { move: alive, action: alive };
          }
          advanceCheckpoint = !next.match.outcome && String(next.match.phase) === "player_plan";
        }
      } else failure = "invalid_command";
      if (!failure) {
        removeDeadEncounterStatuses(next.match);
        for (let index = nextPendingUndo.length - 1; index >= 0; index--) {
          const move = nextPendingUndo[index], unit = mech(next.match, move.mech);
          if (!unit || unit.hp <= 0 || !next.rights[move.mech]?.action || !eq2(unit.pos, move.to)) nextPendingUndo.splice(index, 1);
        }
      }
    } catch {
      failure = "rule_error";
    } finally {
      swapEventSink(outer);
    }
    if (failure) return { ok: false, reason: failure };
    for (const id3 of ids) if (!mech(next.match, id3)) next.rights[id3] = { move: false, action: false };
    next.match.revision = this.current.match.revision + 1;
    this.current = next;
    this.pendingUndo = nextPendingUndo;
    if (advanceCheckpoint) {
      this.checkpoint = clone(next);
      this.checkpointPendingUndo = clone(nextPendingUndo);
    }
    const finalPresentation = presentationSnapshot(next.match);
    const afterMovement = command.kind === "reset" ? null : movementSnapshot(before, events);
    const presentationStages = afterMovement ? {
      before,
      afterMovement,
      afterPlayer: afterPlayer ?? finalPresentation,
      afterEnemy: afterEnemy ?? finalPresentation,
      afterPrepare: finalPresentation,
      ...next.match.neural ? { neuralLogIndices: events.flatMap((event, index) => event.type === "neural_event" ? [index] : []) } : {}
    } : null;
    const result = { ok: true, snapshot: clone(next), events: clone(events), causalEvent: clone(causalEvent), presentationStages: clone(presentationStages) };
    this.journal.set(command.id, { fingerprint, result: clone(result) });
    this.history.push({ command: clone(command), revision: next.match.revision, events: clone(events), causalEvent: clone(causalEvent), snapshot: clone(next), presentationStages: clone(presentationStages) });
    return result;
  }
};

// src/contracts/match.ts
var MECHA_NET_PROTOCOL = "mecha-net:v1";
function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value;
  return `{${Object.keys(record).sort().map((key2) => `${JSON.stringify(key2)}:${canonicalJson(record[key2])}`).join(",")}}`;
}
var id2 = (value, max = 80) => typeof value === "string" && /^[A-Za-z0-9:_-]{1,80}$/.test(value) && value.length <= max;
var revision = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
var cell2 = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const c = value;
  return revision(c.x) && revision(c.y) && c.x < 10 && c.y < 10;
};
var actionKinds = /* @__PURE__ */ new Set(["skip", "melee", "shoot", "charge", "pierce", "repair"]);
var mechIds = /* @__PURE__ */ new Set(["Assault", "Gunner", "Support"]);
function validPlan(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const plan = value;
  if (!revision(plan.revision) || !Array.isArray(plan.items) || plan.items.length > 3) return false;
  const seen = /* @__PURE__ */ new Set();
  return plan.items.every((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const order = item;
    if (typeof order.mechId !== "string" || !mechIds.has(order.mechId) || seen.has(order.mechId)) return false;
    seen.add(order.mechId);
    if (order.moveTo !== null && !cell2(order.moveTo)) return false;
    if (!order.action || typeof order.action !== "object" || Array.isArray(order.action)) return false;
    const action = order.action;
    if (typeof action.kind !== "string" || !actionKinds.has(action.kind)) return false;
    if (action.kind === "skip") return action.target === void 0;
    if (action.kind === "repair") return typeof action.target === "string" && mechIds.has(action.target);
    return action.target === void 0 || id2(action.target, 64);
  });
}
function parseSubmitPlan(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: { code: "invalid_message" } };
  const command = value;
  if (command.protocol !== MECHA_NET_PROTOCOL) return { ok: false, error: { code: "ruleset_mismatch" } };
  if (command.type !== "plan.submit" || !id2(command.matchId) || !id2(command.playerId) || !id2(command.commandId) || !revision(command.baseRevision) || !validPlan(command.plan) || command.plan.revision !== command.baseRevision) {
    return { ok: false, error: { code: "invalid_message" } };
  }
  return { ok: true, value: structuredClone(command) };
}

// src/monsters/catalog.ts
var BOTH = ["mecha-v1.4", "mecha-v1.5"];
var LEGACY_ONLY = ["mecha-v1.4"];
var MONSTER_CATALOG = [
  { id: "spore_leaper", name: "\u5B62\u7FA4\u4F53", nameEn: "Spore leaper", threatLevel: 1, deliveryMilestone: "M2", skillId: PLANNED_SIGNATURE_SKILLS.spore_leaper, supportedRulesets: BOTH, practice: true, statusKind: "poison", visualKey: "spore_leaper" },
  { id: "flux_lancer", name: "\u6D41\u73AF\u4F53", nameEn: "Flux lancer", threatLevel: 2, deliveryMilestone: "M2", skillId: PLANNED_SIGNATURE_SKILLS.flux_lancer, supportedRulesets: BOTH, practice: true, statusKind: "burn", visualKey: "flux_lancer" },
  { id: "porous_shaper", name: "\u5B54\u6D1E\u884C\u8005", nameEn: "Porous shaper", threatLevel: 3, deliveryMilestone: "M3", skillId: PLANNED_SIGNATURE_SKILLS.porous_shaper, supportedRulesets: BOTH, practice: true, visualKey: "porous_shaper" },
  { id: "prism_warden", name: "\u6676\u7C07\u4F53", nameEn: "Prism warden", threatLevel: 4, deliveryMilestone: "M2", skillId: PLANNED_SIGNATURE_SKILLS.prism_warden, supportedRulesets: BOTH, practice: true, statusKind: "freeze", visualKey: "prism_warden" },
  { id: "swarm_mantle", name: "\u7FA4\u6784\u4F53", nameEn: "Swarm mantle", threatLevel: 5, deliveryMilestone: "M4", skillId: PLANNED_SIGNATURE_SKILLS.swarm_mantle, supportedRulesets: BOTH, practice: true, visualKey: "swarm_mantle" },
  { id: "phase_stalker", name: "\u76F8\u4F4D\u4F53", nameEn: "Phase stalker", threatLevel: 6, deliveryMilestone: "M3", skillId: PLANNED_SIGNATURE_SKILLS.phase_stalker, supportedRulesets: BOTH, practice: true, visualKey: "phase_stalker" },
  { id: "gravity_core", name: "\u5F15\u529B\u6838", nameEn: "Gravity core", threatLevel: 7, deliveryMilestone: "M3", skillId: PLANNED_SIGNATURE_SKILLS.gravity_core, supportedRulesets: BOTH, practice: true, statusKind: "stun", visualKey: "gravity_core" },
  { id: "neural_weaver", name: "\u7EC7\u7F51\u4F53", nameEn: "Neural weaver", threatLevel: 8, deliveryMilestone: "M4", skillId: PLANNED_SIGNATURE_SKILLS.neural_weaver, supportedRulesets: BOTH, practice: true, visualKey: "neural_weaver" },
  { id: "many_core", name: "\u591A\u6838\u751F\u547D", nameEn: "Many core", threatLevel: 9, deliveryMilestone: "M5", skillId: PLANNED_SIGNATURE_SKILLS.many_core, supportedRulesets: LEGACY_ONLY, practice: false, visualKey: "many_core" },
  { id: "field_sovereign", name: "\u573A\u57DF\u751F\u547D", nameEn: "Field sovereign", threatLevel: 10, deliveryMilestone: "M6", skillId: PLANNED_SIGNATURE_SKILLS.field_sovereign, supportedRulesets: LEGACY_ONLY, practice: false, visualKey: "field_sovereign" }
];
var STATUS_SPECIES = ["spore_leaper", "flux_lancer", "prism_warden", "gravity_core"];
var BY_ID = new Map(MONSTER_CATALOG.map((entry) => [entry.id, entry]));
var STATUS_SET = new Set(STATUS_SPECIES);
function monsterCatalogEntry(id3) {
  return typeof id3 === "string" ? BY_ID.get(id3) : void 0;
}
function catalogSupports(id3, ruleset) {
  return Boolean(monsterCatalogEntry(id3)?.supportedRulesets.includes(ruleset));
}
function isStatusSpecies(value) {
  return typeof value === "string" && STATUS_SET.has(value);
}

// src/ai/commandPolicy.ts
var enemyHp2 = (state) => state.boss.hp + state.raiders.reduce((total, raider) => total + raider.hp, 0);
var mechHp = (state) => state.mechs.reduce((total, unit) => total + unit.hp, 0);
var buildingHp = (state) => state.buildings.reduce((total, building) => total + building.hp, 0);
function stateValue(state) {
  if (state.outcome === "victory") return 1e6;
  if (state.outcome) return -1e6;
  const threat2 = /* @__PURE__ */ new Set();
  for (const intent of [state.boss.hp > 0 ? state.boss.intent : null, ...state.raiders.filter((raider) => raider.hp > 0).map((raider) => raider.intent)]) {
    if (!intent) continue;
    for (const cell4 of [...intent.local, ...intent.projected]) threat2.add(`${cell4.x},${cell4.y}`);
  }
  const cover = new Set(state.covers.map((cell4) => `${cell4.x},${cell4.y}`));
  let score = -enemyHp2(state) * 10 + mechHp(state) * 8 + buildingHp(state) * 6;
  for (const unit of state.mechs) {
    if (unit.hp <= 0) continue;
    if (threat2.has(`${unit.pos.x},${unit.pos.y}`)) score -= 4;
    if (cover.has(`${unit.pos.x},${unit.pos.y}`)) score += 2;
  }
  for (const status of state.statusEncounter?.statuses ?? []) {
    if (status.remainingTurns > 0 && (status.kind === "freeze" || status.kind === "stun")) score -= 3;
  }
  if (state.mission) {
    const alive = state.mechs.filter((unit) => unit.hp > 0);
    if (alive.length) score += Math.max(0, 12 - Math.min(...alive.map((unit) => manh(unit.pos, state.mission.target)))) * 2;
  }
  return score;
}
function restrictions(state, id3) {
  return state.statusEncounter ? statusBlocks(state.statusEncounter.statuses, id3) ?? { move: false, action: false } : { move: false, action: false };
}
function nearestEnemy(state, from) {
  const cells = [];
  if (state.boss.hp > 0) cells.push(state.boss.anchor);
  for (const raider of state.raiders) if (raider.hp > 0) cells.push(raider.pos);
  return cells.length ? Math.min(...cells.map((cell4) => manh(from, cell4))) : 0;
}
function trial(turn, input) {
  return turn.trial({ ...input, id: `policy-${input.kind}`, revision: turn.snapshot().match.revision });
}
function nextCommand(authority) {
  const snapshot = authority.snapshot(), state = snapshot.match;
  if (state.outcome || state.phase !== "player_plan") return { kind: "end" };
  const baseline = stateValue(state);
  let bestAct = null;
  for (const id3 of MECH_IDS) {
    if (!mech(state, id3) || !snapshot.rights[id3]?.action || restrictions(state, id3).action) continue;
    for (const action of legalActions(state, id3)) {
      if (action.kind === "skip") continue;
      const result = trial(authority, { kind: "act", mech: id3, action });
      if (!result.ok) continue;
      const score = stateValue(result.snapshot.match);
      if (score > baseline && (!bestAct || score > bestAct.score)) bestAct = { intent: { kind: "act", mech: id3, action }, score };
    }
  }
  if (bestAct) return bestAct.intent;
  let bestMove = null;
  for (const id3 of MECH_IDS) {
    const unit = mech(state, id3);
    if (!unit || !snapshot.rights[id3]?.move || restrictions(state, id3).move) continue;
    const approach = nearestEnemy(state, unit.pos);
    for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) {
      const to = { x, y };
      if (to.x === unit.pos.x && to.y === unit.pos.y) continue;
      if (occupant(state, to) !== "empty") continue;
      const distance2 = pathDistance(state, unit.pos, to, id3, { alliesPass: true });
      if (distance2 === null || distance2 > moveBudget(id3)) continue;
      const result = trial(authority, { kind: "move", mech: id3, to });
      if (!result.ok) continue;
      const gain = approach - nearestEnemy(result.snapshot.match, to);
      const score = stateValue(result.snapshot.match);
      if (gain <= 0 && score <= baseline) continue;
      const total = score + gain * 2;
      if (!bestMove || total > bestMove.score) bestMove = { intent: { kind: "move", mech: id3, to }, score: total };
    }
  }
  return bestMove?.intent ?? { kind: "end" };
}

// src/ai/coordinatedPolicy.ts
var MAX_PLANS = 256;
function optionsFor2(state, id3) {
  if (!mech(state, id3)) return [];
  if (state.statusEncounter && statusBlocks(state.statusEncounter.statuses, id3)?.action) return [];
  return legalActions(state, id3).filter((action, index, list) => list.findIndex((other) => JSON.stringify(other) === JSON.stringify(action)) === index);
}
function nextCoordinatedCommand(authority) {
  const snapshot = authority.snapshot(), state = snapshot.match;
  if (state.outcome || state.phase !== "player_plan") return { kind: "end" };
  const actors = MECH_IDS.filter((id3) => snapshot.rights[id3]?.action && optionsFor2(state, id3).length > 0);
  if (actors.length === 0) return nextCommand(authority);
  const groups = actors.map((id3) => optionsFor2(state, id3));
  const baseline = stateValue(state);
  let best = null;
  let plans = 0;
  const walk = (index, branch, intents) => {
    if (plans >= MAX_PLANS) return;
    if (index === actors.length) {
      plans++;
      if (!branch.snapshot().match.outcome) {
        const revision2 = branch.snapshot().match.revision;
        const ended = branch.execute({ kind: "end", id: "coord-end", revision: revision2, confirmUnused: true });
        if (!ended.ok) return;
        const score2 = stateValue(ended.snapshot.match);
        if (score2 > baseline && (!best || score2 > best.score)) best = { intents, score: score2 };
        return;
      }
      const score = stateValue(branch.snapshot().match);
      if (score > baseline && (!best || score > best.score)) best = { intents, score };
      return;
    }
    for (const action of groups[index]) {
      const next = branch.branch();
      const revision2 = next.snapshot().match.revision;
      const result = next.execute({ kind: "act", id: `coord-${index}`, revision: revision2, mech: actors[index], action });
      if (result.ok) walk(index + 1, next, [...intents, { kind: "act", mech: actors[index], action }]);
    }
  };
  walk(0, authority.branch(), []);
  const chosen = best;
  return chosen ? chosen.intents[0] : nextCommand(authority);
}

// src/ai/beamPolicy.ts
function blocked(state, id3) {
  return state.statusEncounter ? statusBlocks(state.statusEncounter.statuses, id3) ?? { move: false, action: false } : { move: false, action: false };
}
function nearestEnemy2(state, from) {
  const cells = [];
  if (state.boss.hp > 0) cells.push(state.boss.anchor);
  for (const raider of state.raiders) if (raider.hp > 0) cells.push(raider.pos);
  return cells.length ? Math.min(...cells.map((cell4) => manh(from, cell4))) : 0;
}
function positional(state) {
  let total = 0;
  for (const id3 of MECH_IDS) {
    const unit = mech(state, id3);
    if (unit && unit.hp > 0) total += nearestEnemy2(state, unit.pos);
  }
  return -total * 0.25;
}
function heuristic(state) {
  return stateValue(state) + positional(state);
}
function terminal(turn) {
  const snapshot = turn.snapshot();
  if (snapshot.match.outcome) return true;
  return !MECH_IDS.some((id3) => snapshot.rights[id3]?.move || snapshot.rights[id3]?.action);
}
function candidates(state, moveCandidates) {
  const out = [];
  for (const id3 of MECH_IDS) {
    const unit = mech(state, id3);
    if (!unit || unit.hp <= 0) continue;
    const limit = blocked(state, id3);
    if (!limit.action) {
      for (const action of legalActions(state, id3)) {
        if (action.kind === "skip") continue;
        out.push({ kind: "act", mech: id3, action });
      }
    }
    if (!limit.move) {
      const moves = [];
      const before = nearestEnemy2(state, unit.pos);
      for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) {
        const to = { x, y };
        if (to.x === unit.pos.x && to.y === unit.pos.y) continue;
        if (occupant(state, to) !== "empty") continue;
        const distance2 = pathDistance(state, unit.pos, to, id3, { alliesPass: true });
        if (distance2 === null || distance2 > moveBudget(id3)) continue;
        moves.push({ to, gain: before - nearestEnemy2(state, to) });
      }
      moves.sort((a, b) => b.gain - a.gain || a.to.y - b.to.y || a.to.x - b.to.x);
      for (const move of moves.slice(0, moveCandidates)) out.push({ kind: "move", mech: id3, to: move.to });
    }
  }
  return out;
}
function execute(turn, intent, serial) {
  const revision2 = turn.snapshot().match.revision;
  const command = intent.kind === "end" ? { kind: "end", confirmUnused: true, id: `beam-${serial}`, revision: revision2 } : { ...intent, id: `beam-${serial}`, revision: revision2 };
  return turn.execute(command);
}
function lookahead(turn) {
  const state = turn.snapshot().match;
  if (state.outcome) return heuristic(state);
  const leaf = turn.branch();
  const revision2 = leaf.snapshot().match.revision;
  const ended = leaf.execute({ kind: "end", id: "beam-end", revision: revision2, confirmUnused: true });
  return ended.ok ? heuristic(ended.snapshot.match) : -Infinity;
}
function nextBeamCommand(authority, options = {}) {
  const beamWidth = Math.max(1, Math.min(8, options.beamWidth ?? 4));
  const maxDepth = Math.max(1, Math.min(10, options.maxDepth ?? 8));
  const moveCandidates = Math.max(0, Math.min(6, options.moveCandidates ?? 3));
  const root = authority.snapshot();
  if (root.match.outcome || root.match.phase !== "player_plan") return { kind: "end" };
  const baseline = heuristic(root.match);
  let beam = [{ turn: authority.branch(), intents: [], score: baseline }];
  let best = null;
  let serial = 0;
  for (let depth = 0; depth < maxDepth; depth++) {
    const expanded = [];
    for (const node of beam) {
      if (node.turn.snapshot().match.outcome) continue;
      for (const intent of candidates(node.turn.snapshot().match, moveCandidates)) {
        const turn = node.turn.branch();
        if (!execute(turn, intent, ++serial).ok) continue;
        expanded.push({ turn, intents: [...node.intents, intent], score: heuristic(turn.snapshot().match) });
      }
    }
    if (expanded.length === 0) break;
    expanded.sort((a, b) => b.score - a.score || a.intents.length - b.intents.length);
    beam = expanded.slice(0, beamWidth);
    for (const node of beam) {
      if (!terminal(node.turn) && depth < maxDepth - 1) continue;
      const score = lookahead(node.turn);
      if (score > baseline && (!best || score > best.score)) best = { intents: node.intents, score };
    }
  }
  const chosen = best;
  return chosen ? chosen.intents[0] : nextCommand(authority);
}

// src/ai/difficulty.ts
function policyFor(difficulty) {
  if (difficulty === "greedy") return nextCommand;
  if (difficulty === "coordinated") return nextCoordinatedCommand;
  return nextBeamCommand;
}

// src/enemy/plannerV2.ts
var adjacent = (anchor) => {
  const out = [];
  for (let y = anchor.y - 1; y <= anchor.y + 1; y++) for (let x = anchor.x - 1; x <= anchor.x + 1; x++) {
    const cell4 = { x, y };
    if (inb(cell4) && !(x === anchor.x && y === anchor.y)) out.push(cell4);
  }
  return out;
};
var cardinal = (cell4) => [{ x: cell4.x + 1, y: cell4.y }, { x: cell4.x - 1, y: cell4.y }, { x: cell4.x, y: cell4.y + 1 }, { x: cell4.x, y: cell4.y - 1 }].filter(inb);
function raiderStrike(state, pos) {
  const targets = cardinal(pos).filter((cell4) => occupant(state, cell4) !== "empty");
  if (targets.length === 0) return null;
  const target = targets.sort((a, b) => occupant(state, a) === "building" ? -1 : occupant(state, b) === "building" ? 1 : 0)[0];
  return { skillId: "smash", local: [{ x: target.x - pos.x, y: target.y - pos.y }], projected: [target], cdSweep: 0, status: "planned" };
}
function intentFor(plan, skill, cells) {
  const anchor = plan.boss.anchor;
  return {
    ...plan.boss.intent ?? { cdSweep: plan.boss.cdSweep, local: [], projected: [], status: "planned" },
    skillId: skill,
    local: cells.map((cell4) => ({ x: cell4.x - anchor.x, y: cell4.y - anchor.y })),
    projected: cells.filter(inb),
    status: cells.every(inb) ? "planned" : "void",
    cdSweep: plan.boss.cdSweep
  };
}
function candidates2(base, state) {
  const out = [base];
  const anchor = base.boss.anchor;
  if (state.monsterContent) return out;
  const planned = base.boss.intent?.skillId;
  if (!planned || planned === "smash") {
    for (const cell4 of adjacent(anchor)) out.push({ ...base, boss: { ...base.boss, intent: intentFor(base, "smash", [cell4]) } });
  }
  if (!planned || planned === "sweep") {
    const cells = adjacent(anchor);
    for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
      if (manh(cells[i], cells[j]) > 2) continue;
      out.push({ ...base, boss: { ...base.boss, intent: intentFor(base, "sweep", [cells[i], cells[j]]) } });
    }
  }
  const raiderVariants = out.map((plan) => {
    let plans = [plan];
    for (const raider of plan.raiders) {
      const options = [];
      for (const cell4 of adjacent(raider.pos)) {
        if (occupant(state, cell4) === "empty") continue;
        const intent = { skillId: "smash", local: [{ x: cell4.x - raider.pos.x, y: cell4.y - raider.pos.y }], projected: [cell4], cdSweep: 0, status: "planned" };
        options.push({ ...plan, raiders: plan.raiders.map((item) => item.id === raider.id ? { ...item, intent } : item) });
      }
      for (const to of cardinal(raider.pos)) {
        if (occupant(state, to) !== "empty") continue;
        options.push({ ...plan, raiders: plan.raiders.map((item) => item.id === raider.id ? { ...item, pos: to, intent: raiderStrike(state, to) } : item) });
      }
      plans = plans.flatMap((item) => [item, ...options.slice(0, 3)]);
    }
    return plans;
  }).flat();
  return [...out, ...raiderVariants].slice(0, 32);
}
function evaluate(initial, plan, afterEnemy) {
  const hp = (state) => state.mechs.reduce((sum, unit) => sum + unit.hp, 0);
  const buildings = (state) => state.buildings.reduce((sum, building) => sum + building.hp, 0);
  const enemyHp3 = (state) => state.boss.hp + state.raiders.reduce((sum, raider) => sum + raider.hp, 0);
  const mechDamage = Math.max(0, hp(initial) - hp(afterEnemy));
  const buildingDamage2 = Math.max(0, buildings(initial) - buildings(afterEnemy));
  const projected = [...plan.boss.intent?.projected ?? [], ...plan.raiders.flatMap((raider) => raider.intent?.projected ?? [])];
  const coverage = projected.filter((cell4) => occupant(initial, cell4) !== "empty").length;
  const complexity = projected.length;
  return mechDamage * 12 + buildingDamage2 * 10 + enemyHp3(afterEnemy) * 4 + coverage * 2 - complexity * 0.5;
}
function playerResponse(state) {
  const turn = new SequentialTurn(state);
  let steps = 0;
  while (!turn.snapshot().match.outcome && steps < 10) {
    const intent = nextCommand(turn);
    if (intent.kind === "end") break;
    const revision2 = turn.snapshot().match.revision;
    const result = turn.execute({ ...intent, id: `baup-player-${steps}`, revision: revision2 });
    if (!result.ok) break;
    steps++;
  }
  return turn.snapshot().match;
}
function simulate(state, plan) {
  const after = structuredClone(state);
  if (!applyEnemyPlan(after, plan)) throw new Error("baup_plan_rejected");
  beginEnemyPhase(after);
  resolveEnemyPhase(after, { capturePresentation: false });
  return after;
}
var baupEnemyPlanner = {
  policy: "baup:v1",
  plan(state) {
    const base = scriptedEnemyPlanner.plan(state);
    const ranked = [];
    for (const candidate of candidates2(base, state)) {
      try {
        const after = simulate(state, candidate);
        ranked.push({ plan: candidate, after, score: evaluate(state, candidate, after) });
      } catch {
      }
    }
    ranked.sort((a, b) => b.score - a.score);
    let best = null;
    for (const entry of ranked.slice(0, 8)) {
      try {
        const afterPlayer = playerResponse(structuredClone(entry.after));
        const score = entry.score - stateValue(afterPlayer) * 0.15;
        if (!best || score > best.score) best = { plan: entry.plan, score };
      } catch {
      }
    }
    return best?.plan ?? ranked[0]?.plan ?? base;
  }
};

// src/enemy/policy.ts
function enemyPlannerFor(policy) {
  return policy === "baup" ? baupEnemyPlanner : scriptedEnemyPlanner;
}

// src/contracts/sequentialTransport.ts
var SEQUENTIAL_NET_PROTOCOL = "mecha-net:v2";

// src/session/SequentialMatchSession.ts
function restoreSequentialSnapshot(snapshot) {
  if (snapshot.protocol !== SEQUENTIAL_NET_PROTOCOL || snapshot.ruleset !== "mecha-v1.5" || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) throw new Error("invalid_sequential_snapshot");
  const turn = new SequentialTurn(structuredClone(snapshot.initial), { enemyPlanner: enemyPlannerFor(snapshot.enemyPolicy ?? "scripted") });
  for (const command of snapshot.commands) {
    const result = turn.execute(command);
    if (!result.ok) throw new Error(`invalid_sequential_snapshot:${result.reason}`);
  }
  if (turn.snapshot().match.revision !== snapshot.revision) throw new Error("invalid_sequential_snapshot_revision");
  return turn;
}

// src/sequentialDurable.ts
var SequentialDurableAuthority = class {
  initial;
  session;
  store;
  enemyPolicy;
  busy = false;
  uncertain = false;
  constructor(initial, records, store, enemyPolicy = "baup") {
    this.initial = structuredClone(initial);
    this.session = SequentialTurn.replay(this.initial, records, { enemyPlanner: enemyPlannerFor(enemyPolicy) });
    this.store = store;
    this.enemyPolicy = enemyPolicy;
  }
  snapshot() {
    return this.session.snapshot();
  }
  records() {
    return this.session.records();
  }
  recordCount() {
    return this.session.recordCount();
  }
  needsReload() {
    return this.uncertain;
  }
  invalidate() {
    this.uncertain = true;
  }
  async execute(command) {
    if (this.uncertain) return { ok: false, reason: "storage_unconfirmed" };
    if (this.busy) return { ok: false, reason: "busy" };
    this.busy = true;
    try {
      const old = this.session.snapshot(), records = this.session.records();
      const candidate = SequentialTurn.replay(this.initial, records, { enemyPlanner: enemyPlannerFor(this.enemyPolicy) });
      const result = candidate.execute(command);
      if (!result.ok) return result;
      const next = candidate.records();
      if (next.length === records.length) return result;
      try {
        await this.store.commit(old.match.revision, next);
      } catch {
        this.uncertain = true;
        return { ok: false, reason: "storage_unconfirmed" };
      }
      this.session = candidate;
      return result;
    } finally {
      this.busy = false;
    }
  }
};

// src/sequentialController.ts
var copy2 = (value) => structuredClone(value);
var SequentialController = class {
  state;
  authority;
  selected = "Assault";
  placements = [];
  deploymentHistory = [];
  openingPlacements = null;
  presentation = null;
  error = null;
  durable = null;
  saving = false;
  serial = 0;
  listeners = /* @__PURE__ */ new Set();
  deploymentStart;
  view;
  enemyPolicy;
  constructor(initial, options = {}) {
    this.enemyPolicy = options.enemyPolicy ?? "baup";
    if (initial.ruleset !== BUILDING_COLLISION_RULESET || initial.outcome || !["deployment", "player_plan"].includes(initial.phase)) throw new Error("invalid_sequential_controller_start");
    if (initial.statusEncounter !== void 0 && (initial.statusEncounter?.schema !== "mecha-status-encounter:v1" || !Array.isArray(initial.statusEncounter.statuses) || initial.statusEncounter.statuses.length !== 0 || !catalogSupports(initial.monsterContent?.speciesId, "mecha-v1.5") || initial.monsterContent?.contentVersion !== 1 || initial.mission !== void 0)) throw new Error("status_encounter_not_available");
    this.state = copy2(initial);
    this.deploymentStart = initial.phase === "deployment" ? copy2(initial) : null;
    this.authority = initial.phase === "player_plan" ? new SequentialTurn(initial, { enemyPlanner: enemyPlannerFor(this.enemyPolicy) }) : null;
    this.initial = this.authority ? copy2(initial) : null;
    this.rebuild();
  }
  getState = () => this.view;
  /** Replace the live authority with a verified handoff snapshot; used when remote stops. */
  replaceFromSnapshot(snapshot) {
    const turn = restoreSequentialSnapshot(snapshot);
    this.durable?.invalidate();
    this.durable = null;
    this.enemyPolicy = snapshot.enemyPolicy ?? this.enemyPolicy;
    this.state = copy2(turn.snapshot().match);
    this.authority = turn;
    this.initial = copy2(snapshot.initial);
    this.openingPlacements = copy2(snapshot.placements);
    this.presentation = null;
    this.error = null;
    this.publish();
  }
  /** Deterministic one-step suggestion; never mutates the live authority. */
  suggest(difficulty = "beam") {
    if (!this.authority || this.presentation || this.saving || this.durable?.needsReload() || this.state.outcome || this.state.phase !== "player_plan") return null;
    const intent = policyFor(difficulty)(this.authority);
    return intent.kind === "end" ? { kind: "end", confirmUnused: true } : intent;
  }
  /** Execute one suggested v1.5 command through the same local or durable authority as manual play. */
  autoStep(difficulty = "beam") {
    const command = this.suggest(difficulty);
    if (!command) return false;
    if (this.durable) void this.executeDurable(command);
    else this.execute(command);
    return true;
  }
  subscribe = (fn) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  rebuild() {
    const deployment = this.state.phase === "deployment", authority = this.authority?.snapshot();
    const undoMech = this.authority?.undoMech() ?? null;
    this.view = {
      match: copy2(this.state),
      selected: this.selected,
      placements: deployment ? copy2(this.placements) : null,
      deployable: deployment ? deployableCells(this.state) : [],
      canConfirmDeployment: deployment && validateDeployPlan(this.state, { revision: this.state.revision, placements: this.placements }).ok,
      canUndoPlacement: deployment && this.deploymentHistory.length > 0,
      rights: authority?.rights ?? null,
      canUndo: undoMech === this.selected,
      undoMech,
      resetUsed: authority?.resetUsed ?? false,
      activity: this.authority?.turnActivity() ?? null,
      openingPlacements: copy2(this.openingPlacements),
      presentation: this.presentation ? copy2(this.presentation) : null,
      error: this.error,
      persistence: this.saving ? "saving" : this.durable?.needsReload() ? "unconfirmed" : this.durable ? "ready" : "inactive"
    };
  }
  publish() {
    this.rebuild();
    for (const fn of [...this.listeners]) fn();
  }
  select(id3) {
    if (this.presentation || this.saving || this.durable?.needsReload() || !mech(this.state, id3)) return;
    this.selected = id3;
    this.error = null;
    this.publish();
  }
  place(id3, cell4) {
    if (this.state.phase !== "deployment" || this.presentation || !mech(this.state, id3)) return;
    const fault = deploymentCellFault(this.state, cell4);
    if (fault) {
      this.error = fault.code;
      this.publish();
      return;
    }
    const next = copy2(this.placements), current = next.find((p) => p.mechId === id3), occupant2 = next.find((p) => p.mechId !== id3 && eq2(p.pos, cell4));
    if (current && eq2(current.pos, cell4)) {
      this.selected = id3;
      this.error = null;
      this.publish();
      return;
    }
    if (occupant2 && !current) {
      this.error = "duplicate_cell";
      this.publish();
      return;
    }
    if (occupant2 && current) occupant2.pos = { ...current.pos };
    if (current) current.pos = { ...cell4 };
    else next.push({ mechId: id3, pos: { ...cell4 } });
    this.deploymentHistory.push(copy2(this.placements));
    this.placements = next;
    this.selected = id3;
    this.error = null;
    this.publish();
  }
  undoPlacement() {
    if (this.state.phase !== "deployment" || !this.deploymentHistory.length || this.presentation) return;
    this.placements = this.deploymentHistory.pop();
    this.error = null;
    this.publish();
  }
  resetPlacement() {
    if (this.state.phase !== "deployment" || !this.placements.length || this.presentation || this.saving) return;
    this.deploymentHistory.push(copy2(this.placements));
    this.placements = [];
    this.error = null;
    this.publish();
  }
  confirmDeployment() {
    if (this.state.phase !== "deployment" || this.presentation) return;
    const result = applyDeployPlan(this.state, { revision: this.state.revision, placements: this.placements });
    if (!result.ok) {
      this.error = result.fault.code;
      this.publish();
      return;
    }
    this.openingPlacements = copy2(this.placements);
    this.state = result.state;
    this.authority = result.state.outcome ? null : new SequentialTurn(result.state, { enemyPlanner: enemyPlannerFor(this.enemyPolicy) });
    this.initial = this.authority ? copy2(result.state) : null;
    this.placements = [];
    this.deploymentHistory = [];
    this.error = null;
    this.publish();
  }
  commandInput(input) {
    if (input.kind !== "undo") return input;
    if (input.mech !== this.selected || input.mech !== this.authority?.undoMech()) return null;
    return { kind: "undo" };
  }
  /** Validate against a detached trial fork; never change current state or event sink. */
  preview(input) {
    if (!this.authority || this.presentation || this.saving || this.durable?.needsReload()) return null;
    const command = this.commandInput(input);
    return command ? this.authority.trial({ ...command, id: `preview-${this.serial}`, revision: this.state.revision }) : null;
  }
  initial = null;
  authorityInitial() {
    if (!this.initial) throw new Error("sequential_initial_unavailable");
    return this.initial;
  }
  execute(input) {
    if (!this.authority || this.presentation || this.durable) return;
    const command = this.commandInput(input);
    if (!command) return;
    const before = copy2(this.state);
    const result = this.authority.execute({ ...command, id: `local-${++this.serial}`, revision: this.state.revision });
    if (!result.ok) {
      this.error = result.reason;
      this.publish();
      return;
    }
    this.state = result.snapshot.match;
    this.presentation = result.events.length ? { before, events: result.events, stages: result.presentationStages } : null;
    this.error = null;
    this.publish();
  }
  finishPresentation() {
    if (this.presentation) {
      this.presentation = null;
      this.publish();
    }
  }
  /** Install write-ahead storage only after the opening or checkpoint is verified. */
  attachDurable(store) {
    if (!this.authority || !this.initial || this.presentation || this.saving || this.durable) return false;
    try {
      const records = this.authority.records();
      if (records.some((record, index) => record.command.id !== `c${index}`)) return false;
      this.durable = new SequentialDurableAuthority(this.initial, records, store, this.enemyPolicy);
      this.publish();
      return true;
    } catch {
      return false;
    }
  }
  async executeDurable(input) {
    if (!this.durable || !this.authority || this.presentation || this.saving || this.durable.needsReload()) return;
    const command = this.commandInput(input);
    if (!command) return;
    const before = copy2(this.state), revision2 = this.state.revision;
    this.saving = true;
    this.error = null;
    this.publish();
    try {
      const result = await this.durable.execute({ ...command, id: `c${this.durable.recordCount()}`, revision: revision2 });
      if (!result.ok) {
        this.error = result.reason;
        return;
      }
      this.authority = SequentialTurn.replay(this.authorityInitial(), this.durable.records(), { enemyPlanner: enemyPlannerFor(this.enemyPolicy) });
      this.state = result.snapshot.match;
      this.presentation = result.events.length ? { before, events: result.events, stages: result.presentationStages } : null;
    } catch {
      this.durable.invalidate();
      this.error = "storage_unconfirmed";
    } finally {
      this.saving = false;
      this.publish();
    }
  }
  records() {
    return this.authority?.records() ?? [];
  }
  hasReplayEvidence() {
    return Boolean(this.openingPlacements && this.initial && this.authority?.recordCount());
  }
  restartDeployment() {
    if (!this.deploymentStart || this.saving) return false;
    this.state = copy2(this.deploymentStart);
    this.authority = null;
    this.durable = null;
    this.initial = null;
    this.openingPlacements = null;
    this.placements = [];
    this.deploymentHistory = [];
    this.presentation = null;
    this.serial = 0;
    this.error = null;
    this.selected = "Assault";
    this.publish();
    return true;
  }
  /** Reconstruct the whole authority before replacing the live match. */
  canRestore(evidence) {
    if (!this.deploymentStart || this.presentation || this.saving) return false;
    try {
      const deployed = applyDeployPlan(this.deploymentStart, { revision: this.deploymentStart.revision, placements: evidence.placements });
      if (!deployed.ok || canonicalJson(deployed.state) !== canonicalJson(evidence.initial)) return false;
      const snapshot = SequentialTurn.replay(evidence.initial, evidence.records, { enemyPlanner: enemyPlannerFor(evidence.enemyPolicy ?? this.enemyPolicy) }).snapshot();
      return !snapshot.match.outcome && snapshot.match.phase === "player_plan" && evidence.records.every((record) => {
        const match = /^local-(\d+)$/.exec(record.command.id);
        return !match || Number.isSafeInteger(Number(match[1])) && Number(match[1]) < Number.MAX_SAFE_INTEGER;
      });
    } catch {
      return false;
    }
  }
  restore(evidence) {
    if (!this.deploymentStart || this.presentation || this.saving) return false;
    try {
      const deployed = applyDeployPlan(this.deploymentStart, { revision: this.deploymentStart.revision, placements: evidence.placements });
      if (!deployed.ok || canonicalJson(deployed.state) !== canonicalJson(evidence.initial)) return false;
      const policy = evidence.enemyPolicy ?? this.enemyPolicy;
      const session = SequentialTurn.replay(evidence.initial, evidence.records, { enemyPlanner: enemyPlannerFor(policy) });
      const snapshot = session.snapshot();
      if (snapshot.match.outcome || snapshot.match.phase !== "player_plan") return false;
      let serial = 0;
      for (const record of evidence.records) {
        const match = /^local-(\d+)$/.exec(record.command.id);
        if (!match) continue;
        const value = Number(match[1]);
        if (!Number.isSafeInteger(value) || value >= Number.MAX_SAFE_INTEGER) return false;
        serial = Math.max(serial, value);
      }
      this.enemyPolicy = policy;
      this.initial = copy2(evidence.initial);
      this.openingPlacements = copy2(evidence.placements);
      this.authority = session;
      this.durable = null;
      this.state = snapshot.match;
      this.serial = serial;
      this.placements = [];
      this.deploymentHistory = [];
      this.presentation = null;
      this.error = null;
      this.selected = this.state.mechs.find((unit) => unit.hp > 0)?.id ?? "Assault";
      this.publish();
      return true;
    } catch {
      return false;
    }
  }
  /** Return a detached opening and committed commands, never a mutable authority reference. */
  replayEvidence() {
    if (!this.initial || !this.openingPlacements || !this.authority) return null;
    return { placements: copy2(this.openingPlacements), initial: copy2(this.initial), records: this.authority.records(), enemyPolicy: this.enemyPolicy };
  }
};

// src/sequentialReplay.ts
var SCHEMA = "mecha-sequential-replay:v1";
var STATUS_SCHEMA = "mecha-sequential-replay:v2";
var MAX_BYTES = 4e4;
var MAX_COMMANDS = 512;
var fail = () => {
  throw new Error("invalid_sequential_archive");
};
var obj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var fields = (v, keys) => Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
var hash = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
async function digest(value) {
  if (!globalThis.crypto?.subtle) throw new Error("sequential_archive_crypto_unavailable");
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const hashBytes = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hashBytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
function archiveVersion(initial) {
  if (initial.statusEncounter === void 0) return "v1";
  if (initial.ruleset !== "mecha-v1.5" || initial.statusEncounter.schema !== "mecha-status-encounter:v1" || !Array.isArray(initial.statusEncounter.statuses) || initial.statusEncounter.statuses.length !== 0 || !["spore_leaper", "flux_lancer", "prism_warden", "gravity_core"].includes(initial.monsterContent?.speciesId ?? "") || initial.monsterContent?.contentVersion !== 1) return fail();
  return "v2";
}
function mapTarget(command, state, direction) {
  const copy3 = structuredClone(command);
  if (copy3.kind !== "act" || copy3.action.kind === "skip" || copy3.action.kind === "repair" || copy3.action.target === void 0 || copy3.action.target === "boss") return copy3;
  const target = copy3.action.target;
  if (direction === "encode") {
    const index = state.raiders.findIndex((raider) => raider.id === target);
    if (index < 0 || index > 1023) return fail();
    copy3.action.target = `r${index}`;
  } else {
    if (!/^r(?:0|[1-9][0-9]{0,3})$/.test(target)) return fail();
    const raider = state.raiders[Number(target.slice(1))];
    if (!raider) return fail();
    copy3.action.target = raider.id;
  }
  return copy3;
}
async function createSequentialArchive(initial, records, enemyPolicy = "scripted") {
  if (!Array.isArray(records) || records.length > MAX_COMMANDS) return fail();
  const version = archiveVersion(initial);
  const session = new SequentialTurn(initial, { enemyPlanner: enemyPlannerFor(enemyPolicy) }), entries = [], seen = /* @__PURE__ */ new Set();
  for (const [index, record] of records.entries()) {
    if (!record || !validSequentialCommand(record.command) || seen.has(record.command.id)) return fail();
    seen.add(record.command.id);
    const saved = mapTarget(record.command, session.snapshot().match, "encode");
    saved.id = `c${index}`;
    const result = session.execute(record.command);
    if (!result.ok || result.snapshot.match.revision !== record.revision || canonicalJson(result.events) !== canonicalJson(record.events) || canonicalJson(result.snapshot) !== canonicalJson(record.snapshot) || canonicalJson(result.causalEvent) !== canonicalJson(record.causalEvent) || canonicalJson(result.presentationStages) !== canonicalJson(record.presentationStages)) return fail();
    entries.push({ command: saved, eventDigest: await digest(result.events) });
  }
  const archive = {
    schema: version === "v2" ? STATUS_SCHEMA : SCHEMA,
    ruleset: "mecha-v1.5",
    enemyPolicy,
    initialDigest: await digest(initial),
    finalDigest: await digest(session.snapshot()),
    entries,
    ...version === "v2" ? { statusRules: "mecha-status-encounter:v1" } : {}
  };
  const raw = JSON.stringify(archive);
  if (new TextEncoder().encode(raw).length > MAX_BYTES) return fail();
  return raw;
}
async function replaySequentialArchive(initial, raw) {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).length > MAX_BYTES) return fail();
  const version = archiveVersion(initial);
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return fail();
  }
  if (!obj(value)) return fail();
  const hasPolicy = Object.hasOwn(value, "enemyPolicy");
  const expected = ["schema", "ruleset", ...hasPolicy ? ["enemyPolicy"] : [], "initialDigest", "finalDigest", "entries", ...version === "v2" ? ["statusRules"] : []];
  if (!fields(value, expected) || value.schema !== (version === "v2" ? STATUS_SCHEMA : SCHEMA) || version === "v2" && value.statusRules !== "mecha-status-encounter:v1" || value.ruleset !== "mecha-v1.5" || hasPolicy && value.enemyPolicy !== "scripted" && value.enemyPolicy !== "baup" || !hash(value.initialDigest) || !hash(value.finalDigest) || !Array.isArray(value.entries) || value.entries.length > MAX_COMMANDS || await digest(initial) !== value.initialDigest) return fail();
  const session = new SequentialTurn(initial, { enemyPlanner: enemyPlannerFor(hasPolicy ? value.enemyPolicy : "scripted") });
  for (const [index, entry] of value.entries.entries()) {
    if (!obj(entry) || !fields(entry, ["command", "eventDigest"]) || !validSequentialCommand(entry.command) || entry.command.id !== `c${index}` || !hash(entry.eventDigest)) return fail();
    const command = mapTarget(entry.command, session.snapshot().match, "decode");
    const result = session.execute(command);
    if (!result.ok || await digest(result.events) !== entry.eventDigest) return fail();
  }
  if (await digest(session.snapshot()) !== value.finalDigest) return fail();
  return session;
}

// src/matchFromSite.ts
function matchFromSite(site, opts) {
  const { preset, script, difficulty, stake } = opts;
  const waves = opts.waves ?? (opts.ruleset === "mecha-v1.5" && opts.deployment && script === "siege" ? { count: 2, raidersPerWave: 1, spawns: [{ x: 1, y: 4 }, { x: 8, y: 4 }] } : void 0);
  return createMatch({
    preset,
    script,
    ruleset: opts.ruleset,
    difficulty,
    covers: [],
    terrain: site.terrain.map((row) => row.slice()),
    heights: site.heights.map((row) => row.slice()),
    assaultTerrainSafety: site.assaultTerrainSafety,
    // D2 = b（整改规格 §4，2026-10-26）：城市战场上每个脚本都带楼、都守楼。
    // 以前只有 siege/raid_ssw 带楼，砸砸扫和站桩砸击里城里画着的楼对规则不存在，机甲能穿楼而过。
    buildings: site.buildings.map((building) => ({ id: building.id, cells: building.cells.map((cell4) => ({ ...cell4 })) })),
    raiders: script === "siege" ? site.raiders.map((raider) => ({ id: raider.id, pos: { ...raider.pos } })) : [],
    mechs: site.mechs.map((mech2) => ({ id: mech2.id, pos: { ...mech2.pos } })),
    boss: { ...site.boss },
    // 场景楼/斜放楼不是掩体：走 obstacles，不走 covers（掩体可穿射、会被当目标）。
    obstacles: site.blocked.map((cell4) => ({ ...cell4 })),
    stake,
    deployment: opts.deployment,
    ...waves ? { waves } : {},
    mission: opts.mission,
    ...opts.monsterContent === void 0 ? {} : { monsterContent: opts.monsterContent },
    // City generation already declares its rear spawn band (rows 6–9).
    // Include its furthest-forward spawn row; do not search/expand after validation.
    deployZone: rearDeployZone(Math.min(8, ...site.mechs.map((m) => m.pos.y)))
  });
}

// src/sequentialReplayBundle.ts
var SCHEMA2 = "mecha-sequential-bundle:v1";
var STATUS_SCHEMA2 = "mecha-sequential-bundle:v2";
var MAX_BYTES2 = 4e4;
var fail2 = () => {
  throw new Error("invalid_sequential_bundle");
};
var object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var fields2 = (v, names) => Object.keys(v).length === names.length && names.every((k) => Object.hasOwn(v, k));
var cell3 = (v) => object(v) && fields2(v, ["x", "y"]) && Number.isInteger(v.x) && Number.isInteger(v.y) && v.x >= 0 && v.x < BOARD && v.y >= 0 && v.y < BOARD;
function validOpening(v, status) {
  if (!object(v) || !fields2(v, status ? ["preset", "script", "placements", "encounter"] : ["preset", "script", "placements"]) || v.preset !== "covers_sparse_mid" || v.script !== "siege" || !Array.isArray(v.placements) || v.placements.length !== MECH_IDS.length) return false;
  if (status && (!object(v.encounter) || !fields2(v.encounter, ["speciesId", "contentVersion", "statusRules"]) || typeof v.encounter.speciesId !== "string" || !isStatusSpecies(v.encounter.speciesId) || v.encounter.contentVersion !== 1 || v.encounter.statusRules !== "mecha-status-encounter:v1")) return false;
  const ids2 = /* @__PURE__ */ new Set(), positions = /* @__PURE__ */ new Set();
  for (const p of v.placements) {
    if (!object(p) || !fields2(p, ["mechId", "pos"]) || typeof p.mechId !== "string" || !MECH_IDS.includes(p.mechId) || !cell3(p.pos)) return false;
    ids2.add(p.mechId);
    positions.add(`${p.pos.x},${p.pos.y}`);
  }
  return ids2.size === MECH_IDS.length && positions.size === MECH_IDS.length;
}
async function digest2(value) {
  if (!globalThis.crypto?.subtle) throw new Error("sequential_archive_crypto_unavailable");
  const result = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value)));
  return Array.from(new Uint8Array(result), (b) => b.toString(16).padStart(2, "0")).join("");
}
function statusDeploymentFromSite(site, speciesId) {
  if (!isStatusSpecies(speciesId)) return fail2();
  const state = matchFromSite(site, { ruleset: "mecha-v1.5", preset: "covers_sparse_mid", script: "siege", deployment: true, monsterContent: { speciesId, contentVersion: 1 } });
  state.statusEncounter = { schema: "mecha-status-encounter:v1", statuses: [] };
  return state;
}
function openingState(site, opening) {
  const pending = opening.encounter ? statusDeploymentFromSite(site, opening.encounter.speciesId) : matchFromSite(site, { ruleset: "mecha-v1.5", preset: opening.preset, script: opening.script, deployment: true });
  const deployed = applyDeployPlan(pending, { revision: pending.revision, placements: opening.placements });
  if (!deployed.ok || deployed.state.outcome || deployed.state.phase !== "player_plan") return fail2();
  return deployed.state;
}
async function createSequentialReplayBundle(site, evidence) {
  const savedSite = structuredClone(site), status = evidence.initial.statusEncounter !== void 0;
  const opening = {
    preset: "covers_sparse_mid",
    script: "siege",
    placements: structuredClone(evidence.placements),
    ...status ? { encounter: { speciesId: evidence.initial.monsterContent?.speciesId, contentVersion: 1, statusRules: "mecha-status-encounter:v1" } } : {}
  };
  if (!validOpening(opening, status) || !Array.isArray(evidence.records)) return fail2();
  const initial = openingState(savedSite, opening);
  if (canonicalJson(initial) !== canonicalJson(evidence.initial)) return fail2();
  const replay = JSON.parse(await createSequentialArchive(initial, evidence.records, evidence.enemyPolicy ?? "scripted"));
  const bundle = { schema: status ? STATUS_SCHEMA2 : SCHEMA2, ruleset: "mecha-v1.5", siteDigest: await digest2(savedSite), opening, replay };
  const raw = JSON.stringify(bundle);
  if (new TextEncoder().encode(raw).length > MAX_BYTES2) return fail2();
  return raw;
}
async function restoreSequentialReplayBundle(site, raw) {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).length > MAX_BYTES2) return fail2();
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return fail2();
  }
  if (!object(value) || !fields2(value, ["schema", "ruleset", "siteDigest", "opening", "replay"]) || value.schema !== SCHEMA2 && value.schema !== STATUS_SCHEMA2 || value.ruleset !== "mecha-v1.5" || typeof value.siteDigest !== "string" || !/^[0-9a-f]{64}$/.test(value.siteDigest) || !validOpening(value.opening, value.schema === STATUS_SCHEMA2) || !object(value.replay) || !Array.isArray(value.replay.entries)) return fail2();
  const savedSite = structuredClone(site);
  if (await digest2(savedSite) !== value.siteDigest) return fail2();
  const initial = openingState(savedSite, value.opening);
  const session = await replaySequentialArchive(initial, JSON.stringify(value.replay));
  return { initial, placements: structuredClone(value.opening.placements), session, enemyPolicy: value.replay.enemyPolicy ?? "scripted" };
}

// src/contracts/arena.ts
function remoteArenaFromSite(site, input) {
  return {
    schema: "mecha-arena:v1",
    arenaId: input.arenaId,
    sourceRevision: input.sourceRevision,
    ruleset: GDD_RULESET,
    originX: site.originX,
    originZ: site.originZ,
    yaw: site.yaw,
    cellW: site.cellW,
    cellD: site.cellD,
    terrain: site.terrain.map((row) => row.slice()),
    heights: site.heights.map((row) => row.slice()),
    buildings: site.buildings.map((building, index) => ({
      id: `building-${String(index).padStart(4, "0")}`,
      cells: building.cells.map((cell4) => ({ ...cell4 })),
      x: building.x,
      z: building.z,
      yaw: building.yaw,
      ground: building.ground,
      height: building.height
    })),
    blocked: site.blocked.map((cell4) => ({ ...cell4 })),
    mechs: site.mechs.map((mech2) => ({ id: mech2.id, pos: { ...mech2.pos } })),
    boss: { ...site.boss },
    raiders: site.raiders.map((raider, index) => ({ id: `raider-${index}`, pos: { ...raider.pos } })),
    spawnSpread: site.spawnSpread
  };
}
function hasUnsupportedRemoteSummons(state) {
  return !Array.isArray(state.raiders) || state.raiders.some((raider) => !raider || typeof raider !== "object" || "summon" in raider);
}
function remoteStateFromSite(site, state) {
  if (["mission", "monsterContent", "statusEncounter", "corrode", "swarm", "neural", "waves"].some((key2) => Object.hasOwn(state, key2)) || Object.hasOwn(state.boss, "shield") || state.raiders.some((raider) => Object.hasOwn(raider, "role")) || hasUnsupportedRemoteSummons(state)) throw new Error("remote_match_unsupported");
  const safeIntent = (value) => !value || ["skillId", "local", "projected", "cdSweep", "status"].every((key2) => Object.hasOwn(value, key2)) && Object.keys(value).every((key2) => ["skillId", "local", "projected", "cdSweep", "status"].includes(key2));
  if (!safeIntent(state.boss.intent) || state.raiders.some((raider) => !safeIntent(raider.intent))) throw new Error("remote_match_unsupported");
  const cell4 = ({ x, y }) => ({ x, y });
  const intent = (value) => value && {
    skillId: value.skillId,
    local: value.local.map(cell4),
    projected: value.projected.map(cell4),
    cdSweep: value.cdSweep,
    status: value.status
  };
  const buildings = new Map(site.buildings.map((building, index) => [building.id, `building-${String(index).padStart(4, "0")}`]));
  return {
    ruleset: state.ruleset,
    preset: state.preset,
    script: state.script,
    ...state.difficulty ? { difficulty: state.difficulty } : {},
    covers: state.covers.map(cell4),
    obstacles: state.obstacles.map(cell4),
    terrain: state.terrain.map((row) => row.slice()),
    heights: state.heights.map((row) => row.slice()),
    ...state.assaultTerrainSafety ? { assaultTerrainSafety: {
      unsafeCells: state.assaultTerrainSafety.unsafeCells.map(cell4),
      unsafeEdges: state.assaultTerrainSafety.unsafeEdges.map((edge) => ({ from: cell4(edge.from), to: cell4(edge.to) }))
    } } : {},
    // Deployment is authority state, not the controller's unconfirmed draft.
    ...state.phase === "deployment" && state.deployment ? { deployment: {
      zone: state.deployment.zone.map(cell4),
      reservedCells: state.deployment.reservedCells.map(cell4)
    } } : {},
    buildings: state.buildings.map((building, index) => ({ id: buildings.get(building.id) ?? `other-building-${String(index).padStart(4, "0")}`, cells: building.cells.map(cell4), hp: building.hp, maxHp: building.maxHp })),
    stake: state.stake,
    raiders: state.raiders.map((raider, index) => ({ id: `raider-${String(index).padStart(4, "0")}`, pos: cell4(raider.pos), hp: raider.hp, intent: intent(raider.intent) })),
    mechs: state.mechs.map((mech2) => ({ id: mech2.id, pos: cell4(mech2.pos), hp: mech2.hp, cd: mech2.cd, skillUsed: mech2.skillUsed })),
    boss: { anchor: cell4(state.boss.anchor), hp: state.boss.hp, cdSweep: state.boss.cdSweep, cadence: state.boss.cadence, intent: intent(state.boss.intent) },
    turn: state.turn,
    phase: state.phase,
    revision: state.revision,
    outcome: state.outcome
  };
}
function pveMatchFromArena(arena, options) {
  const state = createMatch({
    preset: "covers_sparse_mid",
    script: options.script,
    difficulty: options.difficulty,
    covers: [],
    terrain: arena.terrain,
    heights: arena.heights,
    buildings: arena.buildings.map((building) => ({ id: building.id, cells: building.cells })),
    obstacles: arena.blocked,
    raiders: arena.raiders,
    mechs: arena.mechs,
    boss: arena.boss,
    stake: options.stake ?? "all"
  });
  bossPrepare(state);
  return state;
}

// src/contracts/battleExtension.ts
var BATTLE_EXTENSION_CONTRACT = "battle-extension:v1";
function battleRandom(seed) {
  if (!Number.isSafeInteger(seed) || seed <= 0 || seed > 4294967295) throw new RangeError("invalid battle random seed");
  return { algorithm: "xorshift32:v1", state: seed };
}
function nextBattleRandom(random) {
  if (random.algorithm !== "xorshift32:v1") throw new RangeError("unsupported battle random algorithm");
  let x = battleRandom(random.state).state;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  const state = x >>> 0;
  return { value: state, random: { algorithm: "xorshift32:v1", state } };
}

// src/storage.ts
var CHECKPOINT_KEY = "mecha-checkpoint:v1";
function validRevision(value) {
  return Number.isSafeInteger(value) && value >= 0;
}
function validRaw(raw) {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).length > 41024) return false;
  try {
    const v = JSON.parse(raw);
    return !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 3 && v.schema === "mecha-sequential-replay-entry:v1" && typeof v.savedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v.savedAt) && typeof v.archive === "string" && new TextEncoder().encode(v.archive).length <= 4e4;
  } catch {
    return false;
  }
}
function parseCheckpoint(value) {
  const fail3 = () => {
    throw new Error("checkpoint_unavailable");
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail3();
  const v = value;
  if (!validRevision(v.revision) || !(v.raw === null || validRaw(v.raw))) return fail3();
  return { revision: v.revision, raw: v.raw };
}
function parseStoredCheckpoint(value) {
  if (value === null || value === void 0) return null;
  const fail3 = () => {
    throw new Error("checkpoint_unavailable");
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail3();
  const state = value;
  if (Object.keys(state).length !== 3 || state.schemaVersion !== 1 || !validRevision(state.revision) || !(state.raw === null || validRaw(state.raw))) return fail3();
  return { schemaVersion: 1, revision: state.revision, raw: state.raw };
}

// src/assets.ts
var MIAMI_MECHA_PREVIEW_BUDGET_BYTES = 5e6;
var MIAMI_MECHA_GLB_MANIFEST_V1 = [
  { id: "mech-assault", path: "models/assault.glb", sha256: "89efe920fd964eb4ac77c72f06439295446e16b7763f570f90ec7a724bec13fb", bytes: 1168016 },
  { id: "mech-gunner", path: "models/gunner.glb", sha256: "f85525ccfa9e164cca7615a49c4fda18313936e939f3b4b07202754c70833bb9", bytes: 1161117 },
  { id: "mech-support", path: "models/support.glb", sha256: "82304f258382c614b8ab97e4e490352ee1ffdb7ce946a347777a79fee3589fb0", bytes: 568648 },
  { id: "mech-assault-connected-candidate", path: "models/assault-connected-candidate.glb", sha256: "3105f87c56b66360a83920bd4f2b27e91488b9fb5fb4569c11353744bd00acb8", bytes: 1062040 },
  { id: "mech-assault-trial", path: "models/assault-trial.glb", sha256: "bf15a24a4bf8e72162a669300fa547372434ec1c449ae93e81265e88fa61562c", bytes: 826144 },
  { id: "mech-assault-gait-preview", path: "models/assault-gait-preview.glb", sha256: "a5db03e0508d472848f82ae5a8484b49ea5640d933951cd91a9cf34e0e83d6ef", bytes: 407536 },
  { id: "mech-assault-lift-preview", path: "models/assault-lift-preview.glb", sha256: "a491ac0e064cd15c582c0c539fd0201fb0336e8409b465bda93f4305780122f5", bytes: 931328 }
];
var MIAMI_MECHA_GLB_TOTAL_BYTES = MIAMI_MECHA_GLB_MANIFEST_V1.reduce((total, asset) => total + asset.bytes, 0);
var MIAMI_MECHA_PROXY_ASSETS_V1 = [
  { id: "mecha", path: "assets/mecha.glb", sha256: "0ec97e99fa137e7f196923832f977af57dfb21dddcb95f64d559e7ea5af78b95", bytes: 1588 },
  { id: "kaiju", path: "assets/kaiju.glb", sha256: "1bdc9fc89ecb4d7b195ebdfbd14b1f6f52326c755986054455c04bc432300859", bytes: 1580 }
];
var MIAMI_MECHA_PROXY_TOTAL_BYTES = MIAMI_MECHA_PROXY_ASSETS_V1.reduce((total, asset) => total + asset.bytes, 0);
var MIAMI_MECHA_ASSET_DECISION_V1 = {
  decisionId: "miami-mecha-asset-budget:v1",
  specItem: "R4",
  choice: "on-demand-install-assets",
  rejectedChoice: "raise-preview-budget",
  previewBudgetBytes: MIAMI_MECHA_PREVIEW_BUDGET_BYTES,
  glbTotalBytes: MIAMI_MECHA_GLB_TOTAL_BYTES,
  /** Remaining wiring (registered in README): manifest assets[] entries + bounded read land with PR-08 packaging. */
  wiringPending: true
};

// src/run.ts
var METRES_PER_UNIT = 2;
var MOVE_TICKS = 12;
var LUNGE_TICKS = 10;
var LUNGE_FRACTION = 0.4;
var MAX_LUNGES = 16;
var BOSS_UNIT_ID = "boss";
var MAX_SITE_ACTIONS = 8;
var MAX_ACTION_ID_LENGTH = 64;
var SITE_KIND_LABELS = {
  flat: "\u6218\u573A:\u5E73\u5730",
  shore: "\u6218\u573A:\u5CB8\u8FB9",
  ridge: "\u6218\u573A:\u5C71\u810A",
  alley: "\u6218\u573A:\u5DF7\u9053"
};
var MESH_MARGIN_METRES = 1;
var ROAD_SURFACE_MARGIN_METRES = 1.5;
var MATCH_CONFIG = {
  ruleset: "mecha-v1.5",
  preset: "covers_sparse_mid",
  script: "siege",
  difficulty: "normal"
};
var GAME_ACTIONS = [
  { id: "end-turn", label: "\u7ED3\u675F\u56DE\u5408" },
  { id: "doctrine-tunnel", label: "\u6218\u672F:\u94BB\u51FB" },
  { id: "doctrine-peel", label: "\u6218\u672F:\u5265\u79BB" },
  { id: "order-clear", label: "\u64A4\u56DE\u6539\u6D3E" },
  { id: "deselect", label: "\u53D6\u6D88\u9009\u4E2D" }
];
var ATTACK_PREFERENCE = ["melee", "shoot", "charge", "pierce"];
function isMechaSite(value) {
  if (typeof value !== "object" || value === null) return false;
  const site = value;
  return typeof site.originX === "number" && typeof site.originZ === "number" && typeof site.yaw === "number" && typeof site.cellW === "number" && typeof site.cellD === "number" && Array.isArray(site.heights) && Array.isArray(site.terrain) && Array.isArray(site.mechs) && typeof site.boss === "object" && site.boss !== null;
}
function cellToMeters(site, cell4) {
  const c = Math.cos(site.yaw);
  const s = Math.sin(site.yaw);
  const lx = (cell4.x + 0.5) * site.cellW;
  const lz = (cell4.y + 0.5) * site.cellD;
  const height = site.heights[cell4.y]?.[cell4.x] ?? 0;
  return [
    (site.originX + lx * c + lz * s) * METRES_PER_UNIT,
    height * METRES_PER_UNIT,
    (site.originZ - lx * s + lz * c) * METRES_PER_UNIT
  ];
}
function metersToCell(site, at) {
  const c = Math.cos(site.yaw);
  const s = Math.sin(site.yaw);
  const ux = at[0] / METRES_PER_UNIT - site.originX;
  const uz = at[2] / METRES_PER_UNIT - site.originZ;
  const lx = ux * c - uz * s;
  const lz = ux * s + uz * c;
  const x = Math.floor(lx / site.cellW);
  const y = Math.floor(lz / site.cellD);
  if (x < 0 || y < 0 || x >= BOARD || y >= BOARD) return null;
  return { x, y };
}
function maxNeighbourStepMetres(site) {
  let step = 0;
  for (let y = 0; y < site.heights.length; y += 1) {
    const row = site.heights[y] ?? [];
    for (let x = 0; x < row.length; x += 1) {
      const h = row[x];
      if (typeof h !== "number") continue;
      for (const other of [row[x + 1], site.heights[y + 1]?.[x]]) {
        if (typeof other === "number") step = Math.max(step, Math.abs(other - h));
      }
    }
  }
  return step * METRES_PER_UNIT;
}
function pickHeightToleranceMetres(site, cell4) {
  const base = maxNeighbourStepMetres(site) + MESH_MARGIN_METRES;
  const road = site.terrain[cell4.y]?.[cell4.x] === "road" ? ROAD_SURFACE_MARGIN_METRES : 0;
  return base + road;
}
function tacticalView(site) {
  const centre = cellToMeters(site, { x: 4, y: 4 });
  const far = cellToMeters(site, { x: 9, y: 9 });
  const span = Math.hypot(far[0] - centre[0], far[2] - centre[2]);
  return { centerMeters: centre, radiusMeters: Math.max(span, 30), pitchRadians: 0.9 };
}
var lerpVec = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
var addVec = (a, d) => [a[0] + d[0], a[1] + d[1], a[2] + d[2]];
var scaleVec = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
var subVec = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
function unitCell(snapshot, id3) {
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const mech2 = snapshot.mechs?.find((m) => m.id === id3);
  if (mech2) return mech2.hp > 0 ? { ...mech2.pos } : null;
  const raider = snapshot.raiders?.find((r) => r.id === id3);
  if (raider) return raider.hp > 0 ? { ...raider.pos } : null;
  if (id3 === BOSS_UNIT_ID) return snapshot.boss && snapshot.boss.hp > 0 ? { ...snapshot.boss.anchor } : null;
  return null;
}
function movedUnits(site, from, to) {
  const moves = [];
  const push = (id3) => {
    const a = unitCell(from, id3);
    const b = unitCell(to, id3);
    if (!a || !b || a.x === b.x && a.y === b.y) return;
    moves.push({ id: id3, from: cellToMeters(site, a), to: cellToMeters(site, b) });
  };
  for (const mech2 of from.mechs ?? []) push(mech2.id);
  push(BOSS_UNIT_ID);
  for (const raider of from.raiders ?? []) push(raider.id);
  return moves;
}
function centroidCell(cells) {
  const total = cells.reduce((acc, c) => ({ x: acc.x + c.x, y: acc.y + c.y }), { x: 0, y: 0 });
  return { x: Math.round(total.x / cells.length), y: Math.round(total.y / cells.length) };
}
function turnPresentationCues(site, stages, log, final) {
  const list = [];
  const pushActLunges = (snapshot) => {
    for (const event of log) {
      if (list.length >= MAX_LUNGES) return;
      if (event.type !== "act" || event.action === "skip" || !event.target) continue;
      const base = unitCell(snapshot, event.mechId);
      const goal = unitCell(snapshot, event.target);
      if (!base || !goal) continue;
      list.push({ kind: "lunge", ticks: LUNGE_TICKS, id: event.mechId, base: cellToMeters(site, base), delta: scaleVec(subVec(cellToMeters(site, goal), cellToMeters(site, base)), LUNGE_FRACTION) });
    }
  };
  const pushEnemyLunges = (snapshot) => {
    for (const event of log) {
      if (list.length >= MAX_LUNGES) return;
      if (event.type !== "enemy" || event.cells.length === 0) continue;
      const base = unitCell(snapshot, event.actor);
      if (!base) continue;
      const goal = centroidCell(event.cells);
      list.push({ kind: "lunge", ticks: LUNGE_TICKS, id: event.actor, base: cellToMeters(site, base), delta: scaleVec(subVec(cellToMeters(site, goal), cellToMeters(site, base)), LUNGE_FRACTION) });
    }
  };
  if (stages) {
    list.push({ kind: "interp", ticks: MOVE_TICKS, moves: movedUnits(site, stages.before, stages.afterMovement) });
    list.push({ kind: "snap", snapshot: stages.afterMovement });
    pushActLunges(stages.afterMovement);
    list.push({ kind: "snap", snapshot: stages.afterPlayer });
    pushEnemyLunges(stages.afterPlayer);
    list.push({ kind: "interp", ticks: MOVE_TICKS, moves: movedUnits(site, stages.afterPlayer, stages.afterEnemy) });
    list.push({ kind: "snap", snapshot: stages.afterEnemy });
    list.push({ kind: "interp", ticks: MOVE_TICKS, moves: movedUnits(site, stages.afterEnemy, stages.afterPrepare) });
    list.push({ kind: "snap", snapshot: stages.afterPrepare });
  } else {
    pushActLunges(final);
    pushEnemyLunges(final);
    list.push({ kind: "snap", snapshot: final });
  }
  return list;
}
var mechaRun = defineGameV2({
  id: "miami.mecha",
  setup(context) {
    let started = false;
    let deferredFailure = null;
    let releaseRun = null;
    const runEnded = new Promise((resolve3) => {
      releaseRun = resolve3;
    });
    context.onStart(async () => {
      started = true;
      if (deferredFailure !== null) {
        const reason = deferredFailure;
        deferredFailure = null;
        context.finish("failure", reason);
        return;
      }
      context.signal.addEventListener("abort", () => releaseRun?.());
      await runEnded;
    });
    let finished = false;
    const finishOnce = (outcome, reason) => {
      if (finished) return;
      finished = true;
      if (!started) {
        deferredFailure ??= reason;
        return;
      }
      context.finish(outcome, reason);
      releaseRun?.();
    };
    const battle = context.battle;
    if (!battle) {
      finishOnce("failure", "mecha_battle_site_missing");
      return;
    }
    let candidates3;
    try {
      candidates3 = battle.sites();
    } catch {
      finishOnce("failure", "mecha_battle_site_unavailable");
      return;
    }
    if (!Array.isArray(candidates3) || candidates3.length === 0) {
      finishOnce("failure", "mecha_battle_site_unavailable");
      return;
    }
    if (candidates3.length > MAX_SITE_ACTIONS) {
      finishOnce("failure", "mecha_battle_site_unavailable");
      return;
    }
    const siteActions = [];
    const candidateByAction = /* @__PURE__ */ new Map();
    const kindSeen = /* @__PURE__ */ new Map();
    for (const candidate of candidates3) {
      const kind = typeof candidate?.kind === "string" && candidate.kind.length > 0 ? candidate.kind : null;
      if (kind === null) {
        finishOnce("failure", "mecha_battle_site_invalid");
        return;
      }
      const nth = (kindSeen.get(kind) ?? 0) + 1;
      kindSeen.set(kind, nth);
      const id3 = nth === 1 ? `site:${kind}` : `site:${kind}#${nth}`;
      if (id3.length > MAX_ACTION_ID_LENGTH) {
        finishOnce("failure", "mecha_battle_site_invalid");
        return;
      }
      siteActions.push({ id: id3, label: SITE_KIND_LABELS[kind] ?? kind });
      candidateByAction.set(id3, candidate);
    }
    let match = null;
    let site = null;
    let doctrine = "tunnel";
    let drafts = null;
    let selected = null;
    let presentationActive = false;
    let endTurnQueued = false;
    let feedback = "";
    const unitEntity = /* @__PURE__ */ new Map();
    const entityUnit = /* @__PURE__ */ new Map();
    let cues = [];
    let cue = null;
    let cueTick = 0;
    const isPlayerMech = (unitId) => MECH_IDS.includes(unitId) && (match?.mechs.some((m) => m.id === unitId && m.hp > 0) ?? false);
    const prefabOf = (unitId) => MECH_IDS.includes(unitId) ? "mecha" : "kaiju";
    const isBudgetError = (error) => {
      const code = error?.code;
      if (typeof code === "string") return code === "game_entity_budget_exceeded";
      return String(error?.message ?? error).includes("game_entity_budget_exceeded");
    };
    const describeFault = (fault) => fault.reason || fault.code;
    const describeAction = (action) => "target" in action && action.target ? `${action.kind} ${action.target}` : action.kind;
    const setFeedback = (text) => {
      feedback = text;
      updateHud();
    };
    function spawnUnit(unitId, pos) {
      if (!site) return false;
      if (unitEntity.has(unitId)) return true;
      let id3;
      try {
        id3 = context.entities.spawn(prefabOf(unitId), { position: cellToMeters(site, pos) });
      } catch (error) {
        if (isBudgetError(error)) {
          finishOnce("failure", "mecha_entity_budget_exceeded");
          return false;
        }
        throw error;
      }
      unitEntity.set(unitId, id3);
      entityUnit.set(id3, unitId);
      return true;
    }
    function destroyUnit(unitId) {
      const id3 = unitEntity.get(unitId);
      if (id3 === void 0) return;
      unitEntity.delete(unitId);
      entityUnit.delete(id3);
      context.entities.destroy(id3);
    }
    function reconcileSnapshot(snapshot) {
      if (!site || typeof snapshot !== "object" || snapshot === null) return;
      const seen = /* @__PURE__ */ new Set();
      for (const unit of snapshot.mechs ?? []) {
        if (unit.hp <= 0 || !spawnUnit(unit.id, unit.pos)) continue;
        seen.add(unit.id);
        context.entities.update(unitEntity.get(unit.id), { position: cellToMeters(site, unit.pos) });
      }
      if (snapshot.boss && snapshot.boss.hp > 0 && spawnUnit(BOSS_UNIT_ID, snapshot.boss.anchor)) {
        seen.add(BOSS_UNIT_ID);
        context.entities.update(unitEntity.get(BOSS_UNIT_ID), { position: cellToMeters(site, snapshot.boss.anchor) });
      }
      for (const raider of snapshot.raiders ?? []) {
        if (raider.hp <= 0 || !spawnUnit(raider.id, raider.pos)) continue;
        seen.add(raider.id);
        context.entities.update(unitEntity.get(raider.id), { position: cellToMeters(site, raider.pos) });
      }
      for (const unitId of [...unitEntity.keys()]) {
        if (!seen.has(unitId)) destroyUnit(unitId);
      }
    }
    function updateHud() {
      if (!match || !site) {
        context.ui.setHud({ phase: "choosing_site", doctrine, selected: "", units: [], orders: [], feedback });
        return;
      }
      const enemies = enemyStatsOf(match);
      const units2 = [
        ...match.mechs.map((m) => ({ id: m.id, hp: m.hp, max: STATS[m.id].maxHp, side: "player" })),
        ...match.boss.hp > 0 ? [{ id: BOSS_UNIT_ID, hp: match.boss.hp, max: enemies.bossHp, side: "enemy" }] : [],
        ...match.raiders.filter((r) => r.hp > 0).map((r) => ({ id: r.id, hp: r.hp, max: enemies.raiderHp, side: "enemy" }))
      ];
      const orders = match.mechs.filter((m) => m.hp > 0).map((m) => {
        const draft = drafts?.[m.id];
        return {
          id: m.id,
          move: draft?.moveTo ? `${draft.moveTo.x},${draft.moveTo.y}` : null,
          action: draft ? describeAction(draft.action) : "skip"
        };
      });
      context.ui.setHud({
        phase: presentationActive ? `${match.phase}:presentation` : match.phase,
        turn: match.turn,
        doctrine,
        selected: selected ?? "",
        units: units2,
        orders,
        feedback
      });
    }
    function prefillDrafts() {
      if (!match || match.phase !== "player_plan" || match.outcome) {
        drafts = null;
        selected = null;
        return;
      }
      selected = null;
      try {
        drafts = draftFromPlan(match, planForDoctrine(match, doctrine));
      } catch {
        drafts = blankDraft(match);
        feedback = "doctrine \u9ED8\u8BA4\u4E0D\u53EF\u7528,\u7B49\u5F85\u624B\u52A8\u6307\u4EE4";
      }
    }
    const planAuthority = (state) => (plan) => previewPlan(state, plan);
    function checkTentative(state, tentative) {
      const plan = draftPlan(state, tentative, "explicit");
      const check = checkDraftPlan(plan, planAuthority(state));
      if (check.status === "ok") return null;
      return check.status === "rejected" ? describeFault(check.fault) : "unavailable";
    }
    function applyMoveOrder(mechId, cell4) {
      if (!match || !drafts) return;
      const tentative = { ...drafts, [mechId]: { ...drafts[mechId], moveTo: cell4, explicit: true } };
      const invalidated = [];
      for (const unit of match.mechs) {
        if (unit.hp <= 0) continue;
        const row = tentative[unit.id];
        if (!row?.explicit || row.action.kind === "skip") continue;
        const check = checkDraftAction(match, tentative, unit.id, row.action, planAuthority(match));
        if (check.status === "unknown") {
          setFeedback("\u79FB\u52A8\u6821\u9A8C\u4E0D\u53EF\u7528,\u6307\u4EE4\u672A\u5165\u8349\u7A3F");
          return;
        }
        if (check.status === "rejected") {
          tentative[unit.id] = { moveTo: row.moveTo, action: { kind: "skip" }, explicit: false };
          invalidated.push(unit.id);
        }
      }
      const fault = checkTentative(match, tentative);
      if (fault !== null) {
        setFeedback(fault === "unavailable" ? "\u79FB\u52A8\u6821\u9A8C\u4E0D\u53EF\u7528,\u6307\u4EE4\u672A\u5165\u8349\u7A3F" : `\u79FB\u52A8\u88AB\u62D2:${fault}`);
        return;
      }
      drafts = tentative;
      setFeedback(`${mechId} \u2192 ${cell4.x},${cell4.y}${invalidated.length > 0 ? `(\u4F5C\u5E9F:${invalidated.join("\u3001")})` : ""}`);
    }
    function applyAttackOrder(mechId, targetId) {
      if (!match || !drafts) return;
      const settled = settledDraftBoard(match, drafts);
      const legalKinds = new Set(legalActions(settled, mechId).map((action) => action.kind));
      for (const kind of ATTACK_PREFERENCE) {
        if (!legalKinds.has(kind)) continue;
        const action = { kind, target: targetId };
        const check = checkDraftAction(match, drafts, mechId, action, planAuthority(match));
        if (check.status === "unknown") {
          setFeedback("\u653B\u51FB\u6821\u9A8C\u4E0D\u53EF\u7528,\u6307\u4EE4\u672A\u5165\u8349\u7A3F");
          return;
        }
        if (check.status === "rejected") continue;
        drafts = { ...drafts, [mechId]: { ...drafts[mechId], action, explicit: true } };
        setFeedback(`${mechId} \u21D2 ${targetId}`);
        return;
      }
      setFeedback(`\u76EE\u6807\u4E0D\u53EF\u53CA:${targetId}`);
    }
    function clearOrders() {
      if (!match || !drafts || !selected) {
        setFeedback("\u672A\u9009\u4E2D\u673A\u7532");
        return;
      }
      const item = planForDoctrine(match, doctrine).items.find((entry) => entry.mechId === selected);
      const anchor = selected;
      drafts = {
        ...drafts,
        [anchor]: { moveTo: item?.moveTo ?? null, action: item?.action ?? { kind: "skip" }, explicit: true }
      };
      setFeedback(`${anchor} \u5DF2\u64A4\u56DE doctrine \u9ED8\u8BA4`);
    }
    function setDoctrine(next) {
      if (!match || doctrine === next) return;
      doctrine = next;
      prefillDrafts();
      setFeedback(`\u6218\u672F\u5207\u6362:${next === "tunnel" ? "\u94BB\u51FB" : "\u5265\u79BB"}`);
    }
    function startPresentation(list) {
      cues = list;
      cue = null;
      cueTick = 0;
      presentationActive = true;
    }
    function presentationDone() {
      if (!match) return;
      if (match.outcome) {
        finishOnce(match.outcome === "victory" ? "success" : "failure", `mecha_${match.outcome}`);
        return;
      }
      if (match.phase === "player_plan") prefillDrafts();
      updateHud();
    }
    function stepPresentation() {
      if (!cue) {
        const next = cues.shift();
        if (!next) {
          presentationActive = false;
          presentationDone();
          return;
        }
        cue = next;
        cueTick = 0;
      }
      if (cue.kind === "snap") {
        reconcileSnapshot(cue.snapshot);
        cue = null;
        return;
      }
      if (!site) {
        cue = null;
        return;
      }
      cueTick += 1;
      const total = Math.max(1, cue.ticks);
      const k = Math.min(cueTick, total);
      if (cue.kind === "interp") {
        for (const move of cue.moves) {
          const id3 = unitEntity.get(move.id);
          if (id3 !== void 0) context.entities.update(id3, { position: lerpVec(move.from, move.to, k / total) });
        }
      } else {
        const id3 = unitEntity.get(cue.id);
        if (id3 !== void 0) {
          const half = total / 2;
          const rise = k <= half ? k / half : (total - k) / half;
          context.entities.update(id3, { position: addVec(cue.base, scaleVec(cue.delta, rise)) });
        }
      }
      if (k >= total) cue = null;
    }
    function runPreparation() {
      if (!match) return;
      const before = presentationSnapshot(match);
      try {
        prepareEnemy(match);
      } catch {
        finishOnce("failure", "mecha_plan_fault:open_prepare");
        return;
      }
      const prepared = presentationSnapshot(match);
      if (match.outcome) {
        reconcileSnapshot(prepared);
        finishOnce(match.outcome === "victory" ? "success" : "failure", `mecha_${match.outcome}`);
        return;
      }
      reconcileSnapshot(before);
      startPresentation([
        { kind: "interp", ticks: MOVE_TICKS, moves: movedUnits(site, before, prepared) },
        { kind: "snap", snapshot: prepared }
      ]);
      updateHud();
    }
    function openMatch(candidate) {
      if (!isMechaSite(candidate.payload)) {
        finishOnce("failure", "mecha_battle_site_invalid");
        return;
      }
      site = candidate.payload;
      try {
        match = matchFromSite(site, { ...MATCH_CONFIG });
      } catch {
        match = null;
        site = null;
        finishOnce("failure", "mecha_battle_site_invalid");
        return;
      }
      context.camera?.setTactical(tacticalView(site));
      context.ui.setActions(GAME_ACTIONS);
      runPreparation();
    }
    function onPick(pick) {
      if (!match || !site || finished || deferredFailure !== null) return;
      if (match.outcome || match.phase !== "player_plan" || presentationActive || !drafts) return;
      if (pick.kind === "obstacle") {
        setFeedback("\u547D\u4E2D\u969C\u788D,\u5FFD\u7565");
        return;
      }
      if (typeof pick.entityId === "string") {
        const unitId = entityUnit.get(pick.entityId);
        if (unitId === void 0) return;
        if (isPlayerMech(unitId)) {
          selected = selected === unitId ? null : unitId;
          setFeedback(selected ? `\u5DF2\u9009\u4E2D ${selected}` : "\u5DF2\u53D6\u6D88\u9009\u4E2D");
          return;
        }
        if (!selected) {
          setFeedback("\u5148\u9009\u4E2D\u4E00\u53F0\u673A\u7532");
          return;
        }
        applyAttackOrder(selected, unitId);
        return;
      }
      const cell4 = metersToCell(site, pick.worldPosition);
      if (cell4 === null) {
        setFeedback("\u76EE\u6807\u5728\u68CB\u76D8\u5916,\u5FFD\u7565");
        return;
      }
      const expectedGround = (site.heights[cell4.y]?.[cell4.x] ?? 0) * METRES_PER_UNIT;
      const tolerance = pickHeightToleranceMetres(site, cell4);
      if (pick.worldPosition[1] > expectedGround + tolerance) {
        setFeedback("\u547D\u4E2D\u975E\u5730\u9762\u7269,\u5FFD\u7565");
        return;
      }
      if (!selected) {
        setFeedback("\u5148\u9009\u4E2D\u4E00\u53F0\u673A\u7532");
        return;
      }
      applyMoveOrder(selected, cell4);
    }
    function onUiAction(payload) {
      if (finished || deferredFailure !== null) return;
      if (!match) {
        const candidate = candidateByAction.get(payload.action);
        if (candidate) openMatch(candidate);
        return;
      }
      if (match.outcome || presentationActive) return;
      if (payload.action === "end-turn") endTurnQueued = true;
      else if (payload.action === "doctrine-tunnel") setDoctrine("tunnel");
      else if (payload.action === "doctrine-peel") setDoctrine("peel");
      else if (payload.action === "order-clear") clearOrders();
      else if (payload.action === "deselect") {
        selected = null;
        setFeedback("\u5DF2\u53D6\u6D88\u9009\u4E2D");
      }
    }
    function submitTurn() {
      if (!match) return;
      if (!drafts) prefillDrafts();
      if (!drafts) return;
      const fault = checkTentative(match, drafts);
      if (fault !== null) {
        setFeedback(fault === "unavailable" ? "\u6574\u5305\u6821\u9A8C\u4E0D\u53EF\u7528,\u56DE\u5408\u672A\u6D88\u8D39" : `\u6574\u5305\u88AB\u62D2:${fault}`);
        return;
      }
      const plan = draftPlan(match, drafts, "explicit");
      const result = playTurn(match, plan);
      if (!result.ok) {
        finishOnce("failure", `mecha_plan_fault:${result.fault.reason ?? "unknown"}`);
        return;
      }
      match = result.state;
      startPresentation(turnPresentationCues(site, result.presentationStages, result.log, presentationSnapshot(match)));
    }
    function onFixedUpdate(_dt) {
      if (presentationActive) {
        stepPresentation();
        return;
      }
      if (!match || finished || deferredFailure !== null) return;
      if (match.outcome) return;
      if (match.phase !== "player_plan") {
        runPreparation();
        return;
      }
      if (!endTurnQueued) return;
      endTurnQueued = false;
      submitTurn();
    }
    context.events.on("pick", onPick);
    context.events.on("ui.action", onUiAction);
    context.onFixedUpdate(onFixedUpdate);
    context.onDispose(() => {
      for (const id3 of [...unitEntity.values()]) context.entities.destroy(id3);
      unitEntity.clear();
      entityUnit.clear();
    });
    if (candidates3.length === 1) {
      openMatch(candidates3[0]);
    } else {
      context.ui.setActions(siteActions);
      updateHud();
    }
  }
});

// src/index.ts
var index_default = defineGameV2({
  id: "miami.mecha",
  setup(context) {
    context.onStart(async () => {
      context.finish("success", "mecha_preview_shell: rules kernel shipped; interactive shell is PR-08 wiring");
    });
  }
});
export {
  BATTLE_EXTENSION_CONTRACT,
  BOARD,
  BOSS_ATK,
  BOSS_DEF,
  BOSS_HP,
  BOSS_MOVE,
  BUILDING_DEF,
  BUILDING_HP,
  CHECKPOINT_KEY,
  COVERS,
  ENEMY_STATS,
  FLAT_SPAWN_MAX_DELTA,
  GDD_RULESET,
  MAX_TURNS,
  MECHA_NET_PROTOCOL,
  MECH_IDS,
  MIAMI_MECHA_ASSET_DECISION_V1,
  MIAMI_MECHA_GLB_MANIFEST_V1,
  MIAMI_MECHA_GLB_TOTAL_BYTES,
  MIAMI_MECHA_PREVIEW_BUDGET_BYTES,
  MOVE_QUANTUM,
  RAIDER_ATK,
  RAIDER_DEF,
  RAIDER_HP,
  RAIDER_MOVE,
  RELAXED_SPAWN_MAX_DELTA,
  SEQUENTIAL_NET_PROTOCOL,
  SIEGE_BUILDINGS,
  SIEGE_RAIDERS,
  STATS_MOVE,
  SequentialController,
  SequentialDurableAuthority,
  SequentialTurn,
  TERRAIN_MOD,
  adjacentToFootprint,
  applyDeployPlan,
  applyEnemyPlan,
  attackerCenter,
  battleRandom,
  blankDraft,
  bossDamageTo,
  bossExecute,
  bossPrepare,
  bossTunnelPlan,
  buildingDamage,
  canonicalJson,
  checkDraftAction,
  checkDraftPlan,
  collectTelegraphs,
  createMatch,
  createSequentialArchive,
  createSequentialReplayBundle,
  index_default as default,
  deployableCells,
  deploymentCellFault,
  doctrineFocus,
  doctrineFocusCells,
  draftFromPlan,
  draftPlan,
  enemyStatsOf,
  evaluatePlan,
  evaluatePlansForDoctrine,
  flatSpawnSpread,
  footprintCenter,
  hasUnsupportedRemoteSummons,
  incomingDamage,
  knockbackFromAttacker,
  legalActions,
  living,
  livingBuildings,
  livingRaiders,
  livingStakeBuildings,
  mechaRun,
  moveBudget,
  movementPath,
  nextBattleRandom,
  parseCheckpoint,
  parseStoredCheckpoint,
  parseSubmitPlan,
  pathDistance,
  pathRoute,
  peelPlan,
  planForDoctrine,
  playTurn,
  prepareEnemy,
  previewPlan,
  primaryAxis,
  pveMatchFromArena,
  raiderDamageTo,
  remoteArenaFromSite,
  remoteStateFromSite,
  replaySequentialArchive,
  restoreSequentialReplayBundle,
  scriptedEnemyPlanner,
  setScriptCounters,
  settledDraftBoard,
  spawnsAreOpenGround,
  squadPlan,
  stakeBuildings,
  standardDeploy,
  statusDeploymentFromSite,
  validRaw,
  validRevision,
  validSequentialCommand,
  validateAndApplyPlan,
  validateDeployPlan
};
//# sourceMappingURL=game.js.map
