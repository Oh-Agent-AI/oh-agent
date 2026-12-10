/** Metre <-> layout-unit adapter between the public physics contract and the
 * frozen collision index (RUN-02 SPEC §6.1.1, D-13 / C-1…C-4).
 *
 * The collision index keeps the engine's native space: **layout units**
 * (1 unit = 2 m). The public physics surface speaks **metres**, like every
 * other public world face. This file is the only place where the two spaces
 * meet — the index, its SAT geometry and its conservative-advancement CCD are
 * used as they are, never rebuilt or copied.
 *
 * The converted set is exhaustive (C-4):
 *
 *   converted: from, to, halfLength, halfWidth, halfHeight, contact.point
 *   untouched: lastSafeFraction (a length-prefix fraction), toi (a sweep
 *               parameter), normal (a direction), status, reason, revision,
 *               tests — and the index's own skin and budgets, which are
 *               index-space quantities and must not be rescaled.
 *
 * The scale comes from a single source, `@oh-agent/city-sdk/scale`, so the
 * SDK, the City host and the game packages cannot drift apart (C-3). Nothing
 * here hardcodes the ratio.
 */
import { m, toMeters } from "@oh-agent/city-sdk/scale";
import type {
  CollisionDimensions,
  CollisionIndex,
  CollisionPose,
  CollisionResult,
} from "./collisionIndex";
import type {
  CollisionResultV1,
  PhysicsAPIV1,
  PhysicsQueryV1,
  PhysicsUnavailableReasonV1,
  Vec3V1,
} from "../api/types";

type IndexVec3 = Readonly<{ x: number; y: number; z: number }>;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isFiniteVec3 = (value: unknown): value is Vec3V1 =>
  Array.isArray(value) && value.length === 3 && value.every(isFiniteNumber);

/** A malformed query is reported as `unresolved/invalid-input`, exactly like
 * the index reports an invalid pose — the surface never throws a raw type
 * error into game code. */
const isValidQuery = (value: unknown): value is PhysicsQueryV1 => {
  if (typeof value !== "object" || value === null) return false;
  const query = value as PhysicsQueryV1;
  return (
    isFiniteVec3(query.from) &&
    isFiniteVec3(query.to) &&
    isFiniteNumber(query.heading) &&
    isFiniteNumber(query.pitch) &&
    isFiniteNumber(query.roll) &&
    isFiniteNumber(query.halfLength) &&
    isFiniteNumber(query.halfWidth) &&
    isFiniteNumber(query.halfHeight)
  );
};

const toIndexVec3 = (value: Vec3V1): IndexVec3 => ({
  x: m(value[0]),
  y: m(value[1]),
  z: m(value[2]),
});

const toMetersVec3 = (value: IndexVec3): Vec3V1 => [
  toMeters(value.x),
  toMeters(value.y),
  toMeters(value.z),
];

const toIndexPose = (query: PhysicsQueryV1, position: Vec3V1): CollisionPose => ({
  ...toIndexVec3(position),
  heading: query.heading,
  pitch: query.pitch,
  roll: query.roll,
});

const toIndexDimensions = (query: PhysicsQueryV1): CollisionDimensions => ({
  halfLength: m(query.halfLength),
  halfWidth: m(query.halfWidth),
  halfHeight: m(query.halfHeight),
});

/** Converts one index-space result into the public metre-space contract.
 * Only `contact.point` is scaled: every other member is a ratio, a
 * direction, a counter or a revision. */
const toPublicResult = (result: CollisionResult): CollisionResultV1 => ({
  status: result.status,
  reason: result.reason,
  revision: result.revision,
  lastSafeFraction: result.lastSafeFraction,
  contact:
    result.contact === null
      ? null
      : {
          obstacleId: result.contact.obstacleId,
          toi: result.contact.toi,
          normal: [
            result.contact.normal.x,
            result.contact.normal.y,
            result.contact.normal.z,
          ] as Vec3V1,
          point: toMetersVec3(result.contact.point),
        },
  tests: result.tests,
});

/**
 * Metre-space physics surface over one built collision index.
 *
 * `mountablePolicy` is deliberately not exposed: the public surface never
 * lets a game decide that a curb is drivable over (SPEC §5.1).
 */
export function createMetersPhysicsApi(index: CollisionIndex): PhysicsAPIV1 {
  const invalidInput = (): CollisionResultV1 => ({
    status: "unresolved",
    reason: "invalid-input",
    revision: index.revision,
    lastSafeFraction: 0,
    contact: null,
    tests: 0,
  });
  const sweep = (query: PhysicsQueryV1): CollisionResultV1 => {
    if (!isValidQuery(query)) return invalidInput();
    return toPublicResult(
      index.sweep(
        toIndexPose(query, query.from),
        toIndexPose(query, query.to),
        toIndexDimensions(query),
      ),
    );
  };
  const overlap = (query: PhysicsQueryV1): CollisionResultV1 => {
    if (!isValidQuery(query)) return invalidInput();
    return toPublicResult(
      index.overlap(toIndexPose(query, query.from), toIndexDimensions(query)),
    );
  };
  return Object.freeze({ sweep, overlap });
}

/**
 * Explicitly unavailable surface: the frozen solid set could not be compiled
 * into a collision index (budget overflow or invalid input).
 *
 * Every query answers `unresolved` — never an empty obstacle set. A missing
 * entity set must read as "cannot decide", not as "nothing is there"
 * (SPEC C-7 / I-3).
 */
export function createUnavailablePhysicsApi(
  revision: string,
  reason: PhysicsUnavailableReasonV1,
): PhysicsAPIV1 {
  const unavailable = (): CollisionResultV1 => ({
    status: "unresolved",
    reason,
    revision,
    lastSafeFraction: 0,
    contact: null,
    tests: 0,
  });
  return Object.freeze({
    sweep: () => unavailable(),
    overlap: () => unavailable(),
  });
}
