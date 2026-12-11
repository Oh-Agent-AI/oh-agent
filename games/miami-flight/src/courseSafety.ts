/**
 * Course safety: the formal run must not start inside a building.
 *
 * The host owns one frozen collision index and exposes it through the SDK's
 * public `physics` surface. This module asks that surface — never a second
 * copy of the world geometry — three questions before the first tick:
 *
 *  1. is the spawn point free of solids?
 *  2. is every checkpoint (ring centre) free of solids?
 *  3. is the corridor between two checkpoints flyable at all?
 *
 * A blocked checkpoint is *lifted* instead of being declared unsafe: the
 * collision index answers "there is a solid here" but not "how tall is it",
 * so the safe height is found by probing upwards until the body fits. The
 * lift keeps the terrain clearance, so a raised ring never ends up inside a
 * hill — and the raised height is checked against the solids again, because a
 * height that clears the ground can still sit inside a building.
 *
 * The corridor is **swept**, not sampled: a midpoint probe cannot see the
 * wall standing between two checkpoints, and a course whose middle is blocked
 * is exactly the course that must not fly. The sweep is the host's own
 * `physics.sweep` — the same probe the flight is swept with on every fixed
 * step — and it answers with the certified collision-free prefix of the leg.
 *
 * Two more questions are asked of the terrain and of the aircraft itself:
 *
 *  4. does the corridor keep its terrain clearance *between* the
 *     checkpoints? Two free checkpoints can still have a mountain standing
 *     between them, and the straight leg that connects them would fly into
 *     it. The ground under the leg is sampled along its whole length.
 *  5. can the aircraft fly the corridor at all? The climb / descent
 *     envelope and the minimum turn radius decide that: a checkpoint that
 *     had to be lifted over a building can easily sit outside the envelope,
 *     and two short legs can ask for a turn the aircraft cannot make.
 *
 * Fail-closed rules:
 *
 *  - `unresolved` is never "free": a check the surface could not decide
 *    blocks the run instead of passing it.
 *  - unknown terrain is never flat ground: a terrain face that cannot answer
 *    leaves the check undecided.
 *  - a missing surface (`unavailable`) is not a safe course either.
 *  - a missing **flight envelope** is not a flyable course either: without
 *    the climb / turn limits the legs and the turns cannot be decided, so
 *    the course stays undecided instead of being called safe.
 */
import type { CourseRing } from "./RaceCourse";
import type { FlightCollisionOutcome, FlightCollisionProbe, FlightOverlapProbe } from "./collision";
import type { FlightVec3 } from "./types";

/**
 * The aircraft's flight envelope, in kernel layout units (per second / per
 * radian per second). It is the kernel's own `FlightParams` — the safety
 * pass never invents a second performance model.
 */
export type CourseFlightEnvelope = Readonly<{
  /** Maximum climb rate, in kernel units per second. */
  climbRate: number;
  /** Maximum sink rate, in kernel units per second. */
  sinkRate: number;
  /** Slowest speed the aircraft flies at, in kernel units per second. */
  minSpeed: number;
  /** Cruise speed, in kernel units per second. */
  cruiseSpeed: number;
  /** Maximum turn rate, in rad/s. */
  turnRate: number;
}>;

export type CourseSafetyOptions = Readonly<{
  /** Spawn point, in kernel layout units. */
  start: FlightVec3;
  /** Course rings (checkpoints), in kernel layout units. */
  rings: readonly CourseRing[];
  /**
   * Aircraft half extents, in kernel layout units. The overlap probe reads
   * them as `[halfLength, halfWidth, halfHeight]` in the aircraft's own axes,
   * and the corridor sweep describes the same body with the same triple.
   */
  halfExtents: FlightVec3;
  /** Overlap probe backed by the host's frozen collision index. */
  overlap: FlightOverlapProbe;
  /**
   * Sweep probe backed by the same frozen collision index. The corridor legs
   * are swept with it: a midpoint probe cannot decide them.
   *
   * Absent → every corridor leg counts as undecided, so a caller that only
   * has an overlap probe can never report a safe course.
   */
  sweep?: FlightCollisionProbe;
  /** Terrain height probe, in kernel layout units (null = unknown). */
  terrainHeight?: (x: number, z: number) => number | null | undefined;
  /** Upwards search step, in kernel layout units. */
  liftStep?: number;
  /** Maximum lift applied to one checkpoint, in kernel layout units. */
  maxLift?: number;
  /**
   * Sampling step along a corridor leg, in kernel layout units. The ground
   * under the leg is sampled every step, so a mountain between two
   * checkpoints cannot hide between two probes.
   */
  terrainStep?: number;
  /**
   * The aircraft's flight envelope. Absent → the climb / descent limits and
   * the turn radius cannot be decided, and the course is reported
   * undecided (never safe).
   */
  flight?: CourseFlightEnvelope;
}>;

