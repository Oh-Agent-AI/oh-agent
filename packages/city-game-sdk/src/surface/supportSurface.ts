/** Metre-space support surface over the frozen region set (RUN-03 W3-B, SPEC §5.1).
 *
 * The support surface is not a second geometry system: it is a THIN metre
 * adapter over the SDK's own region compiler (SPEC §5.1 rule 1 / C3-03).
 * `compileSupportSurface()` runs the existing `buildSurfaceIndex` +
 * `buildSurfaceRegions` pair over the engine's frozen snapshot and hands the
 * result to `createSupportSurfaceApi()`, which converts layout units to
 * metres at the public boundary and answers bounded queries.
 *
 * Two spaces, one boundary (SPEC §5.5, C3-01):
 *
 *   converted: x, z, heights, segment endpoints  (layout units -> metres)
 *   untouched: normals (dimensionless), layer ids, region ids, labels,
 *              reasons, and the index's own budgets
 *
 * The scale comes from `@oh-agent/city-sdk/scale` only (1 unit = 2 m), so
 * the SDK, the City host and the game packages cannot drift apart. Nothing
 * here hardcodes the ratio.
 *
 * Failure discipline (SPEC §5.1 rule 6, I3-05 / I3-06):
 *   - an uncompiled surface answers `unresolved` on every query;
 *   - a point with no traversable surface answers `unsupported` with a
 *     stable reason code;
 *   - a point that cannot be decided answers `unresolved` — never
 *     `supported`, and never "the nearest layer" (SPEC §5.1 rule 3 /
 *     C3-05, no silent snapping).
 */
import { m, toMeters } from "@oh-agent/city-sdk/scale";
import {
  DEFAULT_SURFACE_INDEX_BUDGET,
  buildSurfaceIndex,
  type SurfaceIndexBudget,
  type SurfaceIndexBuild,
} from "./SurfaceIndex";
import {
  DEFAULT_SURFACE_REGION_PARAMS,
  buildSurfaceRegions,
  type PointBlockCause,
  type SurfacePointState,
  type SurfaceRegionParams,
  type SurfaceRegionsBuild,
} from "./surfaceRegions";
import type { CompiledCitySurface } from "./surfaceTypes";
import type { Vec3V1 } from "../api/types";
import type {
  FootprintQueryV1,
  SupportBoundaryLabelV1,
  SupportListResultV1,
  SupportReasonV1,
  SupportRegionQueryV1,
  SupportRegionV1,
  SupportSampleV1,
  SupportSegmentV1,
  SupportSurfaceV1,
  SurfaceBandQueryV1,
  SurfaceQueryV1,
} from "../api/support";

type ReadyRegions = Extract<SurfaceRegionsBuild, { status: "ready" }>;
type DrivableState = Extract<SurfacePointState, { status: "drivable" }>;

/** Why the frozen surface could not be compiled. Stable codes, not prose. */
export type SupportCompileReasonV1 = "invalid-input" | "budget" | "revision-mismatch";

/** The compiled support surface: the region set plus the layers it spans. */
export type SupportSurfaceCompileV1 =
  | Readonly<{
      readonly status: "ready";
      readonly revision: string;
      readonly regions: ReadyRegions;
      readonly layerIds: readonly string[];
      /**
       * The surface index the region set was built from — every surface
       * kind, not only the drivable ones. The trusted kernel face needs it
       * for landing / hover searches over surfaces the drivable region set
       * excludes (RUN-03 W3-G); the public metre face never exposes it.
       */
      readonly index: SurfaceIndexBuild;
    }>
  | Readonly<{
      readonly status: "unresolved";
      readonly revision: string;
      readonly reason: SupportCompileReasonV1;
    }>;

/** Options of the compile step. Both defaults are the SDK's own locked ones. */
export type SupportCompileOptionsV1 = Readonly<{
  indexBudget?: SurfaceIndexBudget;
  regionParams?: SurfaceRegionParams;
}>;

