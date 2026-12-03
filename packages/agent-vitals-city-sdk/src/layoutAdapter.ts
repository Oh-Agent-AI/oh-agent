import type { CityAnchorGeometryV1, CityLayoutSnapshotV1, CityLayoutSnapshotV3, CityLayoutV1 } from "./types";
import { hashSeed } from "./hash";
import { toMeters } from "./scale";

/** 引擎 RoadNode/RoadEdge 的最小可序列化投影，不包含 Terrain 或 planner 状态。 */
export type CityRoadNodeV1 = Readonly<{ id: string; x: number; z: number }>;
export type CityRoadEdgeV1 = Readonly<{
  id: string; from: string; to: string; width: number;
  kind: "arterial" | "local";
  points: readonly Readonly<{ x: number; z: number }>[];
  bridge?: boolean;
  structure?: "ground-road" | "ground-approach" | "deck";
  purpose?: "waterfront";
}>;
type RoadNode = CityRoadNodeV1;
type RoadEdge = CityRoadEdgeV1;

export type CityRoadLayoutV1 = Readonly<{
  roadNodes: readonly CityRoadNodeV1[];
  roadEdges: readonly CityRoadEdgeV1[];
}>;

export type RoadTarget = { kind: "node" | "edge"; id: string; locked: boolean };

/** 锁定口径与 planGeometry 一致：只锁桥面/桥 deck。 */
export function cityRoadEdgeLocked(edge: CityRoadEdgeV1): boolean {
  return edge.bridge === true || edge.structure === "deck";
}

/** 点到折线的最近距离，供拾取与道路编辑共用同一份实现。 */
export function cityRoadDistanceToPolyline(point: Readonly<{ x: number; z: number }>, points: readonly Readonly<{ x: number; z: number }>[]): number {
  let best = Infinity;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]; const b = points[index];
    const dx = b.x - a.x; const dz = b.z - a.z;
    const lengthSquared = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / lengthSquared));
    best = Math.min(best, Math.hypot(point.x - a.x - dx * t, point.z - a.z - dz * t));
  }
  return best;
}

/** 点击地面一点最近的路口/路段：6 以内取路口，否则取路面带（半宽 + 3）内最近的路段。 */
export function nearestRoadTarget(layout: CityRoadLayoutV1, x: number, z: number): RoadTarget | null {
  const point = { x, z };
  let node: { id: string; distance: number } | null = null;
  for (const candidate of layout.roadNodes) {
    const distance = Math.hypot(candidate.x - x, candidate.z - z);
    if (distance <= 6 && (!node || distance < node.distance)) node = { id: candidate.id, distance };
  }
  if (node) {
    const locked = layout.roadEdges.some(edge => (edge.from === node.id || edge.to === node.id) && cityRoadEdgeLocked(edge));
    return { kind: "node", id: node.id, locked };
  }
  let nearest: { edge: CityRoadEdgeV1; distance: number } | null = null;
  for (const candidate of layout.roadEdges) {
    const distance = cityRoadDistanceToPolyline(point, candidate.points);
    if (distance <= candidate.width / 2 + 3 && (!nearest || distance < nearest.distance)) nearest = { edge: candidate, distance };
  }
  return nearest ? { kind: "edge", id: nearest.edge.id, locked: cityRoadEdgeLocked(nearest.edge) } : null;
}


const MAX_SDK_ANCHORS = 20_000;

export type CityLayoutSdkViewV1 = Readonly<{
  layout: CityLayoutV1;
  geometry: ReadonlyMap<string, CityAnchorGeometryV1>;
  roadSegments: readonly Readonly<{ id: string; fromAnchorId: string; toAnchorId: string; checkpointAnchorId: string; lengthMeters: number }>[];
  preferredStartMeters: Readonly<{ x: number; z: number }>;
  seed: number;
  worldRevision: string;
}>;

function isDriveableGroundEdge(edge: RoadEdge): boolean {
  return edge.bridge !== true && (edge.structure === undefined || edge.structure === "ground-road" || edge.structure === "ground-approach") && edge.points.length >= 2;
}

