/** GR-04 equivalence harness for the miami-driving kernel (SPEC §11).
 * Module-neutral: every kernel module is injected, so the byte-identical
 * harness drives both the pre-migration engine implementation (baseline
 * runner) and the package implementation (package test). A digest mismatch
 * between the two runners is the migration regression signal. */
import { createHash } from "node:crypto";

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  if (typeof value === "number") return Number(value.toPrecision(12)).toString();
  return JSON.stringify(value);
}

export type LoadedModules = Record<string, any>;

const DT = 1 / 60;
const PHYSICS_STEPS = 900;
const CONTINUOUS_STEPS = 600;
const CAMERA_FRAMES = 600;

/** 输入脚本：6 种操纵状态循环，覆盖 forward/backward/left/right 全通道与刹车、怠速。 */
export function scriptedInput(step: number): { forward: boolean; backward: boolean; left: boolean; right: boolean } {
  const phase = Math.floor(step / 90) % 6;
  if (phase === 0) return { forward: true, backward: false, left: false, right: false };
  if (phase === 1) return { forward: true, backward: false, left: false, right: true };
  if (phase === 2) return { forward: true, backward: false, left: true, right: false };
  if (phase === 3) return { forward: false, backward: true, left: false, right: false };
  if (phase === 4) return { forward: false, backward: false, left: false, right: false };
  return { forward: false, backward: true, left: true, right: false };
}

function digestLines(lines: string[]): string {
  const hasher = createHash("sha256");
  for (const line of lines) hasher.update(line);
  return hasher.digest("hex");
}

/** 1) 固定步街机物理：DrivingWorld 合成环境（坡道 + 障碍墙）+ stepDriving。 */
export function runPhysics(m: LoadedModules): { digest: string; samples: number; ticks: number } {
  const world = new m.DrivingWorld([
    { id: "pad", layer: "ground", minX: -80, maxX: 18, minZ: -12, maxZ: 12, base: 0, slopeX: 0, slopeZ: 0, connections: ["ramp"] },
    { id: "ramp", layer: "ground", minX: 18, maxX: 120, minZ: -12, maxZ: 12, base: 0, slopeX: 0.06, slopeZ: 0, connections: ["pad"] },
  ], [
    { id: "wall", minX: 6, maxX: 7, minZ: -1.5, maxZ: 6, layer: "ground" },
    { id: "block", minX: -30, maxX: -28.5, minZ: -2, maxZ: 2, layer: "ground" },
  ]);
  let state = m.initialDrivingState(0, 0, 0, "pad");
  const lines: string[] = [];
  for (let step = 0; step < PHYSICS_STEPS; step++) {
    state = m.stepDriving(state, scriptedInput(step), world);
    if (step % 30 === 0) {
      lines.push(canonicalJson([state.x, state.y, state.z, state.heading, state.speed, state.steering, state.distance, state.braking, state.reversing, state.pitch, state.roll, state.surfaceId]));
    }
  }
  return { digest: digestLines(lines), samples: lines.length, ticks: PHYSICS_STEPS };
}

/** 2) 连续 C 内核：合成路面 + 冻结固体 + ContinuousDrivingEnvironment + DrivingKernel。 */
export function runContinuous(m: LoadedModules): { digest: string; samples: number; ticks: number } {
  const slope = 0.05;
  const vertices = new Float32Array([-40, -40 * slope, -40, 120, 120 * slope, -40, 120, 120 * slope, 40, -40, -40 * slope, 40]);
  const ring = [{ x: -40, z: -40 }, { x: 120, z: -40 }, { x: 120, z: 40 }, { x: -40, z: 40 }];
  const snapshot = {
    revision: "gr04-continuous-road", geometryVersion: 5,
    patches: [{ id: "road", kind: "carriageway", layerId: "ground", source: { kind: "road-edge", id: "road" }, vertices, indices: new Uint32Array([0, 2, 1, 0, 3, 2]), boundaryLoops: [{ hole: false, vertices: ring, segments: ring.map(() => "closed") }] }],
    portals: [], renderBatches: [], report: { candidateLength: 200, geometricallyEligibleLength: 0, issues: [] },
  };
  const regions = m.buildSurfaceRegions(snapshot, m.buildSurfaceIndex(snapshot));
  if (regions.status !== "ready") throw new Error(`fixture regions not ready: ${JSON.stringify(regions)}`);
  const regionId = regions.regions[0].id;
  const collision = m.buildCollisionIndex([
    m.boxSolidFromCorners("parked-box", "structure", [
      { x: 24, y: 0, z: -3 }, { x: 24, y: 0, z: 1 }, { x: 24, y: 2, z: -3 }, { x: 24, y: 2, z: 1 }, { x: 26, y: 0, z: -3 }, { x: 26, y: 0, z: 1 }, { x: 26, y: 2, z: -3 }, { x: 26, y: 2, z: 1 }
    ]),
  ]);
  const environment = new m.ContinuousDrivingEnvironment(regions, {
    surfaceRevision: regions.revision, worldRevision: "gr04-continuous", solidRevision: "gr04-continuous",
    solids: collision.solids(), dimensions: { halfLength: m.DRIVING_FOOTPRINT.halfLength, halfWidth: m.DRIVING_FOOTPRINT.halfWidth, halfHeight: m.CAR_DIMENSIONS.height / 2 },
    centerHeight: m.CAR_DIMENSIONS.height / 2, isCurrent: () => true,
  });
  const support = m.footprintSupport(regions, { x: 0, z: 0, heading: 0 }, regionId);
  if (!support.ok) throw new Error("fixture spawn unsupported");
  const kernel = m.createContinuousDrivingKernel(environment, {
    worldRevision: "gr04-continuous", vehicleConfigHash: "gr04-car", kernelBuildId: "gr04-continuous-v1",
  });
  let state = { ...m.initialDrivingState(0, 0, 0, regionId), y: support.y, pitch: support.pitch, roll: support.roll };
  const lines: string[] = [];
  for (let step = 0; step < CONTINUOUS_STEPS; step++) {
    const stepResult = kernel.step(state, scriptedInput(step));
    state = stepResult.state;
    if (step % 20 === 0) {
      const pose = stepResult.motion.trajectory && stepResult.motion.trajectory.length > 0
        ? stepResult.motion.trajectory[stepResult.motion.trajectory.length - 1]
        : state;
      lines.push(canonicalJson([
        state.x, state.y, state.z, state.heading, state.speed, state.steering, state.distance,
        state.braking, state.reversing, state.pitch, state.roll, state.surfaceId,
        stepResult.motion.blocked, stepResult.motion.reason ?? null, stepResult.motion.contact ?? false,
        stepResult.motion.queryStatus ?? "resolved",
        stepResult.motion.contacts ? stepResult.motion.contacts.length : 0,
        pose.x, pose.y, pose.z,
      ]));
    }
  }
  return { digest: digestLines(lines), samples: lines.length, ticks: CONTINUOUS_STEPS };
}

