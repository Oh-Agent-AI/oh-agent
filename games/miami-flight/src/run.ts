/**
 * Formal `flight-run` entry: a real fixed-step game on the V2 host.
 *
 * It is intentionally not the preview shell. The run reads the City anchor
 * centroid, builds a deterministic ring loop, spawns the plane and gate
 * prefabs declared by the manifest, and advances the shipped flight kernel
 * every fixed tick. The host's render port follows the first spawned entity,
 * so the plane is what the player sees; gates are plain `model/glb` entities.
 *
 * The slice is honest about its limits: the gate art is a placeholder torus and
 * there is no cinematic camera yet. The world itself is real: the ground floor
 * follows the sampled terrain and every fixed step is swept against the host's
 * frozen solid set, so a building hit fails the run and an undecidable sweep
 * fails closed. Ground hits fail the run too; mission countdown/timeout advance
 * on wall clock. A later slice can swap `buildTrialCourse` for the
 * obstacle-aware course generator without changing this entry's lifecycle
 * contract.
 */
import { defineGameV2 } from "@oh-agent/city-game-sdk";
import type { FlightInputState } from "./types";
import { createFlightTrial, flightHud } from "./trial";
import { createMissionClock } from "./missionClock";
import { flightEntityRotation } from "./attitude";
import { createPhysicsOverlapProbe, createPhysicsProbe, readPhysicsSurface } from "./collision";
import { createTerrainProbe, flightAnchorsInKernelUnits } from "./units";
import { checkCourseSafety } from "./courseSafety";

const down = (actions: Readonly<Record<string, number | boolean>>, key: string): boolean => actions[key] === true;

/** Raw physical keys are the runner's stable input; `thrust` is the W/Up alias
 * for hosts that only forward the normalized action. ArrowUp stays pitch, as
 * in the legacy flight input table, so the alias must not double as throttle
 * when the raw key is present. */
export function flightInputFrom(actions: Readonly<Record<string, number | boolean>>): FlightInputState {
  return {
    throttleUp: down(actions, "KeyW") || (down(actions, "thrust") && !down(actions, "ArrowUp")),
    throttleDown: down(actions, "KeyS"),
    turnLeft: down(actions, "KeyA") || down(actions, "ArrowLeft"),
    turnRight: down(actions, "KeyD") || down(actions, "ArrowRight"),
    pitchUp: down(actions, "ArrowUp"),
    pitchDown: down(actions, "ArrowDown"),
  };
}

/** Semantic action value as a signed number (0 = no input). */
const semanticValue = (value: number | boolean): number =>
  typeof value === "number" ? value : value ? 1 : 0;

/**
 * Flight input from the host's **semantic** action map (RUN-02 W-F).
 *
 * The host maps physical keys, gamepad axes and touch controls onto gameplay
 * action names; the game asks for "throttle" / "steer" / "pitch" instead of
 * reading key codes. The raw key codes stay reachable through `actions()`, so
 * the legacy mapping keeps working as a fallback for hosts that did not map
 * the action yet — an action the host did not map reads as 0, never as a
 * fabricated value.
 *
 * `actionMapped` tells the two apart. A host that **mapped** the action owns
 * it: its value is the whole truth, so a semantic layer that reads 0 after
 * the mapping means "no input" (the player let go) and never falls back to
 * the raw key codes — otherwise a released control would be re-triggered by
 * the key that is still held. A host that did not map the action (or exposes
 * no `actionMapped` at all) keeps the legacy fallback: there is nothing to
 * read but the keys.
 *
 * `flightInputFrom` stays exported and unchanged (SPEC I-8 / R-9): the legacy
 * key semantics (ArrowUp is pitch, `thrust` is the W/Up alias) are still the
 * fallback whenever the semantic layer is silent.
 */
export function flightInputFromActions(input: {
  actions(): Readonly<Record<string, number | boolean>>;
  action?(name: string): number | boolean;
  /** True when the host mapped this action onto a semantic name. */
  actionMapped?(name: string): boolean;
}): FlightInputState {
  const legacy = flightInputFrom(input.actions());
  // A host that exposes no semantic layer reads as "no input", never as a
  // fabricated value: the legacy key mapping stays the fallback.
  const semantic = (name: string): number => {
    const read = input.action;
    if (typeof read !== "function") return 0;
    return semanticValue(read.call(input, name));
  };
  // Mapped actions are authoritative; unmapped ones keep the legacy fallback.
  const mapped = (name: string): boolean => {
    const probe = input.actionMapped;
    const read = input.action;
    if (typeof probe !== "function" || typeof read !== "function") return false;
    try {
      return probe.call(input, name) === true;
    } catch {
      return false;
    }
  };
  const throttle = semantic("throttle");
  const steer = semantic("steer");
  const pitch = semantic("pitch");
  const throttleMapped = mapped("throttle");
  const steerMapped = mapped("steer");
  const pitchMapped = mapped("pitch");
  return {
    throttleUp: throttle > 0 || (!throttleMapped && throttle === 0 && legacy.throttleUp),
    throttleDown: throttle < 0 || (!throttleMapped && throttle === 0 && legacy.throttleDown),
    turnLeft: steer < 0 || (!steerMapped && steer === 0 && legacy.turnLeft),
    turnRight: steer > 0 || (!steerMapped && steer === 0 && legacy.turnRight),
    pitchUp: pitch > 0 || (!pitchMapped && pitch === 0 && legacy.pitchUp),
    pitchDown: pitch < 0 || (!pitchMapped && pitch === 0 && legacy.pitchDown),
  };
}