export type CourseSafetyReport = Readonly<{
  /** True only when every check was decided and every checkpoint is free. */
  safe: boolean;
  /** Spawn height after the safety pass, in kernel layout units. */
  spawn: FlightVec3;
  /** Checkpoint heights after the safety pass, in kernel layout units. */
  ringHeights: readonly number[];
  /** Checkpoints that could not be made free (-1 = the spawn point). */
  blockedRings: readonly number[];
  /**
   * Corridor legs that are not flyable. Leg 0 is the spawn → first
   * checkpoint leg, leg k (k ≥ 1) is checkpoint k-1 → checkpoint k.
   */
  blockedSegments: readonly number[];
  /**
   * Corridor legs whose ground blocks them: the terrain under the leg rises
   * into the flight path between two checkpoints that are each free on their
   * own. Same leg numbering as `blockedSegments`.
   */
  terrainBlockedSegments: readonly number[];
  /**
   * Corridor legs the aircraft cannot fly: the leg's climb (or descent)
   * angle is outside the flight envelope. Same leg numbering as
   * `blockedSegments`.
   */
  unreachableLegs: readonly number[];
  /**
   * Turns the aircraft cannot make, by checkpoint index: the two legs that
   * meet at that checkpoint are too short for the turn radius (or ask for a
   * full reversal, which has no radius at all).
   */
  unreachableTurns: readonly number[];
  /** Checks the surface could not decide. */
  unresolvedChecks: number;
}>;

const DEFAULT_LIFT_STEP = 12;
const DEFAULT_MAX_LIFT = 400;
/** Default terrain sampling step along a corridor leg, in kernel units. */
const DEFAULT_TERRAIN_STEP = 8;
/** Upper bound on the terrain samples one leg may cost. */
const MAX_TERRAIN_SAMPLES = 512;
/**
 * Floating-point slack for the clearance and envelope comparisons.
 *
 * `(terrain + clearance) - terrain` is not exactly `clearance` in binary
 * floating point, and the endpoints of a leg sit exactly at
 * `terrain + clearance` by construction. Without the slack a leg would
 * report itself blocked by the rounding of its own endpoint.
 */
const SAFETY_EPSILON = 1e-9;
/** A turn this close to a full reversal has no finite radius: it is a hairpin. */
const U_TURN_RAD = Math.PI - 1e-6;

const isFree = (outcome: FlightCollisionOutcome): boolean => outcome.kind === "clear";

/** The vertical clearance the aircraft needs above the terrain, in kernel units. */
const terrainClearance = (halfExtents: FlightVec3): number => halfExtents[1] * 2 + 8;

/** What the terrain face could say about one position. */
type TerrainVerdict =
  | Readonly<{ kind: "known"; height: number }>
  | Readonly<{ kind: "absent" }>
  | Readonly<{ kind: "unknown" }>;

/** What one height probe concluded. */
type HeightVerdict =
  | Readonly<{ kind: "resolved"; height: number }>
  | Readonly<{ kind: "blocked" }>
  | Readonly<{ kind: "unresolved" }>;

/** What the ground under one leg could say. */
type TerrainLegVerdict = Readonly<{ blocked: boolean; unknown: boolean }>;

/** The reach limits the flight envelope implies. */
type FlightEnvelope = Readonly<{
  /** Steepest climb the aircraft can hold, in rad. */
  maxClimb: number;
  /** Steepest descent the aircraft can hold, in rad. */
  maxDescent: number;
  /** Tightest turn radius the aircraft can fly, in kernel units. */
  minTurnRadius: number;
}>;

/**
 * Reads the terrain under one position.
 *
 * No terrain face at all is flat ground — the same state the trial reports as
 * "flat". A face that *exists* but cannot answer is unknown ground: it is
 * never read as "height 0", because that would clear a course over a hill it
 * never saw.
 */