function sdkSafeId(value: string): string {
  if (/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) return value;
  const readable = value.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 96) || "id";
  const firstHash = Math.floor(hashSeed(value) * 0x1_0000_0000).toString(16).padStart(8, "0");
  const secondHash = Math.floor(hashSeed(`${value}\u0000city-sdk-id-v1`) * 0x1_0000_0000).toString(16).padStart(8, "0");
  const hash = `${firstHash}${secondHash}`;
  return `x-${readable}:${hash}`;
}

export function cityRoadPointAtFraction(points: readonly Readonly<{ x: number; z: number }>[], fraction: number): Readonly<{ x: number; z: number }> | null {
  const lengths: number[] = [];
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const dx = points[index].x - points[index - 1].x;
    const dz = points[index].z - points[index - 1].z;
    const length = Math.hypot(dx, dz);
    if (!Number.isFinite(length)) return null;
    lengths.push(length); total += length;
  }
  if (total <= 0) return null;
  let remaining = total * fraction;
  for (let index = 0; index < lengths.length; index += 1) {
    const length = lengths[index];
    if (remaining <= length || index === lengths.length - 1) {
      const ratio = length === 0 ? 0 : Math.max(0, Math.min(1, remaining / length));
      return { x: points[index].x + (points[index + 1].x - points[index].x) * ratio,
        z: points[index].z + (points[index + 1].z - points[index].z) * ratio };
    }
    remaining -= length;
  }
  return null;
}

function headingAtFraction(points: readonly Readonly<{ x: number; z: number }>[], fraction: number): number | null {
  const segmentLengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index].x, point.z - points[index].z));
  const total = segmentLengths.reduce((sum, length) => sum + length, 0);
  if (!Number.isFinite(total) || total <= 0) return null;
  let remaining = total * fraction;
  for (let index = 0; index < segmentLengths.length; index += 1) {
    const length = segmentLengths[index];
    if (length > 0 && (remaining <= length || index === segmentLengths.length - 1)) {
      const dx = points[index + 1].x - points[index].x, dz = points[index + 1].z - points[index].z;
      return Math.atan2(dx, dz);
    }
    remaining -= length;
  }
  return null;
}

/** Projects only road facts that the current City layout marks as ground-drivable.
 * Geometry remains in this trusted adapter; SDK content refers to stable anchor IDs.
 */
