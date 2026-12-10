/**
 * Flight trial: the deterministic bridge between the flight kernel and a V2
 * game. The kernel already owns physics, course and mission; this module only
 * decides where a run happens, how a fixed step advances it and what a HUD
 * snapshot looks like.
 *
 * The course is a ring loop around the City's anchor centroid. It deliberately
 * does not read building obstacles: the V2 world exposes objects/volumes, but the first
 * formal-entry slice needs a course that is guaranteed to exist and is cheap to
 * reproduce in tests. A later slice can replace `buildTrialCourse` with the
 * obstacle-aware `generateRaceCourse` without touching the step/HUD contract.
 *
 * The run itself is no longer blind to the world: the caller injects a terrain
 * probe (the ground floor follows the sampled terrain instead of a constant)
 * and a collision probe (the host's frozen solid set, swept once per fixed
 * step). Ground hits fail the run, a building hit fails it too, and a sweep
 * that cannot decide fails closed — `unresolved` is never read as "no
 * obstacle". Countdown/timeout use wall time.
 */
import type { FlightParams, FlightSimState } from "./FlightSimulation";
import { flightParamsFor, initialSimState, stepFlight } from "./FlightSimulation";
import type { CourseRing, RaceCourse } from "./RaceCourse";
import { RaceMission } from "./RaceMission";
import type { RaceMissionSnapshot, RaceStatus, RaceStepEvent } from "./RaceMission";
import { flightPitchAngle } from "./attitude";
import type { FlightCollisionProbe } from "./collision";
import type { FlightInputState, FlightVec3 } from "./types";

export type FlightTrialAnchor = Readonly<{ position: FlightVec3 }>;

/**
 * Course safety hook: the caller validates the generated course against the
 * host's frozen world (spawn point, checkpoints, corridor) and returns either
 * an adjusted course or an explicit "unsafe" verdict.
 *
 * The trial applies the verdict — it never decides on its own what "safe"
 * means, because only the caller knows which world the course is checked
 * against.
 */
export type FlightCourseSafety = (input: Readonly<{
  rings: readonly CourseRing[];
  start: FlightSimState;
  params: FlightParams;
}>) =>
  | Readonly<{ rings: readonly CourseRing[]; start: FlightSimState }>
  | Readonly<{ unsafe: string }>;

export type FlightTrialOptions = Readonly<{
  cityId: string;
  seed: number;
  anchors: readonly FlightTrialAnchor[];
  gateCount?: number;
  /** Ring-loop radius in world units. */
  radius?: number;
  timeLimitMs?: number;
  /** Test seam; production derives the params from the City size. */
  params?: FlightParams;
  /**
   * Building collision probe, in the kernel's layout units. Absent means the
   * host injected no collision surface at all — which is reported, never
   * silently read as "no obstacles".
   */
  collision?: FlightCollisionProbe;
  /**
   * Terrain height at a kernel position, in the kernel's layout units.
   * null means the host cannot sample the terrain there.
   */
  terrainHeight?: (x: number, z: number) => number | null;
  /**
   * Fail the run when the collision surface is missing instead of running it
   * as an explicitly unverified flight. Off by default: the Runner does not
   * inject a surface yet, and a run that cannot be verified must not be
   * reported as a clean success.
   */
  requireCollisionSurface?: boolean;
  /** Optional course safety check against the host's frozen world. */
  courseSafety?: FlightCourseSafety;
}>;

export type FlightTrialSnapshot = Readonly<{
  status: RaceStatus | "idle";
  outcome: "success" | "failure" | null;
  reason: string;
  speed: number;
  altitude: number;
  gatesPassed: number;
  gateCount: number;
  targetGate: number;
  elapsedMs: number;
  remainingMs: number;
  countdownMs: number;
  position: FlightVec3;
  heading: number;
  /** "available" once a collision surface answered a sweep. */
  collisionSurface: "available" | "unavailable";
  /**
   * "terrain" when the ground floor follows the sampled terrain, "flat" when
   * the host offers no terrain face at all, and "unknown" when a terrain face
   * exists but could not answer — a failed sample is never reported as flat
   * ground.
   */
  groundSurface: "terrain" | "flat" | "unknown";
}>;

