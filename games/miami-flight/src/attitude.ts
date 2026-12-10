/**
 * Flight attitude for the formal entry's entity rotation.
 *
 * The kernel produces a heading, a visual bank angle and a vertical speed —
 * no explicit pitch angle. The entity rotation is a three-number Euler triple
 * whose order belongs to the host render port (three.js Euler "XYZ", i.e. the
 * matrix Rx·Ry·Rz), so the attitude is composed as a matrix and decomposed
 * back into that order. The composition order is the app-side legacy flight
 * visual's (`apps/agent-city/ui/src/game/FlightVisuals.ts`): yaw first, then
 * pitch about the lateral axis, then roll about the nose axis.
 *
 * Pitch is the flight-path angle of the kernel's own velocity
 * (atan2(verticalSpeed, airspeed)) — derived from the kernel, never invented.
 */
import type { FlightSimState } from "./FlightSimulation";

/** Row-major 3×3 rotation matrix. */
export type FlightMat3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

export type FlightAttitude = Readonly<{ pitch: number; yaw: number; roll: number }>;

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

const rotX = (angle: number): FlightMat3 => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [1, 0, 0, 0, c, -s, 0, s, c];
};

const rotY = (angle: number): FlightMat3 => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
};

const rotZ = (angle: number): FlightMat3 => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};

/** Row-major product `a · b`. */
const multiply = (a: FlightMat3, b: FlightMat3): FlightMat3 => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
  a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
  a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
  a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
  a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
  a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
  a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
];

/**
 * The aircraft attitude as a rotation matrix.
 *
 * The rotations are intrinsic (each about the aircraft's own axis at the
 * time), exactly like the legacy visual's `rotateY → rotateZ → rotateX`
 * sequence: the matrix is Ry·Rz·Rx, so the nose is raised about the lateral
 * axis and the roll happens about the already-pitched nose axis.
 */
export function flightAttitudeMatrix(attitude: FlightAttitude): FlightMat3 {
  return multiply(multiply(rotY(attitude.yaw), rotZ(attitude.pitch)), rotX(attitude.roll));
}

/**
 * Decomposes a rotation matrix back into the host's Euler "XYZ" order, the
 * inverse of `flightAttitudeMatrix`. The singular case (looking straight up
 * or down) keeps the yaw and folds the rest into x, like three.js does.
 */
export function decomposeEulerXyz(matrix: FlightMat3): readonly [number, number, number] {
  const m11 = matrix[0];
  const m12 = matrix[1];
  const m13 = matrix[2];
  const m22 = matrix[4];
  const m23 = matrix[5];
  const m32 = matrix[7];
  const m33 = matrix[8];
  const yaw = Math.asin(clamp(m13, -1, 1));
  if (Math.abs(m13) < 0.9999999) {
    return [Math.atan2(-m23, m33), yaw, Math.atan2(-m12, m11)];
  }
  return [Math.atan2(m32, m22), yaw, 0];
}

/** Flight-path angle (rad) of the kernel's velocity vector. */
export function flightPitchAngle(state: FlightSimState): number {
  return Math.atan2(state.verticalSpeed, Math.max(1e-3, state.speed));
}

/**
 * The aircraft's attitude: yaw from the heading, roll from the kernel's bank
 * angle, pitch from the flight-path angle.
 */
export function flightAttitude(state: FlightSimState): FlightAttitude {
  return { pitch: flightPitchAngle(state), yaw: -state.heading, roll: state.bank };
}

/** Entity rotation for the formal entry, in the host render port's order. */
export function flightEntityRotation(state: FlightSimState): readonly [number, number, number] {
  return decomposeEulerXyz(flightAttitudeMatrix(flightAttitude(state)));
}