/** Separator between the region id and the layer id inside a support id. */
const SUPPORT_ID_SEPARATOR = "#";

/** Default disc radius of the region query, in metres. */
export const DEFAULT_SUPPORT_REGION_RADIUS_METERS = 20;
/** Default number of regions the region query returns. */
export const DEFAULT_SUPPORT_REGION_LIMIT = 32;
/** Hard cap of the region query result. */
export const MAX_SUPPORT_REGION_LIMIT = 128;
/**
 * Largest disc radius the region query even attempts, in metres.
 *
 * The region's boundary grid is addressed in cells of `segmentCellSize`
 * (8 layout units), and the compiler refuses a box that spans more cells
 * than `maxSegmentCellsPerSegment` — every region then answers "budget",
 * which the adapter cannot read as "this region touches the disc". A radius
 * beyond this is therefore refused **explicitly** (unresolved/budget), never
 * silently clamped: a clamped radius would answer a different question than
 * the one that was asked.
 */
export const MAX_SUPPORT_REGION_RADIUS_METERS = 512;
/**
 * Work budget of the region query, in grid cells.
 *
 * The scan is O(regions x box cells); the result alone is not a bound. A
 * surface whose region set times the box would exceed this cannot answer
 * the query and says so (unresolved/budget).
 */
export const MAX_SUPPORT_REGION_SCAN_CELLS = 262_144;
/** Boundary segments a single footprint query may return. */
export const MAX_SUPPORT_FOOTPRINT_SEGMENTS = 4_096;

/** Stable support identity: `<regionId>#<layerId>`. */
export function supportIdOf(regionId: string, layerId: string): string {
  return `${regionId}${SUPPORT_ID_SEPARATOR}${layerId}`;
}

/** Splits a support id back into its region and layer, or null. */
export function parseSupportId(
  supportId: string,
): Readonly<{ regionId: string; layerId: string }> | null {
  if (typeof supportId !== "string") return null;
  const at = supportId.lastIndexOf(SUPPORT_ID_SEPARATOR);
  if (at <= 0 || at === supportId.length - 1) return null;
  return Object.freeze({ regionId: supportId.slice(0, at), layerId: supportId.slice(at + 1) });
}

/** How a blocked point classification reads in the public contract. */
const BLOCKED: Readonly<
  Record<PointBlockCause, Readonly<{ status: "unsupported" | "unresolved"; reason: SupportReasonV1 }>>
> = Object.freeze({
  "no-surface": Object.freeze({ status: "unsupported", reason: "no-surface" }),
  sidewalk: Object.freeze({ status: "unsupported", reason: "not-drivable" }),
  island: Object.freeze({ status: "unsupported", reason: "not-drivable" }),
  "unresolved-patch": Object.freeze({ status: "unresolved", reason: "unresolved-patch" }),
  "ambiguous-region": Object.freeze({ status: "unresolved", reason: "ambiguous-region" }),
  "height-conflict": Object.freeze({ status: "unresolved", reason: "height-conflict" }),
  "ambiguous-layer": Object.freeze({ status: "unresolved", reason: "ambiguous-layer" }),
  budget: Object.freeze({ status: "unresolved", reason: "budget" }),
  "invalid-input": Object.freeze({ status: "unresolved", reason: "invalid-input" }),
});

/** The cause of a boundary segment in the public contract. */
const SEGMENT_CAUSE: Readonly<Record<PointBlockCause, SupportReasonV1>> = Object.freeze({
  "no-surface": "no-surface",
  sidewalk: "not-drivable",
  island: "not-drivable",
  "unresolved-patch": "unresolved-patch",
  "ambiguous-region": "ambiguous-region",
  "height-conflict": "height-conflict",
  "ambiguous-layer": "ambiguous-layer",
  budget: "budget",
  "invalid-input": "invalid-input",
});

/** Which blocked cause is worth reporting when several layers disagree. */
const CAUSE_PRIORITY: readonly PointBlockCause[] = Object.freeze([
  "invalid-input",
  "budget",
  "height-conflict",
  "ambiguous-region",
  "ambiguous-layer",
  "unresolved-patch",
  "island",
  "sidewalk",
  "no-surface",
]);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const clampUnit = (value: number): number => Math.min(1, Math.max(-1, value));