export function createCityLayoutSdkView(input: Readonly<{
  layoutId: string;
  worldRevision: string;
  roadNodes: readonly RoadNode[];
  roadEdges: readonly RoadEdge[];
  preferredStart?: Readonly<{ x: number; z: number }>;
  seed?: number;
  groundHeight?: (x: number, z: number) => number;
}>): CityLayoutSdkViewV1 {
  if (!input.layoutId || !input.worldRevision) throw new Error("city-sdk-layout-identity-required");
  const edges = input.roadEdges.filter(isDriveableGroundEdge).slice().sort((a, b) => a.id.localeCompare(b.id));
  const nodeById = new Map(input.roadNodes.map(node => [node.id, node]));
  if (nodeById.size !== input.roadNodes.length) throw new Error("city-sdk-duplicate-road-node-id");
  const connectedNodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  for (const edge of edges) {
    if (!edge.id || edgeIds.has(edge.id) || !Number.isFinite(edge.width) || edge.width <= 0) throw new Error("city-sdk-invalid-road-edge");
    edgeIds.add(edge.id);
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) throw new Error("city-sdk-road-node-missing");
    connectedNodeIds.add(edge.from); connectedNodeIds.add(edge.to);
  }
  const anchors: CityLayoutV1["anchors"] = [];
  const geometry = new Map<string, CityAnchorGeometryV1>();
  const roadSegments: Array<{ id: string; fromAnchorId: string; toAnchorId: string; checkpointAnchorId: string; lengthMeters: number }> = [];
  const orderedNodes = input.roadNodes.filter(node => connectedNodeIds.has(node.id)).slice().sort((a, b) => a.id.localeCompare(b.id));
  for (const node of orderedNodes) {
    if (!node.id || !Number.isFinite(node.x) || !Number.isFinite(node.z)) throw new Error("city-sdk-invalid-road-node");
    const safeNodeId = sdkSafeId(node.id);
    const id = `road-spawn:${safeNodeId}`;
    const geometryRef = `city-road-node:${safeNodeId}`;
    anchors.push({ id, kind: "spawn", capabilities: ["drive"], geometryRef });
    const y = input.groundHeight?.(node.x, node.z) ?? 0;
    if (!Number.isFinite(y)) throw new Error("city-sdk-invalid-road-node-height");
    geometry.set(geometryRef, { positionMeters: { x: toMeters(node.x), y: toMeters(y), z: toMeters(node.z) } });
  }
  for (const edge of edges) {
    const midpoint = cityRoadPointAtFraction(edge.points, 0.5);
    const facingRadians = headingAtFraction(edge.points, 0.5);
    if (!midpoint || facingRadians === null) continue;
    const safeEdgeId = sdkSafeId(edge.id);
    const id = `road-checkpoint:${safeEdgeId}`;
    const geometryRef = `city-road-edge:${safeEdgeId}:midpoint`;
    anchors.push({ id, kind: "zone", capabilities: ["drive"], geometryRef });
    const y = input.groundHeight?.(midpoint.x, midpoint.z) ?? 0;
    if (!Number.isFinite(y)) throw new Error("city-sdk-invalid-road-edge-height");
    geometry.set(geometryRef, { positionMeters: { x: toMeters(midpoint.x), y: toMeters(y), z: toMeters(midpoint.z) },
      activationRadiusMeters: Math.max(4, toMeters(edge.width * 0.55)), facingRadians });
    const lengthWorld = edge.points.slice(1).reduce((total, point, index) => total + Math.hypot(point.x - edge.points[index].x, point.z - edge.points[index].z), 0);
    if (lengthWorld > 0 && Number.isFinite(lengthWorld)) roadSegments.push({ id: safeEdgeId, fromAnchorId: `road-spawn:${sdkSafeId(edge.from)}`,
      toAnchorId: `road-spawn:${sdkSafeId(edge.to)}`, checkpointAnchorId: id, lengthMeters: toMeters(lengthWorld) });
  }
  if (anchors.length > MAX_SDK_ANCHORS) throw new Error("city-sdk-anchor-budget-exceeded");
  return Object.freeze({
    layout: Object.freeze({ schemaVersion: 1, id: input.layoutId, coordinateSystem: "city-local-m-v1", anchors: Object.freeze(anchors),
      links: Object.freeze(roadSegments.flatMap(segment => [
        { id: `road-link:${segment.id}:from`, fromAnchorId: segment.fromAnchorId, toAnchorId: segment.checkpointAnchorId, capabilities: ["drive"] as const },
        { id: `road-link:${segment.id}:to`, fromAnchorId: segment.checkpointAnchorId, toAnchorId: segment.toAnchorId, capabilities: ["drive"] as const },
      ])) }) as unknown as CityLayoutV1,
    geometry,
    roadSegments: Object.freeze(roadSegments),
    preferredStartMeters: Object.freeze({ x: toMeters(input.preferredStart?.x ?? 0), z: toMeters(input.preferredStart?.z ?? 0) }),
    seed: input.seed ?? 0,
    worldRevision: input.worldRevision,
  });
}

/**
 * Bounded, immutable anchor catalog for a Creator project. It starts at the
 * nearest trusted road spawn and includes only road checkpoints reachable from
 * that spawn; geometry stays in the City adapter and is never serialized.
 */
