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
 * hill.
 *
 * Fail-closed rules:
 *
 *  - `unresolved` is never "free": a check the surface could not decide
 *    blocks the run instead of passing it.
 *  - a missing surface (`unavailable`) is not a safe course either.
 */
import type { CourseRing } from "./RaceCourse";
import type { FlightCollisionOutcome, FlightOverlapProbe } from "./collision";
import type { FlightVec3 } from "./types";

export type CourseSafetyOptions = Readonly<{
  /** Spawn point, in kernel layout units. */
  start: FlightVec3;
  /** Course rings (checkpoints), in kernel layout units. */
  rings: readonly CourseRing[];
  /** Aircraft half extents, in kernel layout units. */
  halfExtents: FlightVec3;
  /** Overlap probe backed by the host's frozen collision index. */
  overlap: FlightOverlapProbe;
  /** Terrain height probe, in kernel layout units (null = unknown). */
  terrainHeight?: (x: number, z: number) => number | null;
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
  /** Checkpoints that could not be made free. */
  blockedRings: readonly number[];
  /** Corridor midpoints that are not flyable as the crow flies. */
  blockedSegments: readonly number[];
  /** Checks the surface could not decide. */
  unresolvedChecks: number;
}>;

const DEFAULT_LIFT_STEP = 12;
const DEFAULT_MAX_LIFT = 400;

const isFree = (outcome: FlightCollisionOutcome): boolean => outcome.kind === "clear";

/** The vertical clearance the aircraft needs above the terrain, in kernel units. */
const terrainClearance = (halfExtents: FlightVec3): number => halfExtents[1] * 2 + 8;

/**
 * Finds the lowest height at or above `fromY` where the body is free of
 * solids. Returns null when no height within the lift budget works.
 */
function findFreeHeight(
  overlap: FlightOverlapProbe,
  point: FlightVec3,
  halfExtents: FlightVec3,
  fromY: number,
  liftStep: number,
  maxLift: number,
): number | null {
  for (let lift = 0; lift <= maxLift; lift += liftStep) {
    const y = fromY + lift;
    const outcome = overlap([point[0], y, point[2]], halfExtents);
    if (outcome.kind === "contact") continue;
    if (!isFree(outcome)) return null;
    return y;
  }
  return null;
}

/**
 * Checks the spawn point and every checkpoint against the frozen collision
 * index, and lifts blocked checkpoints into free air.
 */
export function checkCourseSafety(options: CourseSafetyOptions): CourseSafetyReport {
  const liftStep = options.liftStep ?? DEFAULT_LIFT_STEP;
  const maxLift = options.maxLift ?? DEFAULT_MAX_LIFT;
  const { overlap, halfExtents } = options;
  const clearance = terrainClearance(halfExtents);
  let unresolvedChecks = 0;
  const blockedRings: number[] = [];
  const blockedSegments: number[] = [];

  // 1. Spawn point.
  const spawnOutcome = overlap(options.start, halfExtents);
  let spawn: FlightVec3 = options.start;
  if (spawnOutcome.kind === "contact") {
    const free = findFreeHeight(overlap, options.start, halfExtents, options.start[1], liftStep, maxLift);
    if (free === null) blockedRings.push(-1);
    else spawn = [options.start[0], free, options.start[2]];
  } else if (!isFree(spawnOutcome)) {
    unresolvedChecks += 1;
  }

  // 2. Checkpoints.
  const ringHeights: number[] = [];
  options.rings.forEach((ring, index) => {
    const outcome = overlap([ring.x, ring.y, ring.z], halfExtents);
    let height = ring.y;
    if (outcome.kind === "contact") {
      const free = findFreeHeight(overlap, [ring.x, ring.y, ring.z], halfExtents, ring.y, liftStep, maxLift);
      if (free === null) {
        blockedRings.push(index);
        height = ring.y;
      } else {
        height = free;
      }
    } else if (!isFree(outcome)) {
      unresolvedChecks += 1;
    }
    // The lifted ring must stay above the ground it flies over.
    const terrain = options.terrainHeight?.(ring.x, ring.z);
    if (terrain !== null && terrain !== undefined && Number.isFinite(terrain)) {
      height = Math.max(height, terrain + clearance);
    }
    ringHeights.push(height);
  });

  // 3. Corridor between two checkpoints.
  for (let index = 0; index + 1 < ringHeights.length; index += 1) {
    const from = options.rings[index];
    const to = options.rings[index + 1];
    const midpoint: FlightVec3 = [
      (from.x + to.x) / 2,
      Math.max(ringHeights[index], ringHeights[index + 1]),
      (from.z + to.z) / 2,
    ];
    const outcome = overlap(midpoint, halfExtents);
    if (outcome.kind === "contact") blockedSegments.push(index);
    else if (!isFree(outcome)) unresolvedChecks += 1;
  }

  const safe = blockedRings.length === 0 && unresolvedChecks === 0;
  return { safe, spawn, ringHeights, blockedRings, blockedSegments, unresolvedChecks };
}
