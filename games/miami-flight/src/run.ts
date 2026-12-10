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
import { createPhysicsProbe, readPhysicsSurface } from "./collision";
import { createTerrainProbe, flightAnchorsInKernelUnits } from "./units";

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

export const flightRun = defineGameV2({
  id: "miami.flight",
  setup(context) {
    const header = context.world.header();
    const anchors = context.world.anchors({ limit: 64 }).items;
    const trial = createFlightTrial({
      cityId: header.cityId,
      seed: header.seed,
      // The world API speaks metres, the kernel speaks City layout units: the
      // conversion happens once, at this boundary.
      anchors: flightAnchorsInKernelUnits(anchors.map(anchor => ({ position: anchor.position }))),
      // Real terrain: the ground floor follows the sampled height. The probe
      // answers null when the host cannot sample the terrain.
      terrainHeight: createTerrainProbe(context.world),
      // Real buildings: the host's frozen solid set, swept every fixed step.
      // A missing surface stays visible instead of reading as "no obstacles".
      collision: createPhysicsProbe(readPhysicsSurface(context)),
      // The Runner injects no collision surface yet, so a flight that could
      // not be checked for buildings is reported as unverified rather than as a
      // clean success. Flip this to true once the host injects the surface:
      // a missing surface then fails the run outright.
      requireCollisionSurface: false,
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
    let finished = false;
    const missionClock = createMissionClock(() => performance.now());
    context.onFixedUpdate((dtSeconds) => {
      if (finished) return;
      // Slow frames run several fixed steps back-to-back; the mission clock
      // credits each frame's wall gap once (F23) and never lags the fixed step.
      const wallDt = missionClock.advance(dtSeconds);
      const result = trial.step(flightInputFrom(context.input.actions()), dtSeconds, wallDt);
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
      for (const entity of entities) context.entities.destroy(entity);
    });
  },
});