/**
 * Compiles the frozen engine snapshot into the support region set.
 *
 * This is the only place the support surface touches geometry, and it uses
 * the SDK's own region compiler — the same rules the City host and the
 * driving package already share (SPEC §5.1 rule 1 / C3-03). A snapshot that
 * does not compile yields an explicit `unresolved` result; it never yields
 * an empty region set.
 */
export function compileSupportSurface(
  snapshot: CompiledCitySurface,
  options: SupportCompileOptionsV1 = {},
): SupportSurfaceCompileV1 {
  const revision = typeof snapshot?.revision === "string" ? snapshot.revision : "";
  const index = buildSurfaceIndex(snapshot, options.indexBudget ?? DEFAULT_SURFACE_INDEX_BUDGET);
  if (index.status !== "ready") {
    return Object.freeze({
      status: "unresolved",
      revision,
      reason: index.reason === "invalid-input" ? "invalid-input" : "budget",
    });
  }
  const regions = buildSurfaceRegions(
    snapshot,
    index,
    options.regionParams ?? DEFAULT_SURFACE_REGION_PARAMS,
  );
  if (regions.status !== "ready") {
    const reason: SupportCompileReasonV1 =
      regions.reason === "invalid-input"
        ? "invalid-input"
        : regions.reason === "revision-mismatch"
          ? "revision-mismatch"
          : "budget";
    return Object.freeze({ status: "unresolved", revision, reason });
  }
  const layerIds = [...new Set(regions.regions.flatMap((region) => region.layerIds))].sort();
  return Object.freeze({ status: "ready", revision: regions.revision, regions, layerIds, index });
}

/**
 * The public metre-space support surface over one compiled region set.
 *
 * The adapter owns no geometry: every answer comes from the region
 * compiler's classifier and boundary segments. It only converts units and
 * reports what it could not decide.
 */
