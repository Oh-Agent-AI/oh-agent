import type { Vec3V1 } from "./types";
import type { SurfaceIndexBuild } from "../surface/SurfaceIndex";
import type { SurfaceRegionsBuild } from "../surface/surfaceRegions";

/**
 * Public support-surface contract (RUN-03 W3-B, SPEC §5.1).
 *
 * The support surface answers one question: "what is the traversable surface
 * under this point / under this footprint, and where does it stop being
 * traversable". It is deliberately not a driving face — the traversal mode
 * names the consumer, the judgement stays with the game kernel (SPEC §5.1
 * rule 4 / C3-06).
 *
 * Units (SPEC §5.5, C3-01): every length in this file is **metres**, every
 * angle is **radians**, every normal is a **dimensionless unit vector**. The
 * region compiler behind the surface keeps the engine's layout units
 * (1 unit = 2 m); exactly one thin adapter converts between the two spaces.
 *
 * Failure discipline (I3-05 / I3-06): a query that cannot be answered says
 * so. `unresolved` is never `supported`, and an empty list is never the
 * answer to "the surface is unavailable" — every list query carries an
 * explicit status.
 */

/**
 * Traversal mode: decides which class of surface counts as traversable in a
 * query.
 *
 * Only `"vehicle"` is implemented (SPEC §5.1 rule 2 / C3-02). The other
 * members are vocabulary slots: a query in one of them answers `unsupported`
 * with the reason `"unsupported-mode"` and must never fall back to vehicle
 * semantics.
 */
export type TraversalModeV1 = "vehicle" | "pedestrian" | "ground-unit" | "landing";

/**
 * Stable reason codes for a query that did not produce a support.
 *
 * These are codes, not prose (SPEC §5.1 gap ③): a game switches on them and
 * a host maps them onto its own diagnostics without parsing English.
 */
export type SupportReasonV1 =
  /** The traversal mode has no implementation yet. */
  | "unsupported-mode"
  /** Nothing of the queried layer is under the point. */
  | "no-surface"
  /** The surface under the point exists but is not traversable (sidewalk, island). */
  | "not-drivable"
  /** A drivable-looking patch whose true coverage is unknown (no resolved boundary). */
  | "unresolved-patch"
  /** Two different regions claim the point. */
  | "ambiguous-region"
  /** Several layers claim the point and the query does not say which one. */
  | "ambiguous-layer"
  /** Overlapping surfaces disagree in height beyond the seam tolerance. */
  | "height-conflict"
  /** The only candidate support is too far from the declared reference height. */
  | "height-discontinuity"
  /** A query budget was exhausted. */
  | "budget"
  /** The query itself is malformed. */
  | "invalid-input"
  /** The compiled surface does not belong to the queried world revision. */
  | "revision-mismatch";

/**
 * Point query against the frozen support surface. All lengths are metres.
 */
export interface SurfaceQueryV1 {
  /** Planar position in metres. */
  readonly x: number;
  readonly z: number;
  /**
   * Reference height in metres: on a multi-layer structure, the height the
   * query starts from. Defaults to the previous frame's support height when
   * `previousSupportId` is given.
   */
  readonly referenceHeightMeters?: number;
  /**
   * The previous frame's support id, used for support-layer continuity (it
   * is what prevents a silent snap onto another layer).
   */
  readonly previousSupportId?: string;
  /**
   * Known layer: restricts the query to it. Omitted, the candidate layers
   * are derived from the reference height and the previous support.
   */
  readonly layerId?: string;
  /** Traversal mode. */
  readonly mode: TraversalModeV1;
}

/**
 * The outcome of a point query.
 *
 * `supported` carries the support identity, its height, its slope and its
 * normal. Everything else says why there is no support — a game must fail
 * closed on `unresolved` and must not read `unsupported` as "flat ground
 * with no obstacles".
 */
export type SupportSampleV1 =
  | Readonly<{
      readonly status: "supported";
      /** Stable support identity: `<regionId>#<layerId>`. */
      readonly supportId: string;
      readonly layerId: string;
      /** Support height in metres. */
      readonly heightMeters: number;
      /** Slope in radians (0 = flat). */
      readonly slopeRadians: number;
      /** Dimensionless unit normal, y-up. */
      readonly normal: Vec3V1;
      /**
       * True when this support continues the previous one on the same layer
       * within the seam tolerance. Without a previous support it is false:
       * continuity cannot be asserted, so it is not asserted (SPEC §5.1
       * gap ②).
       */
      readonly continuous: boolean;
      /**
       * Height change relative to the reference height, in metres, or
       * `null` when there is no reference height to compare against (a
       * missing column is more useful than a fabricated one).
       */
      readonly heightDeltaMeters: number | null;
    }>
  | Readonly<{
      readonly status: "unsupported" | "unresolved";
      readonly reason: SupportReasonV1;
    }>;

/** One support region (a connected drivable area of the frozen world). */
export interface SupportRegionV1 {
  readonly id: string;
  /** Primary layer of the region. */
  readonly layerId: string;
  /** Every layer the region spans (a validated portal may join layers). */
  readonly layerIds: readonly string[];
  /** Member patches of the region. */
  readonly patchIds: readonly string[];
  /** Number of boundary segments the region carries. */
  readonly boundarySegmentCount: number;
}

/**
 * Bounded region query: which support regions touch a disc around a point.
 * The disc and the result are both bounded — the surface never hands out the
 * whole city topology (SPEC §5.1 rule 5 / C3-09).
 */
export interface SupportRegionQueryV1 {
  /** Centre in metres. */
  readonly x: number;
  readonly z: number;
  /** Radius in metres. Defaults to 20 m. */
  readonly radiusMeters?: number;
  /** Maximum number of regions to return. Defaults to 32, capped at 128. */
  readonly limit?: number;
  readonly mode: TraversalModeV1;
}