function readTerrain(
  terrainHeight: ((x: number, z: number) => number | null | undefined) | undefined,
  x: number,
  z: number,
): TerrainVerdict {
  if (!terrainHeight) return { kind: "absent" };
  const sample = terrainHeight(x, z);
  if (sample === null || sample === undefined || !Number.isFinite(sample)) return { kind: "unknown" };
  return { kind: "known", height: sample };
}

/**
 * Finds a height at or above `baseY` where the body is free of solids and
 * still above the terrain.
 *
 * The terrain clearance is applied *before* the solid search, so the height
 * that comes out was checked against both faces: the overlap probe says the
 * body fits there, and the terrain says the ground is below it. A height that
 * only clears the ground but sits inside a building is lifted further instead
 * of being handed to the flight.
 */
function resolveHeight(input: {
  overlap: FlightOverlapProbe;
  terrain: TerrainVerdict;
  x: number;
  z: number;
  baseY: number;
  halfExtents: FlightVec3;
  clearance: number;
  liftStep: number;
  maxLift: number;
}): HeightVerdict {
  // Unknown ground cannot be cleared against: the height stays undecided.
  if (input.terrain.kind === "unknown") return { kind: "unresolved" };
  const floor = input.terrain.kind === "known"
    ? Math.max(input.baseY, input.terrain.height + input.clearance)
    : input.baseY;
  for (let lift = 0; lift <= input.maxLift; lift += input.liftStep) {
    const y = floor + lift;
    const outcome = input.overlap([input.x, y, input.z], input.halfExtents);
    if (outcome.kind === "contact") continue;
    if (!isFree(outcome)) return { kind: "unresolved" };
    return { kind: "resolved", height: y };
  }
  return { kind: "blocked" };
}

/**
 * Sweeps one corridor leg with the aircraft's body aligned to it.
 *
 * The probe is the host's own sweep: it answers with the certified
 * collision-free prefix of the leg, so a wall standing between two
 * checkpoints is seen even though both endpoints are free.
 */
function sweepLeg(
  sweep: FlightCollisionProbe | undefined,
  from: FlightVec3,
  to: FlightVec3,
  halfExtents: FlightVec3,
): FlightCollisionOutcome {
  // No sweep capability: the leg cannot be decided, and an undecided leg is
  // never a safe leg.
  if (!sweep) return { kind: "unavailable" };
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  return sweep({
    from,
    to,
    // Heading 0 points +X (the collision index's own convention), so the
    // body's long axis follows the leg; the pitch is the leg's climb angle.
    heading: Math.atan2(dz, dx),
    pitch: Math.atan2(dy, Math.max(1e-3, Math.hypot(dx, dz))),
    roll: 0,
    halfLength: halfExtents[0],
    halfWidth: halfExtents[1],
    halfHeight: halfExtents[2],
  });
}
/**
 * Samples the ground under one corridor leg.
 *
 * The leg's straight line is sampled every `step` kernel units and every
 * sample has to keep the terrain clearance: two checkpoints that are each
 * free can still have a mountain between them, and that mountain is what
 * this check sees. The number of samples is bounded — a long leg raises the
 * step (towards length / 512) instead of costing an unbounded number of
 * probes.
 *
 * The terrain keeps its three states here as well: no face at all means the
 * leg carries no terrain constraint, and a face that cannot answer leaves
 * the leg undecided instead of being read as flat ground.
 */
function terrainAlongLeg(input: {
  terrainHeight: ((x: number, z: number) => number | null | undefined) | undefined;
  from: FlightVec3;
  to: FlightVec3;
  clearance: number;
  step: number;
}): TerrainLegVerdict {
  // No terrain face at all: the leg carries no terrain constraint, the same
  // state `resolveHeight` reads as flat ground.
  if (!input.terrainHeight) return { blocked: false, unknown: false };
  const dx = input.to[0] - input.from[0];
  const dy = input.to[1] - input.from[1];
  const dz = input.to[2] - input.from[2];
  const length = Math.hypot(dx, dy, dz);
  // Bounded work: past the cap the step grows with the leg, so one leg never
  // costs more than MAX_TERRAIN_SAMPLES probes.
  const count = Math.min(MAX_TERRAIN_SAMPLES, Math.ceil(length / input.step) + 1);
  let blocked = false;
  let unknown = false;
  for (let index = 0; index < count; index += 1) {
    const t = count === 1 ? 0 : index / (count - 1);
    const x = input.from[0] + dx * t;
    const z = input.from[2] + dz * t;
    const y = input.from[1] + dy * t;
    const verdict = readTerrain(input.terrainHeight, x, z);
    // A face that exists but cannot answer leaves the leg undecided.
    if (verdict.kind === "unknown") {
      unknown = true;
      continue;
    }
    if (verdict.kind === "absent") continue;
    if (y - verdict.height < input.clearance - SAFETY_EPSILON) blocked = true;
  }
  return { blocked, unknown };
}

