/**
 * The unit boundary between the public SDK faces and the driving kernel.
 *
 * The public world / support / physics faces speak metres (RUN-02 D-13);
 * the driving kernel, its footprint judgment and the VtolDrivingEnvironment
 * speak City layout units (1 unit = 2 m, GR-04 baseline pinned). The
 * conversion lives here, once, through the scale single source
 * (`@oh-agent/city-sdk/scale`) — never as a hardcoded 2. RUN-03 W3-E (C3-12):
 * this file is the ONLY place in the package that may know the ratio.
 */
import { METERS_PER_UNIT, m, toMeters } from "@oh-agent/city-sdk/scale";

export { METERS_PER_UNIT, m, toMeters };

/** Metre vector → layout-unit vector (public face → kernel space). */
export function vec3InKernelUnits(v: Readonly<{ x: number; y: number; z: number }>): { x: number; y: number; z: number } {
  return { x: m(v.x), y: m(v.y), z: m(v.z) };
}

/** Layout-unit vector → metre vector (kernel space → public face). */
export function vec3InMeters(v: Readonly<{ x: number; y: number; z: number }>): { x: number; y: number; z: number } {
  return { x: toMeters(v.x), y: toMeters(v.y), z: toMeters(v.z) };
}