/** Why a boundary segment stops the region. */
export type SupportBoundaryLabelV1 = "curb" | "closed" | "step";

/**
 * One boundary segment of a support region, in metres.
 *
 * `from` / `to` are the segment endpoints; their y is the height of the
 * region's drivable side at that end, which is what a kernel needs to tell
 * "this curb is under my wheels" from "this curb belongs to the deck above
 * me".
 */
export interface SupportSegmentV1 {
  readonly regionId: string;
  /** Layer the segment was found on. */
  readonly layerId: string;
  readonly from: Vec3V1;
  readonly to: Vec3V1;
  readonly label: SupportBoundaryLabelV1;
  readonly cause: SupportReasonV1 | "step";
}

/**
 * Footprint query: the boundary segments of the support region under a
 * vehicle-shaped rectangle.
 *
 * The public face returns the DATA (which segments are inside the
 * footprint); whether the vehicle is actually supported or out of bounds is
 * the game kernel's judgement and stays there (SPEC §5.1 rule 4 / C3-06 /
 * I3-17).
 */
export interface FootprintQueryV1 {
  /** Centre of the footprint in metres. */
  readonly x: number;
  readonly z: number;
  /** Heading in radians; 0 points +X, right-handed, y-up. */
  readonly heading: number;
  /** Footprint half extents in metres. */
  readonly halfLength: number;
  readonly halfWidth: number;
  readonly mode: TraversalModeV1;
  readonly referenceHeightMeters?: number;
  readonly previousSupportId?: string;
  readonly layerId?: string;
}

/**
 * Band query: every traversable support under a point across ALL layers,
 * restricted to a height band.
 *
 * This is the shape a landing search needs (SPEC §5.1 gap ⑤): a vehicle
 * that descends onto a deck must find the deck, not just whatever happens
 * to be the ground under the point.
 */
export interface SurfaceBandQueryV1 {
  /** Planar position in metres. */
  readonly x: number;
  readonly z: number;
  /** Lower bound of the band in metres. Defaults to unbounded. */
  readonly minHeightMeters?: number;
  /** Upper bound of the band in metres. Defaults to unbounded. */
  readonly maxHeightMeters?: number;
  readonly mode: TraversalModeV1;
}

/**
 * The result of a list-shaped query. An empty `items` list means "no region
 * / no segment here"; an unavailable surface says `unresolved` instead
 * (SPEC §5.1 rule 6 / I3-05).
 */
export type SupportListResultV1<T> =
  | Readonly<{ readonly status: "ok"; readonly items: readonly T[] }>
  | Readonly<{
      readonly status: "unsupported" | "unresolved";
      readonly reason: SupportReasonV1;
    }>;

/**
 * Read-only support surface over the host's frozen world.
 *
 * Absent when the host injected no support provider: a game must
 * feature-detect it and fail closed, never assume an obstacle-free world
 * (SPEC I3-05). Every query re-checks the `navigation.query` permission.
 */
export interface SupportSurfaceV1 {
  /** Revision of the compiled support surface. */
  readonly revision: string;
  /** Resolves the support under a point. */
  resolve(query: SurfaceQueryV1): SupportSampleV1;
  /** Lists the support regions touching a disc around a point. */
  regions(query: SupportRegionQueryV1): SupportListResultV1<SupportRegionV1>;
  /** Lists the boundary segments under a vehicle footprint. */
  footprint(query: FootprintQueryV1): SupportListResultV1<SupportSegmentV1>;
  /** Lists every traversable support under a point within a height band. */
  supports(query: SurfaceBandQueryV1): SupportListResultV1<SupportSampleV1>;
}

/**
 * Trusted kernel support face (RUN-03 W3-G, 2026-12-12).
 *
 * Layout units — the engine's native surface space — over the SAME compiled
 * region set the public metre `support` face serves. One host compilation
 * backs both faces: this port is a second view of one frozen world, never a
 * second compilation (the same discipline as the kernel collision face,
 * RUN-03 W3-A / D3-12 route B).
 *
 * It exists for first-party driving kernels. The kernel's support and
 * out-of-bounds judgement is region-scoped: it asks "is this point drivable
 * in the region the vehicle is in" and "which boundary segments touch this
 * footprint". The bounded public face deliberately does not answer those
 * questions — it collapses the island / sidewalk distinction the kernel's
 * curb rules depend on, and it never hands out a whole region set — so
 * routing the kernel through it would silently degrade the existing driving
 * behaviour (SPEC §5.1 rule 4, C3-06, I3-17).
 *
 * The JUDGEMENT stays in the kernel; this port only carries the DATA
 * (SPEC §5.1 rule 4, D3-13).
 *
 * Absent when the host injected no support provider: a game must
 * feature-detect it and fail closed, never assume an obstacle-free world
 * (I3-05).
 */
export interface KernelSupportPortV1 {
  /** Revision of the compiled support surface (the frozen world identity). */
  readonly revision: string;
  /** False once the scene lease behind this surface is no longer current. */
  isCurrent(): boolean;
  /**
   * The compiled region set in layout units. The judgement over it belongs
   * to the kernel; a caller must not mutate it and must not retain it past
   * the run.
   */
  regions(): SurfaceRegionsBuild;
  /**
   * The compiled surface index in layout units — every surface kind, not
   * only the drivable ones. A landing / hover search needs the height of
   * surfaces the support region set excludes (sidewalks, islands, decor);
   * without it a descending vehicle would sink into ground the drivable
   * surface set never mentions.
   */
  index(): SurfaceIndexBuild;
}