export function createCreatorLayoutSnapshot(view: CityLayoutSdkViewV1, maxAnchors = 64): CityLayoutSnapshotV1 {
  if (!Number.isInteger(maxAnchors) || maxAnchors < 2 || maxAnchors > 256) throw new Error("city-sdk-creator-anchor-budget-invalid");
  const byId = new Map(view.layout.anchors.map(anchor => [anchor.id, anchor]));
  const spawns = view.layout.anchors.filter(anchor => anchor.kind === "spawn" && anchor.capabilities.includes("drive"))
    .map(anchor => {
      const point = view.geometry.get(anchor.geometryRef)?.positionMeters;
      return point ? { anchor, distance: Math.hypot(point.x - view.preferredStartMeters.x, point.z - view.preferredStartMeters.z) } : null;
    }).filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((left, right) => left.distance - right.distance || left.anchor.id.localeCompare(right.anchor.id));
  const first = spawns[0]?.anchor;
  if (!first) throw new Error("city-sdk-creator-spawn-unavailable");
  const adjacency = new Map<string, typeof view.roadSegments[number][]>();
  for (const segment of [...view.roadSegments].sort((a, b) => a.id.localeCompare(b.id))) {
    adjacency.set(segment.fromAnchorId, [...(adjacency.get(segment.fromAnchorId) ?? []), segment]);
    adjacency.set(segment.toAnchorId, [...(adjacency.get(segment.toAnchorId) ?? []), segment]);
  }
  const selected = new Set<string>([first.id]);
  const visited = new Set<string>([first.id]);
  const queue = [first.id];
  while (queue.length > 0 && selected.size < maxAnchors) {
    const nodeId = queue.shift()!;
    for (const segment of adjacency.get(nodeId) ?? []) {
      if (selected.size >= maxAnchors) break;
      if (byId.has(segment.checkpointAnchorId)) selected.add(segment.checkpointAnchorId);
      const other = segment.fromAnchorId === nodeId ? segment.toAnchorId : segment.fromAnchorId;
      if (!visited.has(other) && byId.has(other) && selected.size < maxAnchors) {
        visited.add(other); queue.push(other); selected.add(other);
      }
    }
  }
  const anchors = view.layout.anchors.filter(anchor => selected.has(anchor.id));
  const links = (view.layout.links ?? []).filter(link => selected.has(link.fromAnchorId) && selected.has(link.toAnchorId));
  return Object.freeze({ schemaVersion: 1, worldRevision: view.worldRevision, seed: view.seed,
    layout: Object.freeze({ ...view.layout, anchors: Object.freeze(anchors) as unknown as CityLayoutV1["anchors"], links: Object.freeze(links) }) }) as unknown as CityLayoutSnapshotV1;
}

/**
 * v3 作用域快照：v2 的身份 + **锚点几何**。
 *
 * 发布物必须能离开运行时被复现：锚点（尤其 Creator 加的空域门）只有 geometryRef，
 * 几何留在本适配器里就永远拿不到位置。这里只序列化快照 anchors 真正引用到的几何
 * （≤ anchors 数），不改锚点选择逻辑——v1/v2 的生产者仍保持逐字不变。
 */
export function createScopedCreatorLayoutSnapshot(view: CityLayoutSdkViewV1, cityId: string, cityRevision: number,
  maxAnchors = 64): CityLayoutSnapshotV3 {
  if (typeof cityId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(cityId)) throw new Error("city-sdk-creator-city-invalid");
  if (!Number.isSafeInteger(cityRevision) || cityRevision < 0) throw new Error("city-sdk-creator-city-revision-invalid");
  const legacy = createCreatorLayoutSnapshot(view, maxAnchors);
  const refs = [...new Set(legacy.layout.anchors.map(anchor => anchor.geometryRef))];
  const geometry = refs.map(ref => {
    const entry = view.geometry.get(ref);
    if (!entry) throw new Error("city-sdk-creator-geometry-unavailable");
    const { x, y, z } = entry.positionMeters;
    if (![x, y, z].every(value => Number.isFinite(value))) throw new Error("city-sdk-creator-geometry-unavailable");
    return Object.freeze({ geometryRef: ref, positionMeters: Object.freeze({ x, y, z }),
      ...(entry.activationRadiusMeters === undefined ? {} : { activationRadiusMeters: entry.activationRadiusMeters }),
      ...(entry.facingRadians === undefined ? {} : { facingRadians: entry.facingRadians }) });
  });
  return Object.freeze({ schemaVersion: 3, cityId, cityRevision, worldRevision: legacy.worldRevision, seed: legacy.seed,
    layout: legacy.layout, geometry: Object.freeze(geometry) }) as unknown as CityLayoutSnapshotV3;
}

