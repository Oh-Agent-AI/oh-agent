import { CatmullRomCurve3, Vector3 } from "three";
import type { SceneMotionV1, ScenePathV1 } from "@oh-agent/city-sdk";

type Point = Readonly<{ x: number; y: number; z: number }>;

export interface MotionSample {
  readonly positionMeters: Point;
  /** Unit tangent, in City coordinates. The caller applies the asset's forward axis. */
  readonly tangent: Point;
}

export interface PreparedPath {
  readonly id: string;
  readonly closed: boolean;
  readonly points: readonly Point[];
  readonly cumulativeMeters: readonly number[];
  readonly lengthMeters: number;
}

const point = (value: Vector3): Point => ({ x: value.x, y: value.y, z: value.z });

/** Compile a validated path once. Spline distances use a fixed subdivision table. */
export function prepareMotionPath(path: ScenePathV1): PreparedPath {
  const source = path.pointsMeters.map(item => new Vector3(item.x, item.y, item.z));
  const points = path.interpolation === "spline"
    ? new CatmullRomCurve3(source, path.closed, "centripetal").getPoints(source.length * 32)
    : [...source, ...(path.closed ? [source[0]!.clone()] : [])];
  const distinct = [points[0]!];
  const cumulative = [0];
  for (let index = 1; index < points.length; index++) {
    const next = points[index]!;
    const length = next.distanceTo(distinct[distinct.length - 1]!);
    if (!Number.isFinite(length)) throw new Error("motion_path_invalid");
    if (length === 0) continue;
    distinct.push(next);
    cumulative.push(cumulative[cumulative.length - 1]! + length);
  }
  const lengthMeters = cumulative[cumulative.length - 1]!;
  if (!Number.isFinite(lengthMeters) || lengthMeters <= 0) throw new Error("motion_path_invalid");
  return Object.freeze({
    id: path.id, closed: path.closed,
    points: Object.freeze(distinct.map(value => Object.freeze(point(value)))),
    cumulativeMeters: Object.freeze(cumulative), lengthMeters,
  });
}

function modulo(value: number, period: number): number {
  const remainder = value % period;
  return remainder < 0 ? remainder + period : remainder;
}

/** Travel is measured in metres since the persisted phase; paused clocks leave it unchanged. */
export function sampleMotion(motion: SceneMotionV1, travelMeters: number, path?: PreparedPath): MotionSample {
  if (!Number.isFinite(travelMeters)) throw new Error("motion_travel_invalid");
  if (motion.kind === "orbit") {
    const angle = motion.phaseRadians + modulo(travelMeters, 2 * Math.PI * motion.radiusMeters) / motion.radiusMeters;
    return {
      positionMeters: { x: motion.centerMeters.x + motion.radiusMeters * Math.cos(angle), y: motion.centerMeters.y,
        z: motion.centerMeters.z + motion.radiusMeters * Math.sin(angle) },
      tangent: { x: -Math.sin(angle), y: 0, z: Math.cos(angle) },
    };
  }
  if (!path || path.id !== motion.pathId || (motion.loop && !path.closed)) throw new Error("motion_path_unavailable");
  const phaseDistance = motion.phase01 * path.lengthMeters;
  const distance = motion.loop
    ? modulo(phaseDistance + modulo(travelMeters, path.lengthMeters), path.lengthMeters)
    : Math.max(0, Math.min(phaseDistance + travelMeters, path.lengthMeters));
  let low = 1;
  let high = path.cumulativeMeters.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (path.cumulativeMeters[middle]! < distance) low = middle + 1;
    else high = middle;
  }
  const start = path.points[low - 1]!;
  const end = path.points[low]!;
  const length = path.cumulativeMeters[low]! - path.cumulativeMeters[low - 1]!;
  if (length <= 0) throw new Error("motion_path_degenerate");
  const ratio = (distance - path.cumulativeMeters[low - 1]!) / length;
  return {
    positionMeters: { x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio,
      z: start.z + (end.z - start.z) * ratio },
    tangent: { x: (end.x - start.x) / length, y: (end.y - start.y) / length, z: (end.z - start.z) / length },
  };
}

/** Runtime-owned distance keeps position continuous when speed changes. */
export class MotionClock {
  private distance = 0;
  advance(deltaSeconds: number, speedMetersPerSecond: number, paused: boolean): number {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0 || !Number.isFinite(speedMetersPerSecond) || speedMetersPerSecond < 0) {
      throw new Error("motion_clock_invalid");
    }
    const next = this.distance + (paused ? 0 : deltaSeconds * speedMetersPerSecond);
    if (!Number.isFinite(next)) throw new Error("motion_clock_invalid");
    this.distance = next;
    return this.distance;
  }
  get travelMeters(): number { return this.distance; }
}