export type FlightTrialStep = Readonly<{
  outcome: "success" | "failure" | null;
  reason: string;
  events: readonly RaceStepEvent[];
}>;

export type FlightTrial = Readonly<{
  course: RaceCourse;
  params: FlightParams;
  state: FlightSimState;
  snapshot(): FlightTrialSnapshot;
  target(): CourseRing | null;
  step(input: FlightInputState, dtSeconds: number, wallDtSeconds?: number): FlightTrialStep;
}>;

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

/**
 * The aircraft stops at the certified collision-free prefix of a step: the
 * position is interpolated along the flown segment, the attitude is kept.
 */
const stopAt = (from: FlightSimState, to: FlightSimState, safeFraction: number): FlightSimState => {
  const t = clamp(safeFraction, 0, 1);
  return {
    ...to,
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: from.z + (to.z - from.z) * t,
  };
};

function centreOf(anchors: readonly FlightTrialAnchor[]): FlightVec3 {
  if (anchors.length === 0) return [0, 0, 0];
  let x = 0, y = 0, z = 0;
  for (const anchor of anchors) {
    x += anchor.position[0];
    y += anchor.position[1];
    z += anchor.position[2];
  }
  return [x / anchors.length, y / anchors.length, z / anchors.length];
}

function extentOf(anchors: readonly FlightTrialAnchor[], centre: FlightVec3): number {
  let extent = 0;
  for (const anchor of anchors) {
    extent = Math.max(extent, Math.hypot(anchor.position[0] - centre[0], anchor.position[2] - centre[2]));
  }
  return extent;
}

/** Deterministic ring loop; gate normal is the horizontal tangent of the loop. */
export function buildTrialCourse(options: FlightTrialOptions): { course: RaceCourse; params: FlightParams; start: FlightSimState; unsafe: string | null } {
  const centre = centreOf(options.anchors);
  const anchorsExtent = extentOf(options.anchors, centre);
  const radius = clamp(options.radius ?? Math.max(70, anchorsExtent * 1.1), 24, 320);
  const gateCount = clamp(Math.round(options.gateCount ?? 8), 2, 24);
  const diagonal = Math.max(200, radius * 2.4);
  const params = options.params ?? flightParamsFor(diagonal);
  const altitude = centre[1] + Math.max(24, radius * 0.35);
  // The course has to clear the terrain it flies over: a gate below the ground
  // would start the aircraft inside the hill it is meant to race above.
  const clearance = params.planeRadius * 2 + 8;
  const terrainAt = (x: number, z: number): number | null => {
    if (!options.terrainHeight) return null;
    const sampled = options.terrainHeight(x, z);
    return sampled !== null && Number.isFinite(sampled) ? Math.max(0, sampled) : null;
  };
  const rings: CourseRing[] = [];
  for (let index = 0; index < gateCount; index += 1) {
    const angle = (Math.PI * 2 * index) / gateCount;
    const x = centre[0] + Math.cos(angle) * radius;
    const z = centre[2] + Math.sin(angle) * radius;
    const baseY = altitude + Math.sin(angle * 2) * Math.min(12, radius * 0.18);
    const terrainY = terrainAt(x, z);
    const y = terrainY === null ? baseY : Math.max(baseY, terrainY + clearance);
    // Hole normal points along the loop tangent: (-sin, 0, cos).
    rings.push({ x, y, z, nx: -Math.sin(angle), ny: 0, nz: Math.cos(angle), radius: 12 });
  }
  const circumference = Math.PI * 2 * radius;
  const referenceMs = Math.round((circumference / Math.max(1, params.cruiseSpeed)) * 1000);
  const timeLimitMs = Math.max(Math.round(options.timeLimitMs ?? 0), referenceMs * 3, 90_000);
  const course: RaceCourse = {
    kind: "generated",
    rings,
    timeLimitMs,
    referenceMs,
    ringRadius: 12,
    courseId: `flight-trial-v1:${options.cityId}:${options.seed}:${gateCount}:${Math.round(radius)}`,
    variant: 1,
  };
  const first = rings[0];
  const startDistance = radius >= 60 ? 28 : 14;
  const start: FlightSimState = initialSimState({
    x: first.x - first.nx * startDistance,
    y: first.y,
    z: first.z - first.nz * startDistance,
    // Model/kernel forward is (cos heading, 0, sin heading): the tangent is +Z at gate 0.
    heading: Math.atan2(first.nz, first.nx),
  }, params);
  let unsafe: string | null = null;
  let safeRings = rings;
  let safeStart = start;
  if (options.courseSafety) {
    const verdict = options.courseSafety({ rings, start, params });
    if ("unsafe" in verdict) {
      unsafe = verdict.unsafe;
    } else {
      safeRings = [...verdict.rings];
      safeStart = verdict.start;
    }
  }
  const safeCourse: RaceCourse = { ...course, rings: safeRings };
  return { course: safeCourse, params, start: safeStart, unsafe };
}

