/** Deterministic surface + static-solid pure library (SPEC §6.2 first slice).
 * One runtime source for the engine's surface compilation and the driving game
 * package: same bytes on both sides, version-pinned by the module constants.
 * CPU-only: no THREE, DOM, host services or wall clock. The remaining §6.2
 * modules (compileSurface, groundRoadCompiler, terrain*, digest, capture ports)
 * stay engine-side until their layout dependencies are lifted (registered as
 * remaining wiring in the driving game package's README). */
export * from "./cameraClearance";
export * from "./collisionIndex";
export * from "./DrivingCollision";
export * from "./DrivingCollisionSolver";
export * from "./metersAdapter";
export * from "./staticSolidContracts";
export * from "./supportSurface";
export * from "./SurfaceIndex";
export * from "./surfaceRegions";
export * from "./surfaceTypes";