export function createSupportSurfaceApi(compiled: SupportSurfaceCompileV1): SupportSurfaceV1 {
  if (compiled.status !== "ready") {
    return createUnavailableSupportSurfaceApi(compiled.revision, compiled.reason);
  }
  const regions = compiled.regions;
  const revision = compiled.revision;
  /** Seam tolerance in metres: the region's own alias tolerance, converted
   * once through the single scale source. */
  const toleranceMeters = toMeters(regions.params.aliasTolerance);
  /** Height last reported for a support id. It is the default reference
   * height of the next query that names that support as the previous one. */
  const reportedHeights = new Map<string, number>();

  const blockedResult = (
    state: Extract<SurfacePointState, { status: "blocked" }>,
  ): SupportSampleV1 => Object.freeze({ ...BLOCKED[state.cause] });

  const pickBlocked = (
    states: readonly Readonly<{ state: SurfacePointState }>[],
  ): SupportSampleV1 => {
    let best: Extract<SurfacePointState, { status: "blocked" }> | null = null;
    let bestRank = Number.POSITIVE_INFINITY;
    for (const entry of states) {
      if (entry.state.status !== "blocked") continue;
      const rank = CAUSE_PRIORITY.indexOf(entry.state.cause);
      if (rank < bestRank) {
        bestRank = rank;
        best = entry.state;
      }
    }
    return best === null
      ? Object.freeze({ status: "unresolved", reason: "no-surface" })
      : blockedResult(best);
  };

  const supportedSample = (
    state: DrivableState,
    layerId: string,
    referenceMeters: number | undefined,
    continuity: Readonly<{ layerId: string; known: boolean }> | undefined,
    remember: boolean,
  ): SupportSampleV1 => {
    const heightMeters = toMeters(state.y);
    const normal = state.normal;
    const supportId = supportIdOf(state.regionId, layerId);
    // No reference height means "unknown", not "no change" (SPEC §5.1: a
    // missing column is more useful than a fabricated one).
    const heightDeltaMeters = referenceMeters === undefined ? null : heightMeters - referenceMeters;
    // Continuity is asserted only against a support THIS surface reported,
    // on the same layer, within the seam tolerance.
    const continuous =
      continuity !== undefined &&
      continuity.known &&
      continuity.layerId === layerId &&
      heightDeltaMeters !== null &&
      Math.abs(heightDeltaMeters) <= toleranceMeters;
    if (remember) reportedHeights.set(supportId, heightMeters);
    return Object.freeze({
      status: "supported" as const,
      supportId,
      layerId,
      heightMeters,
      slopeRadians: Math.acos(clampUnit(normal.y)),
      normal: Object.freeze([normal.x, normal.y, normal.z]) as Vec3V1,
      continuous,
      heightDeltaMeters,
    });
  };

  const resolve = (query: SurfaceQueryV1): SupportSampleV1 => {
    // A malformed query and an unimplemented mode are different failures:
    // the mode is checked for shape first, then for support.
    if (typeof query?.mode !== "string") {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    if (query.mode !== "vehicle") {
      return Object.freeze({ status: "unsupported", reason: "unsupported-mode" });
    }
    if (!isFiniteNumber(query.x) || !isFiniteNumber(query.z)) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    if (
      query.referenceHeightMeters !== undefined &&
      !isFiniteNumber(query.referenceHeightMeters)
    ) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    if (query.layerId !== undefined && (typeof query.layerId !== "string" || !query.layerId)) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    if (
      query.previousSupportId !== undefined &&
      (typeof query.previousSupportId !== "string" || !query.previousSupportId)
    ) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }

    const x = m(query.x);
    const z = m(query.z);

    // A previous support id either names a support this surface reported
    // (the normal case) or a foreign id. A foreign id still names a LAYER,
    // and that layer is what the caller asked to continue from: while a
    // previous support is named, the query never falls back to "any layer"
    // (SPEC §5.1 rule 3, C3-05). An id that is not a support id at all is a
    // malformed query.
    let previous: Readonly<{ regionId: string; layerId: string }> | null = null;
    if (query.previousSupportId !== undefined) {
      previous = parseSupportId(query.previousSupportId);
      if (previous === null) {
        return Object.freeze({ status: "unresolved", reason: "invalid-input" });
      }
    }
    // The reference height defaults to the height this surface last reported
    // for that support (usually the previous frame's).
    const previousHeight =
      query.previousSupportId !== undefined
        ? reportedHeights.get(query.previousSupportId)
        : undefined;
    const referenceMeters =
      query.referenceHeightMeters !== undefined
        ? query.referenceHeightMeters
        : previousHeight;

    // Candidate layers: an explicit layer wins; otherwise the layer of the
    // previous support; otherwise every layer the region set spans.
    let candidates: readonly string[];
    if (query.layerId !== undefined) candidates = [query.layerId];
    else if (previous !== null) candidates = [previous.layerId];
    else candidates = compiled.layerIds;

    const states = candidates.map((layerId) => ({
      layerId,
      state: regions.classify(x, z, layerId),
    }));
    const drivable: Array<Readonly<{ layerId: string; state: DrivableState }>> = [];
    for (const entry of states) {
      if (entry.state.status === "drivable") {
        drivable.push({ layerId: entry.layerId, state: entry.state });
      }
    }

    // Continuity is only assertable against a support this surface reported.
    const continuity =
      previous !== null
        ? { layerId: previous.layerId, known: previousHeight !== undefined }
        : undefined;
    const finish = (
      entry: Readonly<{ layerId: string; state: DrivableState }>,
    ): SupportSampleV1 =>
      supportedSample(entry.state, entry.layerId, referenceMeters, continuity, true);

    if (query.layerId !== undefined || previous !== null) {
      const only = states[0];
      if (!only) return Object.freeze({ status: "unsupported", reason: "no-surface" });
      if (only.state.status !== "drivable") {
        // Never fall back to another layer: a blocked support is reported,
        // not replaced by the nearest one (SPEC §5.1 rule 3 / C3-05).
        return blockedResult(only.state);
      }
      if (
        referenceMeters !== undefined &&
        Math.abs(toMeters(only.state.y) - referenceMeters) > toleranceMeters
      ) {
        return Object.freeze({ status: "unresolved", reason: "height-discontinuity" });
      }
      return finish({ layerId: only.layerId, state: only.state });
    }
    if (drivable.length === 0) return pickBlocked(states);
    if (referenceMeters !== undefined) {
      const within = drivable.filter(
        (entry) => Math.abs(toMeters(entry.state.y) - referenceMeters) <= toleranceMeters,
      );
      if (within.length === 0) {
        return Object.freeze({ status: "unresolved", reason: "height-discontinuity" });
      }
      if (within.length > 1) {
        return Object.freeze({ status: "unresolved", reason: "ambiguous-layer" });
      }
      return finish(within[0]);
    }
    if (drivable.length === 1) return finish(drivable[0]);
    // Several layers claim the point and the query does not say which one.
    return Object.freeze({ status: "unresolved", reason: "ambiguous-layer" });
  };

  const regionOf = (regionId: string): SupportRegionV1 | null => {
    const region = regions.regionById(regionId);
    if (!region) return null;
    return Object.freeze({
      id: region.id,
      layerId: region.layerId,
      layerIds: Object.freeze([...region.layerIds]),
      patchIds: Object.freeze([...region.patchIds]),
      boundarySegmentCount: region.boundarySegments,
    });
  };

  const queryRegions = (
    query: SupportRegionQueryV1,
  ): SupportListResultV1<SupportRegionV1> => {
    if (typeof query?.mode !== "string") {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    if (query.mode !== "vehicle") {
      return Object.freeze({ status: "unsupported", reason: "unsupported-mode" });
    }
    if (!isFiniteNumber(query.x) || !isFiniteNumber(query.z)) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    const radiusMeters =
      query.radiusMeters === undefined
        ? DEFAULT_SUPPORT_REGION_RADIUS_METERS
        : query.radiusMeters;
    if (!isFiniteNumber(radiusMeters) || radiusMeters <= 0) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    // A radius beyond what the boundary grid can address is refused, never
    // clamped: a clamped radius would answer a different question.
    if (radiusMeters > MAX_SUPPORT_REGION_RADIUS_METERS) {
      return Object.freeze({ status: "unresolved", reason: "budget" });
    }
    const limit = Math.min(
      query.limit === undefined ? DEFAULT_SUPPORT_REGION_LIMIT : query.limit,
      MAX_SUPPORT_REGION_LIMIT,
    );
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    // The boundary grid is addressed in cells of `segmentCellSize`. A box
    // that spans more cells than the compiler allows makes EVERY region
    // answer "budget", which cannot be read as "this region touches the
    // disc" — the query would answer "the first N regions of the city"
    // while claiming to answer "the regions near me". The budget is checked
    // BEFORE the scan so an oversized query fails explicitly (SPEC §5.1
    // rule 5, C3-09).
    const cellSize = regions.params.segmentCellSize;
    const minX = m(query.x - radiusMeters);
    const maxX = m(query.x + radiusMeters);
    const minZ = m(query.z - radiusMeters);
    const maxZ = m(query.z + radiusMeters);
    const cellsX = Math.floor(maxX / cellSize) - Math.floor(minX / cellSize) + 1;
    const cellsZ = Math.floor(maxZ / cellSize) - Math.floor(minZ / cellSize) + 1;
    const boxCells = cellsX * cellsZ;
    if (!Number.isSafeInteger(boxCells) || boxCells > regions.params.maxSegmentCellsPerSegment) {
      return Object.freeze({ status: "unresolved", reason: "budget" });
    }
    // The scan is O(regions x box cells): bound the work, not just the result.
    if (regions.regions.length * boxCells > MAX_SUPPORT_REGION_SCAN_CELLS) {
      return Object.freeze({ status: "unresolved", reason: "budget" });
    }

    const found = new Map<string, SupportRegionV1>();
    const add = (regionId: string): void => {
      if (found.size >= limit) return;
      if (found.has(regionId)) return;
      const region = regionOf(regionId);
      if (region) found.set(regionId, region);
    };

    // The regions the point itself sits on.
    for (const layerId of compiled.layerIds) {
      const state = regions.classify(m(query.x), m(query.z), layerId);
      if (state.status === "drivable") add(state.regionId);
    }
    // The regions whose boundary touches the disc. The scan order is the
    // region id order, so a truncated list is deterministic (but not
    // distance-ordered).
    for (const region of regions.regions) {
      if (found.size >= limit) break;
      const box = regions.segmentsInBox(region.id, minX, minZ, maxX, maxZ, 64);
      if (box.status !== "ok") {
        // A budget status means the region carries more boundary in the box
        // than the cap — the region still touches the disc.
        if (box.status === "budget") {
          add(region.id);
          continue;
        }
        return Object.freeze({ status: "unresolved", reason: "invalid-input" });
      }
      if (box.segments.length > 0) add(region.id);
    }
    return Object.freeze({ status: "ok", items: Object.freeze([...found.values()]) });
  };

  /** Segment against an oriented rectangle, in layout units. Touching counts. */
  const touchesFootprint = (
    segment: Readonly<{ ax: number; az: number; bx: number; bz: number }>,
    center: Readonly<{ x: number; z: number }>,
    forward: Readonly<{ x: number; z: number }>,
    right: Readonly<{ x: number; z: number }>,
    halfLength: number,
    halfWidth: number,
  ): boolean => {
    const local = (x: number, z: number): Readonly<{ u: number; v: number }> => {
      const dx = x - center.x;
      const dz = z - center.z;
      return Object.freeze({ u: dx * forward.x + dz * forward.z, v: dx * right.x + dz * right.z });
    };
    const p0 = local(segment.ax, segment.az);
    const p1 = local(segment.bx, segment.bz);
    const du = p1.u - p0.u;
    const dv = p1.v - p0.v;
    let t0 = 0;
    let t1 = 1;
    const slab = (p: number, d: number, limit: number): boolean => {
      if (Math.abs(d) < 1e-12) return Math.abs(p) <= limit;
      const a = (-limit - p) / d;
      const b = (limit - p) / d;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
      return t0 <= t1;
    };
    if (!slab(p0.u, du, halfLength)) return false;
    if (!slab(p0.v, dv, halfWidth)) return false;
    return t0 <= t1;
  };

  const queryFootprint = (
    query: FootprintQueryV1,
  ): SupportListResultV1<SupportSegmentV1> => {
    if (typeof query?.mode !== "string") {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    if (query.mode !== "vehicle") {
      return Object.freeze({ status: "unsupported", reason: "unsupported-mode" });
    }
    if (
      !isFiniteNumber(query.x) ||
      !isFiniteNumber(query.z) ||
      !isFiniteNumber(query.heading) ||
      !isFiniteNumber(query.halfLength) ||
      !isFiniteNumber(query.halfWidth)
    ) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    if (query.halfLength <= 0 || query.halfWidth <= 0) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    const support = resolve({
      x: query.x,
      z: query.z,
      mode: query.mode,
      ...(query.referenceHeightMeters !== undefined
        ? { referenceHeightMeters: query.referenceHeightMeters }
        : {}),
      ...(query.previousSupportId !== undefined
        ? { previousSupportId: query.previousSupportId }
        : {}),
      ...(query.layerId !== undefined ? { layerId: query.layerId } : {}),
    });
    if (support.status !== "supported") {
      return Object.freeze({ status: "unresolved", reason: support.reason });
    }
    const parsed = parseSupportId(support.supportId);
    if (parsed === null) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    const center = Object.freeze({ x: m(query.x), z: m(query.z) });
    const forward = Object.freeze({ x: Math.cos(query.heading), z: Math.sin(query.heading) });
    const right = Object.freeze({ x: -forward.z, z: forward.x });
    const halfLength = m(query.halfLength);
    const halfWidth = m(query.halfWidth);
    const extentX = Math.abs(forward.x) * halfLength + Math.abs(right.x) * halfWidth;
    const extentZ = Math.abs(forward.z) * halfLength + Math.abs(right.z) * halfWidth;
    const box = regions.segmentsInBox(
      parsed.regionId,
      center.x - extentX,
      center.z - extentZ,
      center.x + extentX,
      center.z + extentZ,
      MAX_SUPPORT_FOOTPRINT_SEGMENTS,
    );
    if (box.status !== "ok") {
      return Object.freeze({
        status: "unresolved",
        reason: box.status === "budget" ? "budget" : "invalid-input",
      });
    }
    const items: SupportSegmentV1[] = [];
    for (const segment of box.segments) {
      if (!touchesFootprint(segment, center, forward, right, halfLength, halfWidth)) continue;
      items.push(
        Object.freeze({
          regionId: segment.regionId,
          layerId: segment.layerId,
          from: Object.freeze([
            toMeters(segment.ax),
            toMeters(segment.ya),
            toMeters(segment.az),
          ]) as Vec3V1,
          to: Object.freeze([
            toMeters(segment.bx),
            toMeters(segment.yb),
            toMeters(segment.bz),
          ]) as Vec3V1,
          label: segment.label as SupportBoundaryLabelV1,
          cause: segment.cause === "step" ? "step" : SEGMENT_CAUSE[segment.cause],
        }),
      );
    }
    return Object.freeze({ status: "ok", items: Object.freeze(items) });
  };

  const querySupports = (
    query: SurfaceBandQueryV1,
  ): SupportListResultV1<SupportSampleV1> => {
    if (typeof query?.mode !== "string") {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    if (query.mode !== "vehicle") {
      return Object.freeze({ status: "unsupported", reason: "unsupported-mode" });
    }
    if (!isFiniteNumber(query.x) || !isFiniteNumber(query.z)) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    if (
      (query.minHeightMeters !== undefined && !isFiniteNumber(query.minHeightMeters)) ||
      (query.maxHeightMeters !== undefined && !isFiniteNumber(query.maxHeightMeters))
    ) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    const minHeight = query.minHeightMeters === undefined ? -Infinity : query.minHeightMeters;
    const maxHeight = query.maxHeightMeters === undefined ? Infinity : query.maxHeightMeters;
    if (minHeight > maxHeight) {
      return Object.freeze({ status: "unresolved", reason: "invalid-input" });
    }
    const x = m(query.x);
    const z = m(query.z);
    const items: SupportSampleV1[] = [];
    for (const layerId of compiled.layerIds) {
      const state = regions.classify(x, z, layerId);
      if (state.status !== "drivable") continue;
      const heightMeters = toMeters(state.y);
      if (heightMeters < minHeight || heightMeters > maxHeight) continue;
      // A band query is a search, not a position: it carries no continuity.
      items.push(supportedSample(state, layerId, undefined, undefined, false));
    }
    return Object.freeze({ status: "ok", items: Object.freeze(items) });
  };

  return Object.freeze({
    revision,
    resolve,
    regions: queryRegions,
    footprint: queryFootprint,
    supports: querySupports,
  });
}

/**
 * The explicitly unavailable support surface: the frozen world could not be
 * compiled into a support region set.
 *
 * Every query answers `unresolved` — never an empty region list and never a
 * "no obstacle" answer (SPEC §5.1 rule 6, I3-05).
 */
export function createUnavailableSupportSurfaceApi(
  revision: string,
  reason: SupportCompileReasonV1,
): SupportSurfaceV1 {
  const unresolved = Object.freeze({ status: "unresolved" as const, reason });
  return Object.freeze({
    revision,
    resolve: () => unresolved,
    regions: () => unresolved,
    footprint: () => unresolved,
    supports: () => unresolved,
  });
}