export function createFlightTrial(options: FlightTrialOptions): FlightTrial {
  const { course, params, start, unsafe } = buildTrialCourse(options);
  const mission = new RaceMission(course, params);
  let state = start;
  let outcome: "success" | "failure" | null = null;
  let reason = "";
  let settled = false;

  const snapshot = (): FlightTrialSnapshot => {
    const missionState: RaceMissionSnapshot = mission.snapshot();
    return {
      status: settled ? missionState.status : missionState.status === "countdown" ? "countdown" : "racing",
      outcome,
      reason,
      speed: state.speed,
      altitude: state.y,
      gatesPassed: missionState.progress,
      gateCount: course.rings.length,
      targetGate: missionState.targetIndex,
      elapsedMs: Math.round(missionState.elapsedMs),
      remainingMs: Math.round(missionState.remainingMs),
      countdownMs: Math.round(missionState.countdownRemainingMs),
      position: [state.x, state.y, state.z],
      heading: state.heading,
      collisionSurface,
      groundSurface: groundState,
    };
  };

  const settle = (nextOutcome: "success" | "failure", nextReason: string): void => {
    if (settled) return;
    settled = true;
    outcome = nextOutcome;
    reason = nextReason;
  };

  // An unsafe course is decided before the first tick: the run fails closed
  // instead of spawning an aircraft inside a building.
  if (unsafe) settle("failure", unsafe);

  // Ground floor: the sampled terrain (kernel units) plus the aircraft's
  // safety radius. Without a terrain probe it falls back to the flat floor
  // max(0, 0) + planeRadius*0.5 the first formal slice used.
  // A failed terrain sample is "unknown", not "height 0": the caller fails
  // closed on it instead of flying over an imaginary flat plain.
  let groundState: "terrain" | "flat" | "unknown" = options.terrainHeight ? "terrain" : "flat";
  const groundHeightAt = (x: number, z: number): number | null => {
    if (!options.terrainHeight) return 0;
    const sampled = options.terrainHeight(x, z);
    if (sampled === null || !Number.isFinite(sampled)) {
      groundState = "unknown";
      return null;
    }
    return Math.max(0, sampled);
  };
  // A collision surface that never answered leaves the run unverified: it must
  // not be reported as a clean success.
  let collisionSurface: "available" | "unavailable" = "unavailable";

  const step = (input: FlightInputState, dtSeconds: number, wallDtSeconds?: number): FlightTrialStep => {
    if (settled) return { outcome, reason, events: [] };
    const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 1 / 60;
    // Mission countdown/timeout advance on wall time; physics stays on frame dt.
    // wallDt may be 0 (a later fixed step of a slow frame whose wall gap was already
    // credited by the mission clock); only a missing/invalid value falls back to dt.
    const wallDt = wallDtSeconds === undefined
      ? dt
      : (Number.isFinite(wallDtSeconds) && wallDtSeconds >= 0 ? wallDtSeconds : dt);
    const missionState = mission.snapshot();
    if (missionState.status === "countdown") {
      const events = mission.tickCountdown(wallDt * 1000);
      if (events.some(event => event.type === "countdown-done")) {
        // Freeze the aircraft through the countdown; the first physics step starts now.
      }
      return { outcome: null, reason: "", events };
    }
    if (missionState.status !== "racing") {
      if (missionState.status === "finished") {
        settle("success", collisionSurface === "unavailable" ? "flight_trial_complete_unverified" : "flight_trial_complete");
      } else if (missionState.status === "failed") settle("failure", "flight_trial_failed");
      return { outcome, reason, events: [] };
    }
    const previous = state;
    state = stepFlight(state, input, dt, params);
    const ground = groundHeightAt(state.x, state.z);
    if (ground === null) {
      // The ground could not be sampled: the run must not continue on an
      // invented flat floor, and it must not be reported as a ground crash
      // either — the ground is unknown, so the run fails closed.
      settle("failure", "flight_trial_terrain_unresolved");
      return { outcome, reason, events: mission.failCrash() };
    }
    if (state.y <= ground + params.planeRadius * 0.5) {
      const events = mission.failCrash();
      settle("failure", "flight_trial_ground_crash");
      return { outcome, reason, events };
    }
    // Building collision: the host's frozen solid set, swept along this step.
    if (options.collision) {
      const hit = options.collision({
        from: [previous.x, previous.y, previous.z],
        to: [state.x, state.y, state.z],
        heading: previous.heading,
        pitch: flightPitchAngle(previous),
        roll: previous.bank,
        halfLength: params.planeRadius,
        halfWidth: params.planeRadius,
        halfHeight: params.planeRadius,
      });
      if (hit.kind === "contact" || hit.kind === "unresolved") {
        // Stop at the certified collision-free prefix: the aircraft must not
        // pass through the wall it just touched.
        state = stopAt(previous, state, hit.safeFraction);
        settle("failure", hit.kind === "contact" ? "flight_trial_building_crash" : "flight_trial_collision_unresolved");
        return { outcome, reason, events: mission.failCrash() };
      }
      if (hit.kind === "unavailable") {
        collisionSurface = "unavailable";
        if (options.requireCollisionSurface) {
          settle("failure", "flight_trial_collision_surface_unavailable");
          return { outcome, reason, events: mission.failCrash() };
        }
      } else {
        collisionSurface = "available";
      }
    }
    const events = mission.step(
      { x: previous.x, y: previous.y, z: previous.z },
      { x: state.x, y: state.y, z: state.z },
      wallDt * 1000,
    );
    if (events.some(event => event.type === "finished")) {
      settle("success", collisionSurface === "unavailable" ? "flight_trial_complete_unverified" : "flight_trial_complete");
    }
    else if (events.some(event => event.type === "failed")) {
      const timedOut = mission.snapshot().remainingMs <= 0;
      settle("failure", timedOut ? "flight_trial_timeout" : "flight_trial_failed");
    }
    return { outcome, reason, events };
  };

  return Object.freeze({
    course,
    params,
    get state() { return state; },
    snapshot,
    target: () => course.rings[mission.snapshot().targetIndex] ?? null,
    step,
  });
}

/** Plain HUD payload shared by the V2 entry and tests. */
export function flightHud(trial: FlightTrial): Record<string, unknown> {
  const snapshot = trial.snapshot();
  return {
    game: "miami.flight",
    mode: "race",
    status: snapshot.status,
    speed: Math.round(snapshot.speed * 10) / 10,
    altitude: Math.round(snapshot.altitude * 10) / 10,
    gatesPassed: snapshot.gatesPassed,
    gateCount: snapshot.gateCount,
    targetGate: snapshot.targetGate + 1,
    remainingSeconds: Math.ceil(snapshot.remainingMs / 1000),
    countdownSeconds: Math.ceil(snapshot.countdownMs / 1000),
    collisionSurface: snapshot.collisionSurface,
    groundSurface: snapshot.groundSurface,
    hint: snapshot.status === "countdown"
      ? "countdown"
      : snapshot.status === "finished"
        ? "flight complete"
        : snapshot.status === "failed"
          ? "flight failed"
          : "W/S throttle, A/D turn, Up/Down climb",
  };
}
