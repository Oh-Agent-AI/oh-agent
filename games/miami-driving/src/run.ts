/**
 * Formal driving entries (RUN-03 W3-G, SPEC §6.1 / §8.1).
 *
 * They are intentionally not the preview shell: a run reads the host's frozen
 * support surface and frozen solid set, spawns the declared car model,
 * follows it with the host camera and advances the shipped driving kernel
 * every fixed tick. The kernel is the same one the City session drives, over
 * the same compiled region set — the formal Run reads it through the trusted
 * kernel faces (RUN-03 W3-A / W3-G), never through the bounded public metre
 * surface, so the support and out-of-bounds judgement is unchanged
 * (SPEC I3-17).
 *
 * The slice is honest about its limits:
 *
 *  - The car model is a low-poly placeholder (the same precedent as Flight's
 *    `plane.glb`): the rules kernel has no art.
 *  - The spawn point is the first road whose start is drivable and placeable;
 *    there is no "nearest surface" fallback (SPEC §5.1 rule 3, C3-05).
 *  - The goal is a road start within reach; the run ends when the car reaches
 *    it, when the mission clock runs out, or when the frozen world is
 *    revoked. Nothing else ends the run.
 *  - Two vehicles share this lifecycle: `driving-run` drives the ground car,
 *    `driving-run-vtol` flies the thruster car (D3-16). The manifest entry is
 *    the only thing that tells them apart (G3-20).
 */
import { defineGameV2, type GameContextV2 } from "@oh-agent/city-game-sdk";
import { DRIVING_PHYSICS_VERSION, initialDrivingState, type DrivingInputState, type DrivingState } from "./DrivingSimulation";
import { DrivingKernel, type KernelStepFn } from "./driving/DrivingKernel";
import { CONTINUOUS_DRIVING_QUERY_VERSION, ContinuousDrivingEnvironment, type ContinuousWorldBinding } from "./driving/ContinuousDrivingEnvironment";
import { VtolDrivingEnvironment } from "./driving/VtolDrivingEnvironment";
import { initialVtolState, stepVtolDriving, VTOL_PHYSICS_VERSION, type VtolDrivingState, type VtolInputState, type VtolWorld } from "./driving/vtolDriving";
import { DRIVING_COLLISION_VERSION } from "./driving/DrivingCollision";
import { GAMEPLAY_FOOTPRINT_PARAMS } from "./driving/surfaceFootprint";
import { GAMEPLAY_DRIVING_FOOTPRINT } from "./driving/vehicleFootprint";
import { CAR_DIMENSIONS } from "./carDimensions";
import { m, toMeters } from "./units";

/** The gameplay collider: the City car's body minus the forgiving horizontal inset. */
const GAMEPLAY_COLLIDER = Object.freeze({
  halfLength: CAR_DIMENSIONS.length / 2 - 0.12,
  halfWidth: CAR_DIMENSIONS.width / 2 - 0.12,
  halfHeight: CAR_DIMENSIONS.height / 2,
});
/** Height from the support plane to the collider centre (the City car's value). */
const COLLIDER_CENTER_HEIGHT = 0.55;
/** Goal radius in metres: arriving inside it ends the run. */
const GOAL_RADIUS_METERS = 10;
/** Mission clock budget in milliseconds (host run clock, D-4 / I3-08). */
const RUN_TIMEOUT_MS = 180_000;
/** How many road candidates the entry may try before giving up. */
const MAX_SPAWN_CANDIDATES = 24;
/** Surface kinds the thruster car's hover floor reads (the City session's set). */
const ALL_SURFACE_KINDS = ["carriageway", "junction", "bridge-deck", "ramp", "expressway-deck", "sidewalk", "island", "decor"] as const;

export type DrivingRunVehicle = "car" | "vtol";

const down = (actions: Readonly<Record<string, number | boolean>>, key: string): boolean => actions[key] === true;
const semanticValue = (value: number | boolean): number =>
  typeof value === "number" ? value : value ? 1 : 0;

/**
 * Driving input from the raw key snapshot (the City session's mapping).
 *
 * The raw keys stay the stable contract (SPEC I3-10): W / Up forward,
 * S / Down backward, A / Left left, D / Right right. Braking is NOT a separate
 * action: the kernel brakes when the input opposes the motion or when forward
 * and backward are held together, so the host's `brake` action (Space) is
 * deliberately unused here (SPEC F3-33).
 */
export function drivingInputFrom(actions: Readonly<Record<string, number | boolean>>): DrivingInputState {
  return {
    forward: down(actions, "KeyW") || down(actions, "ArrowUp"),
    backward: down(actions, "KeyS") || down(actions, "ArrowDown"),
    left: down(actions, "KeyA") || down(actions, "ArrowLeft"),
    right: down(actions, "KeyD") || down(actions, "ArrowRight"),
  };
}

