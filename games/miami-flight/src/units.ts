/**
 * The unit boundary between the SDK's world API and the flight kernel.
 *
 * The public world face is metres (RUN-02 SPEC D-13): anchors, objects and
 * terrain samples all come back in metres. The flight kernel, its course
 * generator and the entity transforms are City layout units (1 unit = 2 m).
 * The conversion lives here, once, through the scale single source
 * (`@oh-agent/city-sdk/scale`) — never as a hardcoded 2.
 */
import { m, toMeters } from "@oh-agent/city-sdk/scale";

export type FlightWorldPoint = readonly [number, number, number];

/** World anchors (metres) → kernel anchors (layout units). */
export function flightAnchorsInKernelUnits(
  anchors: readonly { readonly position: FlightWorldPoint }[],
): readonly { readonly position: FlightWorldPoint }[] {
  return anchors.map(anchor => ({
    position: [m(anchor.position[0]), m(anchor.position[1]), m(anchor.position[2])] as const,
  }));
}

/**
 * Terrain probe: kernel (x, z) → terrain height in kernel units.
 *
 * Returns null when the host cannot sample the terrain (no `terrain.sample`
 * capability, or a non-finite sample): the caller then falls back to the
 * trial's flat ground floor instead of inventing a height.
 */
export function createTerrainProbe(
  world: { terrainSample(x: number, z: number): { readonly height: number } },
): (x: number, z: number) => number | null {
  return (x, z) => {
    try {
      const sample = world.terrainSample(toMeters(x), toMeters(z));
      const height = sample?.height;
      if (typeof height !== "number" || !Number.isFinite(height)) return null;
      return m(height);
    } catch {
      return null;
    }
  };
}
