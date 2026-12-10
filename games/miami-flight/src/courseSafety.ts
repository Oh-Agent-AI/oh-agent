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
 * Fail-closed rules:
 *
 *  - `unresolved` is never "free": a check the surface could not decide
 *    blocks the run instead of passing it.
 *  - unknown terrain is never flat ground: a terrain face that cannot answer
 *    leaves the check undecided.
 *  - a missing surface (`unavailable`) is not a safe course either.
 */
import type { CourseRing } from "./RaceCourse";
import type { FlightCollisionOutcome, FlightCollisionProbe, FlightOverlapProbe } from "./collision";
import type { FlightVec3 } from "./types";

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
  /** Checks the surface could not decide. */
  unresolvedChecks: number;
}>;

const DEFAULT_LIFT_STEP = 12;
const DEFAULT_MAX_LIFT = 400;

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
 * Checks the spawn point and every checkpoint against the frozen collision
 * index, lifts blocked checkpoints into free air, and sweeps the corridor
 * between them.
 */
export function checkCourseSafety(options: CourseSafetyOptions): CourseSafetyReport {
  const liftStep = Math.max(1, options.liftStep ?? DEFAULT_LIFT_STEP);
  const maxLift = options.maxLift ?? DEFAULT_MAX_LIFT;
  const { overlap, halfExtents } = options;
  const clearance = terrainClearance(halfExtents);
  let unresolvedChecks = 0;
  const blockedRings: number[] = [];
  const blockedSegments: number[] = [];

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

  // A blocked leg is a blocked course: the corridor is part of the course.
  const safe = blockedRings.length === 0 && blockedSegments.length === 0 && unresolvedChecks === 0;
  return { safe, spawn, ringHeights, blockedRings, blockedSegments, unresolvedChecks };
}