/**
 * Reads the reach limits the flight envelope implies.
 *
 * The limits are taken at their worst case: the aircraft flies the steepest
 * climb / descent it can while it is at its slowest, because the kernel's
 * turn rate does not depend on the speed — the tightest turn radius
 * therefore happens at the minimum speed.
 *
 * An envelope that cannot decide (missing, non-finite, or a non-positive
 * minimum speed / turn rate) is `null`: the caller then leaves the legs and
 * the turns undecided instead of guessing a limit.
 */
function flightEnvelope(flight: CourseFlightEnvelope | undefined): FlightEnvelope | null {
  if (!flight) return null;
  const { climbRate, sinkRate, minSpeed, turnRate } = flight;
  if (![climbRate, sinkRate, minSpeed, turnRate].every(Number.isFinite)) return null;
  if (!(minSpeed > 0) || !(turnRate > 0)) return null;
  return {
    maxClimb: Math.atan2(climbRate, minSpeed),
    maxDescent: Math.atan2(sinkRate, minSpeed),
    minTurnRadius: minSpeed / turnRate,
  };
}

/**
 * The ground track of one leg: its horizontal direction and length.
 *
 * The turn is a horizontal manoeuvre, so the vertical part of the leg
 * belongs to the climb check and not here.
 */
function groundTrack(
  from: FlightVec3,
  to: FlightVec3,
): Readonly<{ x: number; z: number; length: number }> | null {
  const dx = to[0] - from[0];
  const dz = to[2] - from[2];
  const length = Math.hypot(dx, dz);
  if (!(length > 1e-9)) return null;
  return { x: dx / length, z: dz / length, length };
}

/**
 * Checks the spawn point and every checkpoint against the frozen collision
 * index, lifts blocked checkpoints into free air, sweeps the corridor
 * between them, and asks whether the aircraft could fly it at all.
 */