/**
 * Driving input from the host's **semantic** action map (RUN-02 W-F).
 *
 * A host that mapped the action owns it: its value is the whole truth, so a
 * semantic layer that reads 0 after the mapping means "no input" (the player
 * let go) and never falls back to the raw key codes — otherwise a released
 * control would be re-triggered by the key that is still held. A host that
 * did not map the action keeps the raw-key fallback (SPEC I3-10).
 */
export function drivingInputFromActions(input: {
  actions(): Readonly<Record<string, number | boolean>>;
  action?(name: string): number | boolean;
  actionMapped?(name: string): boolean;
}): DrivingInputState {
  const legacy = drivingInputFrom(input.actions());
  const read = input.action;
  const probe = input.actionMapped;
  const semantic = (name: string): number => {
    if (typeof read !== "function") return 0;
    return semanticValue(read.call(input, name));
  };
  const mapped = (name: string): boolean => {
    if (typeof probe !== "function" || typeof read !== "function") return false;
    try {
      return probe.call(input, name) === true;
    } catch {
      return false;
    }
  };
  const throttle = semantic("throttle");
  const steer = semantic("steer");
  const throttleMapped = mapped("throttle");
  const steerMapped = mapped("steer");
  return {
    forward: throttle > 0 || (!throttleMapped && throttle === 0 && legacy.forward),
    backward: throttle < 0 || (!throttleMapped && throttle === 0 && legacy.backward),
    right: steer > 0 || (!steerMapped && steer === 0 && legacy.right),
    left: steer < 0 || (!steerMapped && steer === 0 && legacy.left),
  };
}

/**
 * The thruster input (D3-15 draft: Space belongs to the thruster).
 *
 * The host's default action table binds Space to `brake`, and these entries
 * do not use it: the kernel brakes by reverse input, and the only
 * gameplay-exclusive action the driving package has is the thruster. The
 * thruster therefore reads the raw Space key — the raw namespace stays
 * reachable on purpose (SPEC I3-10, §5.4).
 */
export function drivingThrusterFrom(actions: Readonly<Record<string, number | boolean>>): boolean {
  return down(actions, "Space");
}

/**
 * The car's entity rotation, in the host render port's Euler "XYZ" order.
 *
 * The port reads the model's local +X as the forward axis and recovers the
 * heading from the rotated forward vector, so the rotation must reproduce
 * the kernel's own frame: yaw about Y (negated — the kernel's heading 0
 * points +X while a positive Y rotation turns +X towards −Z), then pitch
 * about the lateral axis, then roll about the nose axis. Composed as a
 * matrix and decomposed back into the render port's order, exactly like the
 * Flight entry's attitude helper.
 */
export function drivingEntityRotation(state: Readonly<DrivingState>): readonly [number, number, number] {
  const yaw = -state.heading;
  const pitch = state.pitch;
  const roll = state.roll;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  // M = Ry(yaw) · Rz(pitch) · Rx(roll), row-major.
  const m00 = cy * cp, m01 = -cy * sp * cr + sy * sr, m02 = cy * sp * sr + sy * cr;
  const m10 = sp, m11 = cp * cr, m12 = -cp * sr;
  const m20 = sy * cp, m21 = -sy * sp * cr + cy * sr, m22 = sy * sp * sr + cy * cr;
  // Decompose into the render port's order: R = Rx(rx) · Ry(ry) · Rz(rz).
  const ry = Math.asin(Math.max(-1, Math.min(1, m02)));
  if (Math.abs(m02) < 0.9999999) {
    return [Math.atan2(-m12, m22), ry, Math.atan2(-m01, m00)];
  }
  return [Math.atan2(m21, m11), ry, 0];
}

/** One drivable road candidate, in layout units. */
export type DrivingRunCandidate = Readonly<{ x: number; z: number; heading: number }>;

/** The HUD payload shared by the formal entries and their tests. */
export type DrivingRunHud = Readonly<Record<string, unknown>>;

