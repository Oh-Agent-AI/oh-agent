import type { SceneMotionV1 } from "@oh-agent/city-sdk";
import { sampleMotion, type PreparedPath } from "./motion";

type Point = Readonly<{ x: number; y: number; z: number }>;

/** A trusted adapter must cover terrain and the declared obstacle set at the given point.
 * Distance is from the point to the nearest solid, in metres; inside is negative.
 * Missing geometry, stale snapshots and exhausted query budgets must be unresolved. */
export interface ClearanceSnapshot {
  readonly revision: string;
  isCurrent(): boolean;
  distanceToSolid(point: Point): { status: "resolved"; distanceMeters: number } | { status: "unresolved" };
}

export type ClearanceReport = Readonly<{
  status: "approximate-clear" | "blocked" | "inconclusive";
  revision: string;
  samplesChecked: number;
  reason?: "stale" | "unresolved" | "budget" | "invalid-query" | "clearance";
  blockedAtMeters?: number;
}>;

/** Samples a bounded travel interval against a conservative asset bounding sphere.
 * Even a clear result is approximate: obstacles may exist between sample points.
 * This diagnostic does not create colliders or authorize a City write. */
export function diagnoseMotionClearance(options: {
  motion: SceneMotionV1; path?: PreparedPath; snapshot: ClearanceSnapshot;
  startMeters: number; endMeters: number; spacingMeters: number; maxSamples: number;
  assetRadiusMeters: number; minClearanceMeters: number;
}): ClearanceReport {
  const { snapshot, startMeters, endMeters, spacingMeters, maxSamples, assetRadiusMeters, minClearanceMeters } = options;
  let checked = 0;
  const report = (status: ClearanceReport["status"], reason?: ClearanceReport["reason"], blockedAtMeters?: number): ClearanceReport =>
    ({ status, revision: snapshot.revision, samplesChecked: checked, ...(reason ? { reason } : {}),
      ...(blockedAtMeters === undefined ? {} : { blockedAtMeters }) });
  if (!snapshot.revision || ![startMeters, endMeters, spacingMeters, assetRadiusMeters, minClearanceMeters].every(Number.isFinite) ||
    startMeters < 0 || endMeters < startMeters || spacingMeters <= 0 || assetRadiusMeters < 0 || minClearanceMeters < 0 ||
    !Number.isSafeInteger(maxSamples) || maxSamples < 1 || maxSamples > 10000) return report("inconclusive", "invalid-query");
  const intervals = Math.ceil((endMeters - startMeters) / spacingMeters);
  if (!Number.isSafeInteger(intervals) || intervals + 1 > maxSamples) return report("inconclusive", "budget");
  try {
    for (let i = 0; i <= intervals; i++) {
      if (!snapshot.isCurrent()) return report("inconclusive", "stale");
      const distance = intervals === 0 ? startMeters : startMeters + (endMeters - startMeters) * (i / intervals);
      const result = snapshot.distanceToSolid(sampleMotion(options.motion, distance, options.path).positionMeters);
      if (!snapshot.isCurrent()) return report("inconclusive", "stale");
      if (result.status !== "resolved" || !Number.isFinite(result.distanceMeters)) return report("inconclusive", "unresolved");
      checked++;
      if (result.distanceMeters < assetRadiusMeters + minClearanceMeters) return report("blocked", "clearance", distance);
    }
  } catch {
    return report("inconclusive", "unresolved");
  }
  return report("approximate-clear");
}