export const flightRun = defineGameV2({
  id: "miami.flight",
  setup(context) {
    const header = context.world.header();
    const anchors = context.world.anchors({ limit: 64 }).items;
    const terrainProbe = createTerrainProbe(context.world);
    const surface = readPhysicsSurface(context);
    const overlap = createPhysicsOverlapProbe(surface);
    // One probe, two questions: the flight's per-step sweep and the course
    // safety corridor sweep ask the same frozen collision index.
    const collision = createPhysicsProbe(surface);
    const trial = createFlightTrial({
      cityId: header.cityId,
      seed: header.seed,
      // The world API speaks metres, the kernel speaks City layout units: the
      // conversion happens once, at this boundary.
      anchors: flightAnchorsInKernelUnits(anchors.map(anchor => ({ position: anchor.position }))),
      // Real terrain: the ground floor follows the sampled height. The probe
      // answers null when the host cannot sample the terrain.
      terrainHeight: terrainProbe,
      // Real buildings: the host's frozen solid set, swept every fixed step.
      // A missing surface stays visible instead of reading as "no obstacles".
      collision,
      // The host injects the frozen collision surface on the formal Run path
      // (compileRunPhysics), so a flight that could not be checked for
      // buildings is a failure, not a quietly unverified success.
      requireCollisionSurface: true,
      // Course safety: the spawn point, every checkpoint and the corridor
      // between them are checked against the same frozen collision index the
      // flight itself is swept against. A blocked checkpoint is lifted into
      // free air; a course that cannot be made safe fails the run before the
      // first tick.
      courseSafety: ({ rings, start, params }) => {
        if (!surface) return { rings, start };
        const report = checkCourseSafety({
          start: [start.x, start.y, start.z],
          rings,
          halfExtents: [params.planeRadius, params.planeRadius, params.planeRadius],
          overlap,
          // The corridor is swept, not sampled: a midpoint check cannot see
          // the wall standing between two checkpoints.
          sweep: collision,
          terrainHeight: terrainProbe,
          // The flight envelope: the climb / descent angles and the turn
          // radii of the corridor are decided against the aircraft the
          // kernel actually flies. Without it the safety pass cannot decide
          // the corridor at all.
          flight: {
            climbRate: params.climbRate,
            sinkRate: params.sinkRate,
            minSpeed: params.minSpeed,
            cruiseSpeed: params.cruiseSpeed,
            turnRate: params.turnRate,
          },
        });
        if (!report.safe) {
          return { unsafe: report.unresolvedChecks > 0 ? "flight_trial_course_unresolved" : "flight_trial_course_unsafe" };
        }
        return {
          rings: rings.map((ring, index) => ({ ...ring, y: report.ringHeights[index] })),
          // The spawn keeps its own verified height: the safety pass may have
          // lifted it away from the first checkpoint's height.
          start: { ...start, x: report.spawn[0], y: report.spawn[1], z: report.spawn[2] },
        };
      },
    });

    // Spawn the plane first: the render port's chase camera focuses the first
    // owned entity, and focusing gate 0 would leave the plane off-screen.
    const plane = context.entities.spawn("plane", {
      position: [trial.state.x, trial.state.y, trial.state.z],
      rotation: flightEntityRotation(trial.state),
      scale: [1.4, 1.4, 1.4],
    });
    const entities: string[] = [plane];
    for (const gate of trial.course.rings) {
      // Torus axis is +Z, so yaw = atan2(nx, nz) aims the hole along the tangent.
      entities.push(context.entities.spawn("gate", {
        position: [gate.x, gate.y, gate.z],
        rotation: [0, Math.atan2(gate.nx, gate.nz), 0],
        scale: [gate.radius, gate.radius, gate.radius],
      }));
    }

    context.ui.setHud(flightHud(trial));
    // The SDK camera owns the chase view (RUN-02 W-D): the game asks it to
    // follow the aircraft by id instead of relying on "the first spawned
    // entity gets the camera". A host without a camera port leaves the face
    // absent — the game feature-detects it and never assumes it is missing.
    context.camera?.follow(plane, { mode: "chase" });
    let finished = false;
    // The mission clock reads the host's active run clock: the game no longer
    // keeps its own wall-clock semantics (RUN-02 W-F / I-6).
    const missionClock = createMissionClock(() => {
      const clock = context.clock as { activeRunMs?: () => number } | undefined;
      // The host run clock is the authority. A host without a clock face is a
      // legacy path only: it falls back to the local wall clock, never to a
      // second time semantics of the game's own.
      return typeof clock?.activeRunMs === "function" ? clock.activeRunMs() : performance.now();
    });
    context.onFixedUpdate((dtSeconds) => {
      if (finished) return;
      // Slow frames run several fixed steps back-to-back; the mission clock
      // credits each frame's wall gap once (F23) and never lags the fixed step.
      const wallDt = missionClock.advance(dtSeconds);
      const result = trial.step(flightInputFromActions(context.input), dtSeconds, wallDt);
      const state = trial.state;
      context.entities.update(plane, {
        position: [state.x, state.y, state.z],
        rotation: flightEntityRotation(state),
      });
      context.ui.setHud(flightHud(trial));
      if (result.outcome) {
        finished = true;
        context.finish(result.outcome, result.reason);
      }
    });
    context.onDispose(() => {
      // Give the camera back before the entities it may follow are destroyed.
      context.camera?.release();
      for (const entity of entities) context.entities.destroy(entity);
    });
  },
});
