import { Quaternion, Vector3, type Object3D } from "three";
import { m } from "../worldScale";
import type { MotionSample } from "./motion";

/** Apply a sampled City-space pose to a runtime-owned instance. */
export function applyMotionSample(
  target: Object3D, sample: MotionSample, orientToPath: boolean, forwardAxis: "+X" | "-Z",
): void {
  const { positionMeters, tangent } = sample;
  let rotation: Quaternion | undefined;
  if (orientToPath) {
    const direction = new Vector3(tangent.x, tangent.y, tangent.z);
    if (!Number.isFinite(direction.lengthSq()) || direction.lengthSq() === 0) throw new Error("motion_tangent_invalid");
    const forward = forwardAxis === "+X" ? new Vector3(1, 0, 0) : new Vector3(0, 0, -1);
    rotation = new Quaternion().setFromUnitVectors(forward, direction.normalize());
  }
  target.position.set(m(positionMeters.x), m(positionMeters.y), m(positionMeters.z));
  if (rotation) target.quaternion.copy(rotation);
}
