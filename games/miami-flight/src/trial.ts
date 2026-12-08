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
 * Ground hits (y ≤ planeRadius·0.5) fail the run; countdown/timeout use wall time.
 */
import type { FlightParams, FlightSimState } from "./FlightSimulation";
import { flightParamsFor, initialSimState, stepFlight } from "./FlightSimulation";
import type { CourseRing, RaceCourse } from "./RaceCourse";
import { RaceMission } from "./RaceMission";
import type { RaceMissionSnapshot, RaceStatus, RaceStepEvent } from "./RaceMission";
import type { FlightInputState } from "./types";

export type FlightVec3 = readonly [number, number, number];

export type FlightTrialAnchor = Readonly<{ position: FlightVec3 }>;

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
export function buildTrialCourse(options: FlightTrialOptions): { course: RaceCourse; params: FlightParams; start: FlightSimState } {
  const centre = centreOf(options.anchors);
  const anchorsExtent = extentOf(options.anchors, centre);
  const radius = clamp(options.radius ?? Math.max(70, anchorsExtent * 1.1), 24, 320);
  const gateCount = clamp(Math.round(options.gateCount ?? 8), 2, 24);
  const diagonal = Math.max(200, radius * 2.4);
  const params = options.params ?? flightParamsFor(diagonal);
  const altitude = centre[1] + Math.max(24, radius * 0.35);
  const rings: CourseRing[] = [];
  for (let index = 0; index < gateCount; index += 1) {
    const angle = (Math.PI * 2 * index) / gateCount;
    const x = centre[0] + Math.cos(angle) * radius;
    const z = centre[2] + Math.sin(angle) * radius;
    const y = altitude + Math.sin(angle * 2) * Math.min(12, radius * 0.18);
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
  return { course, params, start };
}

export function createFlightTrial(options: FlightTrialOptions): FlightTrial {
  const { course, params, start } = buildTrialCourse(options);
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
    };
  };

  const settle = (nextOutcome: "success" | "failure", nextReason: string): void => {
    if (settled) return;
    settled = true;
    outcome = nextOutcome;
    reason = nextReason;
  };

  // Ground floor for the formal trial slice (no full terrain world). Matches
  // FlightCollision's water/terrain floor of max(0, terrain) plus planeRadius*0.5.
  const groundHitY = params.planeRadius * 0.5;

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
      if (missionState.status === "finished") settle("success", "flight_trial_complete");
      else if (missionState.status === "failed") settle("failure", "flight_trial_failed");
      return { outcome, reason, events: [] };
    }
    const previous = state;
    state = stepFlight(state, input, dt, params);
    if (state.y <= groundHitY) {
      const events = mission.failCrash();
      settle("failure", "flight_trial_ground_crash");
      return { outcome, reason, events };
    }
    const events = mission.step(
      { x: previous.x, y: previous.y, z: previous.z },
      { x: state.x, y: state.y, z: state.z },
      wallDt * 1000,
    );
    if (events.some(event => event.type === "finished")) settle("success", "flight_trial_complete");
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
    hint: snapshot.status === "countdown"
      ? "countdown"
      : snapshot.status === "finished"
        ? "flight complete"
        : snapshot.status === "failed"
          ? "flight failed"
          : "W/S throttle, A/D turn, Up/Down climb",
  };
}