export type CityCheckpointRaceCourseV1 = Readonly<{
  startAnchorId: string;
  checkpointAnchorIds: readonly string[];
  startPositionMeters: Readonly<{ x: number; z: number }>;
  totalLengthMeters: number;
}>;

/** Finds a short, connected, ground-road course near the layout's preferred start. */
export function selectCheckpointRaceCourse(view: CityLayoutSdkViewV1, checkpointCount = 3): CityCheckpointRaceCourseV1 | null {
  if (!Number.isInteger(checkpointCount) || checkpointCount < 2 || checkpointCount > 8) return null;
  const anchors = new Map(view.layout.anchors.map(anchor => [anchor.id, anchor]));
  const adjacency = new Map<string, typeof view.roadSegments[number][]>();
  for (const segment of view.roadSegments) {
    if (!anchors.has(segment.fromAnchorId) || !anchors.has(segment.toAnchorId) || !anchors.has(segment.checkpointAnchorId)) continue;
    adjacency.set(segment.fromAnchorId, [...(adjacency.get(segment.fromAnchorId) ?? []), segment]);
    adjacency.set(segment.toAnchorId, [...(adjacency.get(segment.toAnchorId) ?? []), segment]);
  }
  const starts = [...adjacency.keys()].map(id => {
    const anchor = anchors.get(id)!;
    const point = view.geometry.get(anchor.geometryRef)?.positionMeters;
    return point ? { id, point, distance: Math.hypot(point.x - view.preferredStartMeters.x, point.z - view.preferredStartMeters.z) } : null;
  }).filter((entry): entry is NonNullable<typeof entry> => entry !== null).sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id)).slice(0, 64);
  type CourseCandidate = { startAnchorId: string; checkpointAnchorIds: string[]; startPositionMeters: { x: number; z: number }; totalLengthMeters: number; score: number };
  const best: { current: CourseCandidate | null } = { current: null };
  for (const start of starts) {
    const walk = (nodeId: string, visited: Set<string>, path: typeof view.roadSegments[number][], total: number): void => {
      if (path.length === checkpointCount) {
        if (total < 60 || total > 480) return;
        const score = start.distance + Math.abs(total - 210) * 0.2;
        if (!best.current || score < best.current.score || (score === best.current.score && start.id < best.current.startAnchorId)) best.current = {
          startAnchorId: start.id, checkpointAnchorIds: path.map(segment => segment.checkpointAnchorId),
          startPositionMeters: { x: start.point.x, z: start.point.z }, totalLengthMeters: total, score,
        };
        return;
      }
      for (const segment of (adjacency.get(nodeId) ?? []).slice().sort((a, b) => a.id.localeCompare(b.id))) {
        const next = segment.fromAnchorId === nodeId ? segment.toAnchorId : segment.fromAnchorId;
        if (visited.has(next)) continue;
        visited.add(next); path.push(segment);
        walk(next, visited, path, total + segment.lengthMeters);
        path.pop(); visited.delete(next);
      }
    };
    walk(start.id, new Set([start.id]), [], 0);
  }
  return best.current ? Object.freeze({ startAnchorId: best.current.startAnchorId, checkpointAnchorIds: Object.freeze(best.current.checkpointAnchorIds),
    startPositionMeters: Object.freeze(best.current.startPositionMeters), totalLengthMeters: best.current.totalLengthMeters }) : null;
}