/** 3) 追逐相机安全：冻结固体净空查询 + CarCamera/VehicleChaseCamera 阻尼与收缩判定。 */
export function runCamera(m: LoadedModules, THREE: any): { digest: string; samples: number; frames: number } {
  const collision = m.buildCollisionIndex([
    m.boxSolidFromCorners("cam-wall", "structure", [
      { x: 8, y: 0, z: -6 }, { x: 8, y: 0, z: 6 }, { x: 8, y: 3, z: -6 }, { x: 8, y: 3, z: 6 }, { x: 9, y: 0, z: -6 }, { x: 9, y: 0, z: 6 }, { x: 9, y: 3, z: -6 }, { x: 9, y: 3, z: 6 }
    ]),
    m.boxSolidFromCorners("cam-pillar", "structure", [
      { x: -2, y: 0, z: 5 }, { x: -2, y: 0, z: 6 }, { x: -2, y: 2.5, z: 5 }, { x: -2, y: 2.5, z: 6 }, { x: -1, y: 0, z: 5 }, { x: -1, y: 0, z: 6 }, { x: -1, y: 2.5, z: 5 }, { x: -1, y: 2.5, z: 6 }
    ]),
  ]);
  const sweep = m.createCameraCollisionQuery(collision, "disabled");
  const terrain = (x: number, z: number) => 0.2 * Math.sin(x / 9) + 0.1 * Math.cos(z / 7);
  const camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.3, 400);
  const car = new m.CarCamera(camera, false);
  const lines: string[] = [];
  let framed = 0;
  for (let frame = 0; frame < CAMERA_FRAMES; frame++) {
    const phase = Math.floor(frame / 90) % 6;
    const target = {
      x: 2 + 0.11 * frame * (phase === 3 ? -0.4 : 1),
      y: 0.4,
      z: phase === 1 ? 1.5 : phase === 2 ? -1.5 : 0,
      heading: 0.05 * Math.sin(frame / 40) + (phase === 1 ? 0.3 : phase === 2 ? -0.3 : 0),
      speed: phase === 4 ? 0 : 6 + 4 * Math.sin(frame / 50),
      maxSpeed: m.DRIVING_PARAMS.maxForward,
      sweepLift: m.CAR_DIMENSIONS.height / 2,
    };
    if (frame === 120 && phase === 1) car.orbitBy(0.4, 0.1);
    if (frame === 240) car.zoomBy(1.35);
    if (frame === 300) car.zoomBy(0.5);
    const safety = car.update(DT, target, { cameraSweep: sweep, terrain });
    if (frame % 10 === 0) {
      lines.push(canonicalJson([camera.position.x, camera.position.y, camera.position.z, camera.fov, safety]));
    }
    framed++;
  }
  return { digest: digestLines(lines), samples: lines.length, frames: framed };
}

export function runAll(m: LoadedModules, THREE: any): Record<string, string> {
  const physics = runPhysics(m);
  const continuous = runContinuous(m);
  const camera = runCamera(m, THREE);
  if (physics.samples !== 30 || physics.ticks !== 900) throw new Error("physics harness shape drifted");
  if (continuous.samples !== 30 || continuous.ticks !== 600) throw new Error("continuous harness shape drifted");
  if (camera.samples !== 60 || camera.frames !== 600) throw new Error("camera harness shape drifted");
  return { physics: physics.digest, continuous: continuous.digest, camera: camera.digest };
}
