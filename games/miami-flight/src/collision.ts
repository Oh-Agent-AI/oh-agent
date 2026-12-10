/**
 * Building collision for the formal flight entry.
 *
 * The kernel owns the flight physics, the host owns the world: this module is
 * the seam between them. Once per fixed step the trial asks one question —
 * "does the aircraft body hit a building between here and there?" — and this
 * module answers it through the host's public `physics` surface.
 *
 * Three rules shape the code (RUN-02 SPEC §7 I-3 / I-4, §6.1.1 C-7):
 *
 *  - `unresolved` is never `clear`: a sweep that cannot decide fails the run.
 *  - a missing surface is never "no obstacles": it is reported as
 *    `unavailable`, and the trial turns that into an explicitly unverified
 *    outcome instead of a clean success.
 *  - the surface speaks metres, the kernel speaks City layout units
 *    (1 unit = 2 m): the conversion happens here, once, through the scale
 *    single source (`@oh-agent/city-sdk/scale`).
 */
import type { PhysicsAPIV1, PhysicsQueryV1 } from "@oh-agent/city-game-sdk";
import { toMeters } from "@oh-agent/city-sdk/scale";
import type { FlightVec3 } from "./types";

/** One sweep request, in the kernel's layout units. */
export type FlightCollisionQuery = Readonly<{
  from: FlightVec3;
  to: FlightVec3;
  heading: number;
  pitch: number;
  roll: number;
  halfLength: number;
  halfWidth: number;
  halfHeight: number;
}>;

/**
 * What one sweep learned. `safeFraction` is the certified collision-free
 * prefix of the swept path (a fraction, not a length).
 */
export type FlightCollisionOutcome =
  | Readonly<{ kind: "clear" }>
  | Readonly<{ kind: "contact"; safeFraction: number; obstacleId: string | null }>
  | Readonly<{ kind: "unresolved"; safeFraction: number; reason: string }>
  | Readonly<{ kind: "unavailable" }>;

export type FlightCollisionProbe = (query: FlightCollisionQuery) => FlightCollisionOutcome;

/**
 * Point overlap probe, in the kernel's layout units. It answers the same
 * question the sweep answers — "is this body inside a solid?" — through the
 * **same** host collision index, so the course safety check never needs a
 * second copy of the world geometry.
 */
export type FlightOverlapProbe = (
  point: FlightVec3,
  halfExtents: FlightVec3,
) => FlightCollisionOutcome;

const clampFraction = (value: number): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;

const toMetreVec = (value: FlightVec3): FlightVec3 =>
  [toMeters(value[0]), toMeters(value[1]), toMeters(value[2])];

/**
 * Feature-detects the collision surface on the game context. The SDK declares
 * it optional: a host that injected no frozen solid set leaves it absent, and
 * that state has to stay visible instead of degrading into "clear".
 */
export function readPhysicsSurface(context: unknown): PhysicsAPIV1 | undefined {
  const surface = (context as { physics?: unknown } | null | undefined)?.physics;
  if (!surface || typeof (surface as PhysicsAPIV1).sweep !== "function") return undefined;
  return surface as PhysicsAPIV1;
}

/**
 * Adapter: the trial's kernel-unit query becomes a metre-space sweep.
 *
 * `unresolved` — and a surface that throws — is reported as `unresolved`,
 * never as `clear`; the caller fails closed on it.
 */
export function createPhysicsProbe(surface: PhysicsAPIV1 | undefined): FlightCollisionProbe {
  if (!surface) return () => ({ kind: "unavailable" });
  return (query) => {
    let result: ReturnType<PhysicsAPIV1["sweep"]>;
    try {
      const request: PhysicsQueryV1 = {
        from: toMetreVec(query.from),
        to: toMetreVec(query.to),
        heading: query.heading,
        pitch: query.pitch,
        roll: query.roll,
        halfLength: toMeters(query.halfLength),
        halfWidth: toMeters(query.halfWidth),
        halfHeight: toMeters(query.halfHeight),
      };
      result = surface.sweep(request);
    } catch {
      return { kind: "unresolved", safeFraction: 0, reason: "physics_sweep_failed" };
    }
    if (!result || typeof result.status !== "string") {
      return { kind: "unresolved", safeFraction: 0, reason: "physics_result_invalid" };
    }
    const safeFraction = clampFraction(result.lastSafeFraction);
    if (result.status === "clear") return { kind: "clear" };
    if (result.status === "contact") {
      return { kind: "contact", safeFraction, obstacleId: result.contact?.obstacleId ?? null };
    }
    if (result.status === "unresolved") {
      return { kind: "unresolved", safeFraction, reason: result.reason };
    }
    // An unknown status is never "clear": the surface contract only knows
    // clear / contact / unresolved, and anything else means the host spoke a
    // dialect this build does not understand. Reading it as clear would turn
    // an unknown answer into a trusted success, so it fails closed instead.
    return { kind: "unresolved", safeFraction: 0, reason: `physics_status_unknown:${result.status}` };
  };
}

/**
 * Adapter: a kernel-unit point becomes a metre-space overlap query.
 *
 * The same fail-closed rules as the sweep apply: an unknown status, a
 * malformed result or a throwing surface is `unresolved`, never "free".
 */
export function createPhysicsOverlapProbe(surface: PhysicsAPIV1 | undefined): FlightOverlapProbe {
  if (!surface) return () => ({ kind: "unavailable" });
  return (point, halfExtents) => {
    let result: ReturnType<PhysicsAPIV1["overlap"]>;
    try {
      result = surface.overlap({
        from: toMetreVec(point),
        to: toMetreVec(point),
        heading: 0,
        pitch: 0,
        roll: 0,
        halfLength: toMeters(halfExtents[0]),
        halfWidth: toMeters(halfExtents[1]),
        halfHeight: toMeters(halfExtents[2]),
      });
    } catch {
      return { kind: "unresolved", safeFraction: 0, reason: "physics_overlap_failed" };
    }
    if (!result || typeof result.status !== "string") {
      return { kind: "unresolved", safeFraction: 0, reason: "physics_result_invalid" };
    }
    if (result.status === "clear") return { kind: "clear" };
    if (result.status === "contact") {
      return { kind: "contact", safeFraction: clampFraction(result.lastSafeFraction), obstacleId: result.contact?.obstacleId ?? null };
    }
    if (result.status === "unresolved") {
      return { kind: "unresolved", safeFraction: clampFraction(result.lastSafeFraction), reason: result.reason };
    }
    return { kind: "unresolved", safeFraction: 0, reason: `physics_status_unknown:${result.status}` };
  };
}