export function checkCourseSafety(options: CourseSafetyOptions): CourseSafetyReport {
  const liftStep = Math.max(1, options.liftStep ?? DEFAULT_LIFT_STEP);
  const maxLift = options.maxLift ?? DEFAULT_MAX_LIFT;
  const terrainStep = Math.max(1, options.terrainStep ?? DEFAULT_TERRAIN_STEP);
  const { overlap, halfExtents } = options;
  const clearance = terrainClearance(halfExtents);
  let unresolvedChecks = 0;
  const blockedRings: number[] = [];
  const blockedSegments: number[] = [];
  const terrainBlockedSegments: number[] = [];
  const unreachableLegs: number[] = [];
  const unreachableTurns: number[] = [];

  // 1. Spawn point: lifted into free air, and kept above the ground below it.
  const spawnTerrain = readTerrain(options.terrainHeight, options.start[0], options.start[2]);
  const spawnVerdict = resolveHeight({
    overlap,
    terrain: spawnTerrain,
    x: options.start[0],
    z: options.start[2],
    baseY: options.start[1],
    halfExtents,
    clearance,
    liftStep,
    maxLift,
  });
  let spawn: FlightVec3 = options.start;
  if (spawnVerdict.kind === "resolved") {
    spawn = [options.start[0], spawnVerdict.height, options.start[2]];
  } else if (spawnVerdict.kind === "blocked") {
    blockedRings.push(-1);
  } else {
    unresolvedChecks += 1;
  }

  // 2. Checkpoints: the same treatment — free of solids and above the
  //    ground, and the lifted height is validated again.
  const ringHeights: number[] = [];
  options.rings.forEach((ring, index) => {
    const terrain = readTerrain(options.terrainHeight, ring.x, ring.z);
    const verdict = resolveHeight({
      overlap,
      terrain,
      x: ring.x,
      z: ring.z,
      baseY: ring.y,
      halfExtents,
      clearance,
      liftStep,
      maxLift,
    });
    if (verdict.kind === "resolved") {
      ringHeights.push(verdict.height);
      return;
    }
    if (verdict.kind === "blocked") blockedRings.push(index);
    else unresolvedChecks += 1;
    ringHeights.push(ring.y);
  });

  // 3. Corridor legs: the spawn → first checkpoint leg and every pair of
  //    adjacent checkpoints. Each leg is swept, not sampled at its midpoint.
  const ringPoints: FlightVec3[] = options.rings.map(
    (ring, index): FlightVec3 => [ring.x, ringHeights[index], ring.z],
  );
  const legs: { from: FlightVec3; to: FlightVec3 }[] = [];
  if (ringPoints.length > 0) legs.push({ from: spawn, to: ringPoints[0] });
  for (let index = 0; index + 1 < ringPoints.length; index += 1) {
    legs.push({ from: ringPoints[index], to: ringPoints[index + 1] });
  }
  legs.forEach((leg, index) => {
    const outcome = sweepLeg(options.sweep, leg.from, leg.to, halfExtents);
    if (outcome.kind === "contact") blockedSegments.push(index);
    else if (!isFree(outcome)) unresolvedChecks += 1;
  });

  // 4. Terrain along the legs: the ground under a leg must stay clear of the
  //    flight path, not just under its two endpoints.
  legs.forEach((leg, index) => {
    const verdict = terrainAlongLeg({
      terrainHeight: options.terrainHeight,
      from: leg.from,
      to: leg.to,
      clearance,
      step: terrainStep,
    });
    if (verdict.blocked) terrainBlockedSegments.push(index);
    if (verdict.unknown) unresolvedChecks += 1;
  });

  // 5. Reachability: the climb / descent envelope and the turn radius.
  const envelope = flightEnvelope(options.flight);
  if (!envelope) {
    // No envelope: neither the legs' angles nor the turns' radii can be
    // decided, so the course stays undecided (fail-closed).
    unresolvedChecks += 1;
  } else {
    legs.forEach((leg, index) => {
      const dy = leg.to[1] - leg.from[1];
      const run = Math.hypot(leg.to[0] - leg.from[0], leg.to[2] - leg.from[2]);
      const angle = Math.atan2(dy, run);
      if (dy > 0 && angle > envelope.maxClimb + SAFETY_EPSILON) unreachableLegs.push(index);
      else if (dy < 0 && -angle > envelope.maxDescent + SAFETY_EPSILON) unreachableLegs.push(index);
    });
    // The turn points are the checkpoints where two legs meet: the first
    // checkpoint (the spawn leg meets the first leg) and every checkpoint
    // that has both an incoming and an outgoing leg.
    for (let index = 0; index + 1 < legs.length; index += 1) {
      const incoming = groundTrack(legs[index].from, legs[index].to);
      const outgoing = groundTrack(legs[index + 1].from, legs[index + 1].to);
      // Two legs without a ground track cannot decide the turn.
      if (!incoming || !outgoing) {
        unresolvedChecks += 1;
        continue;
      }
      const cosine = Math.max(-1, Math.min(1, incoming.x * outgoing.x + incoming.z * outgoing.z));
      const theta = Math.acos(cosine);
      // A hairpin (theta → pi) has no finite radius: it is never flyable.
      if (theta >= U_TURN_RAD) {
        unreachableTurns.push(index);
        continue;
      }
      // Both legs have to be long enough to hold the turn's own radius.
      const required = envelope.minTurnRadius * Math.tan(theta / 2);
      if (
        incoming.length < required - SAFETY_EPSILON
        || outgoing.length < required - SAFETY_EPSILON
      ) {
        unreachableTurns.push(index);
      }
    }
  }

  // A blocked leg is a blocked course: the corridor is part of the course.
  const safe = blockedRings.length === 0
    && blockedSegments.length === 0
    && terrainBlockedSegments.length === 0
    && unreachableLegs.length === 0
    && unreachableTurns.length === 0
    && unresolvedChecks === 0;
  return {
    safe,
    spawn,
    ringHeights,
    blockedRings,
    blockedSegments,
    terrainBlockedSegments,
    unreachableLegs,
    unreachableTurns,
    unresolvedChecks,
  };
}
