/**
 * Formal `flight-run` entry: a real fixed-step game on the V2 host.
 *
 * It is intentionally not the preview shell. The run reads the City anchor
 * centroid, builds a deterministic ring loop, spawns the plane and gate
 * prefabs declared by the manifest, and advances the shipped flight kernel
 * every fixed tick. The host's render port follows the first spawned entity,
 * so the plane is what the player sees; gates are plain `model/glb` entities.
 *
 * The slice is honest about its limits: there is no building-obstacle collision or
 * cinematic camera yet, and the gate art is a placeholder torus. Ground hits fail
 * the run; mission countdown/timeout advance on wall clock. A later slice can swap
 * `buildTrialCourse` for the obstacle-aware course generator without changing this
 * entry's lifecycle contract.
 */
import { defineGameV2 } from "@oh-agent/city-game-sdk";
import type { FlightInputState } from "./types";
import { createFlightTrial, flightHud } from "./trial";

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
      anchors: anchors.map(anchor => ({ position: anchor.position })),
    });

    // Spawn the plane first: the render port's chase camera focuses the first
    // owned entity, and focusing gate 0 would leave the plane off-screen.
    const plane = context.entities.spawn("plane", {
      position: [trial.state.x, trial.state.y, trial.state.z],
      rotation: [0, -trial.state.heading, 0],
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
    let lastWallMs = 0;
    context.onFixedUpdate((dtSeconds) => {
      if (finished) return;
      const wallNow = performance.now();
      // Prefer wall gap so slow frames do not stretch the mission timer; never
      // fall behind the fixed step (keeps host unit tests / smooth 60fps honest).
      const wallGap = lastWallMs > 0 ? Math.max(0, (wallNow - lastWallMs) / 1000) : dtSeconds;
      lastWallMs = wallNow;
      const wallDt = Math.max(dtSeconds, wallGap);
      const result = trial.step(flightInputFrom(context.input.actions()), dtSeconds, wallDt);
      const state = trial.state;
      context.entities.update(plane, {
        position: [state.x, state.y, state.z],
        rotation: [0, -state.heading, 0],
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