function runDriving(context: GameContextV2, vehicle: DrivingRunVehicle): void {
  const kernelSupport = context.kernelSupport;
  const kernelCollision = context.kernelCollision;
  const fail = (reason: string): void => {
    // finish() is only accepted once the host is running (the preview shell
    // sets the precedent): the fail-closed path therefore finishes in
    // onStart, never in setup.
    context.onStart(async () => {
      context.finish("failure", reason);
    });
  };
  if (!kernelSupport) {
    fail("driving-run:support-surface-unavailable");
    return;
  }
  if (!kernelCollision) {
    fail("driving-run:collision-surface-unavailable");
    return;
  }
  const regions = kernelSupport.regions();
  if (regions.status !== "ready") {
    fail("driving-run:support-surface-unresolved");
    return;
  }
  const index = kernelSupport.index();
  if (index.status !== "ready") {
    fail("driving-run:surface-index-unresolved");
    return;
  }

  // The frozen world identity: the region set's own revision for the
  // surface, the solid set's revision for the collision world. The kernel
  // refuses to run when they disagree with the world it was handed.
  const binding: ContinuousWorldBinding = {
    surfaceRevision: regions.revision,
    worldRevision: kernelCollision.revision,
    solidRevision: kernelCollision.revision,
    solids: kernelCollision.solids(),
    dimensions: GAMEPLAY_COLLIDER,
    centerHeight: COLLIDER_CENTER_HEIGHT,
    isCurrent: () => kernelSupport.isCurrent() && kernelCollision.isCurrent(),
  };
  const floorAt = (x: number, z: number): number => {
    // The thruster car's hover floor: the height of every surface kind
    // (sidewalks, islands and decor included) and the terrain height, both
    // in layout units.
    const query = index.query({ x, z, layerId: "ground", kinds: ALL_SURFACE_KINDS });
    const surfaceHeight = query.status === "hit"
      ? query.hit.point.y
      : query.status === "ambiguous"
        ? Math.max(...query.candidates.map((candidate) => candidate.point.y))
        : 0;
    let terrainHeight = 0;
    try {
      const sample = context.world.terrainSample(toMeters(x), toMeters(z));
      if (sample && Number.isFinite(sample.height)) terrainHeight = m(sample.height);
    } catch {
      terrainHeight = 0;
    }
    return Math.max(surfaceHeight, Number.isFinite(terrainHeight) ? terrainHeight : 0);
  };
  const environment = vehicle === "vtol"
    ? new VtolDrivingEnvironment(regions, binding, GAMEPLAY_DRIVING_FOOTPRINT, GAMEPLAY_FOOTPRINT_PARAMS, {},
        { boundarySlide: true, mountablePolicy: "gameplay" }, { floorAt })
    : new ContinuousDrivingEnvironment(regions, binding, GAMEPLAY_DRIVING_FOOTPRINT, GAMEPLAY_FOOTPRINT_PARAMS, {},
        { boundarySlide: true, mountablePolicy: "gameplay" });
  const stepFn: KernelStepFn | undefined = vehicle === "vtol"
    ? (previous, input, world) => stepVtolDriving(previous as VtolDrivingState, input as VtolInputState, world as unknown as VtolWorld)
    : undefined;
  const kernel = new DrivingKernel(environment, {
    baseSnapshotHash: binding.worldRevision,
    vehicleConfigHash: "miami-driving-gameplay-v1" + (vehicle === "vtol" ? "-vtol" : ""),
    kernelBuildId: "miami-driving-run-v1" + (vehicle === "vtol" ? `-vtol-v${VTOL_PHYSICS_VERSION}` : ""),
    physicsVersion: DRIVING_PHYSICS_VERSION,
    collisionVersion: DRIVING_COLLISION_VERSION,
    queryVersion: CONTINUOUS_DRIVING_QUERY_VERSION,
  }, stepFn);

  // Candidate road starts, in layout units. The public world face speaks
  // metres; the conversion happens once, here (SPEC C3-12).
  const candidates: DrivingRunCandidate[] = [];
  for (const road of context.world.roads({ limit: 64 }).items) {
    const line = road.centerline;
    if (line.length < 2) continue;
    const first = line[0];
    const second = line[1];
    const x = m(first[0]);
    const z = m(first[2]);
    const heading = Math.atan2(m(second[2]) - m(first[2]), m(second[0]) - m(first[0]));
    candidates.push({ x, z, heading });
    if (candidates.length >= MAX_SPAWN_CANDIDATES) break;
  }
  if (candidates.length === 0) {
    fail("driving-run:no-roads-in-world");
    return;
  }
  // The ground layer first: a road node under a bridge deck belongs to the
  // ground road, not to the deck above it.
  const layerIds = [...new Set(regions.regions.flatMap((region) => region.layerIds))];
  const orderedLayers = layerIds.includes("ground")
    ? ["ground", ...layerIds.filter((layerId) => layerId !== "ground")]
    : layerIds;
  let spawn: { state: DrivingState; regionId: string; index: number } | null = null;
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    for (const layerId of orderedLayers) {
      const point = regions.classify(candidate.x, candidate.z, layerId);
      if (point.status !== "drivable") continue;
      const placed = environment.place(candidate.x, candidate.z, candidate.heading, point.regionId);
      if (!placed) continue;
      const state = vehicle === "vtol"
        ? { ...initialVtolState(candidate.x, candidate.z, candidate.heading, point.regionId), ...placed }
        : { ...initialDrivingState(candidate.x, candidate.z, candidate.heading, point.regionId), ...placed };
      spawn = { state, regionId: point.regionId, index };
      break;
    }
    if (spawn) break;
  }
  if (!spawn) {
    fail("driving-run:no-drivable-spawn");
    return;
  }
  // The goal: the road start furthest from the spawn that is still within
  // reach. A run without a reachable goal cannot be won, so it fails closed
  // instead of driving forever.
  let goal: DrivingRunCandidate | null = null;
  let goalDistance = 0;
  for (let index = 0; index < candidates.length; index += 1) {
    if (index === spawn.index) continue;
    const candidate = candidates[index];
    const distance = toMeters(Math.hypot(candidate.x - spawn.state.x, candidate.z - spawn.state.z));
    if (distance < 40 || distance > 500) continue;
    if (!goal || distance > goalDistance) {
      goal = candidate;
      goalDistance = distance;
    }
  }
  if (!goal) {
    fail("driving-run:no-goal-in-reach");
    return;
  }
  const target = goal;

  let state: DrivingState = spawn.state;
  let finished = false;
  let blocked = false;
  let reason: string | null = null;
  const car = context.entities.spawn("car", {
    position: [state.x, state.y, state.z],
    rotation: drivingEntityRotation(state),
    scale: [1, 1, 1],
  });
  const hud = (): DrivingRunHud => {
    const altitude = vehicle === "vtol" ? toMeters(state.y) : null;
    return {
      game: "miami.driving",
      mode: vehicle === "vtol" ? "fly" : "drive",
      status: finished ? (reason === "driving-run:target-reached" ? "finished" : "failed") : "running",
      speedKmh: Math.round(toMeters(state.speed) * 3.6 * 10) / 10,
      distanceMeters: Math.round(toMeters(state.distance)),
      elapsedSeconds: Math.floor(context.clock.activeRunMs() / 1000),
      targetDistanceMeters: Math.round(toMeters(Math.hypot(state.x - target.x, state.z - target.z))),
      blocked,
      reason,
      altitudeMeters: altitude === null ? null : Math.round(altitude * 10) / 10,
      boost: vehicle === "vtol" ? Math.round((state as VtolDrivingState).boost * 100) / 100 : null,
      hint: vehicle === "vtol"
        ? "W/S throttle, A/D steer, Space thruster"
        : "W/S throttle, A/D steer",
    };
  };
  context.ui.setHud(hud());
  // The SDK camera owns the chase view (RUN-02 W-D): the game asks it to
  // follow the car by id instead of relying on "the first spawned entity
  // gets the camera". A host without a camera port leaves the face absent
  // — the game feature-detects it and never assumes it is missing.
  context.camera?.follow(car, { mode: "chase" });
  context.onFixedUpdate(() => {
    if (finished) return;
    if (!kernelSupport.isCurrent() || !kernelCollision.isCurrent()) {
      finished = true;
      reason = "driving-run:world-revoked";
      context.ui.setHud(hud());
      context.finish("failure", reason);
      return;
    }
    const actions = context.input.actions();
    const input = drivingInputFromActions(context.input);
    const thruster = vehicle === "vtol" ? drivingThrusterFrom(actions) : false;
    try {
      const step = kernel.step(state, vehicle === "vtol" ? ({ ...input, thruster } as DrivingInputState) : input);
      state = step.state;
      blocked = step.motion.blocked;
      reason = step.motion.reason ?? null;
    } catch {
      finished = true;
      reason = "driving-run:kernel-error";
      context.ui.setHud(hud());
      context.finish("failure", reason);
      return;
    }
    context.entities.update(car, {
      position: [state.x, state.y, state.z],
      rotation: drivingEntityRotation(state),
    });
    const remaining = toMeters(Math.hypot(state.x - target.x, state.z - target.z));
    if (remaining <= GOAL_RADIUS_METERS) {
      finished = true;
      reason = "driving-run:target-reached";
      context.ui.setHud(hud());
      context.finish("success", reason);
      return;
    }
    if (context.clock.activeRunMs() >= RUN_TIMEOUT_MS) {
      finished = true;
      reason = "driving-run:timeout";
      context.ui.setHud(hud());
      context.finish("failure", reason);
      return;
    }
    context.ui.setHud(hud());
  });
  context.onDispose(() => {
    // Give the camera back before the entity it may follow is destroyed.
    context.camera?.release();
    context.entities.destroy(car);
  });
}

/** The ground car (SPEC W3-G acceptance path). */
export const drivingRun = defineGameV2({
  id: "miami.driving",
  setup: (context) => runDriving(context, "car"),
});

/** The thruster car (D3-16: the flying car joins this round). */
export const drivingVtolRun = defineGameV2({
  id: "miami.driving",
  setup: (context) => runDriving(context, "vtol"),
});
