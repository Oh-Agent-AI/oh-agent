import type { CityLayout } from "../cityLayout";
import { toMeters } from "../worldScale";
import { hashSeed } from "@oh-agent/city-sdk";
import { cityRoadPointAtFraction, createCityLayoutSdkView, type CityLayoutSdkViewV1 } from "@oh-agent/city-sdk/layout-adapter";

// 通用路网投影由 city-sdk 提供；引擎只保留 CityLayout/Terrain 的适配入口。
export { createCityLayoutSdkView, createCreatorLayoutSnapshot, createScopedCreatorLayoutSnapshot, selectCheckpointRaceCourse } from "@oh-agent/city-sdk/layout-adapter";
export type { CityLayoutSdkViewV1, CityCheckpointRaceCourseV1 } from "@oh-agent/city-sdk/layout-adapter";

/** Produces a reproducible identity from the road facts visible to driving games.
 * This is a freshness revision, not a package digest or a security signature.
 */
export function createSdkViewForCityLayout(layout: CityLayout): CityLayoutSdkViewV1 {
  const roadNodes = layout.roadNodes.slice().sort((a, b) => a.id.localeCompare(b.id));
  const roadEdges = layout.roadEdges.slice().sort((a, b) => a.id.localeCompare(b.id));
  const roadFacts = {
    nodes: roadNodes.map(node => [node.id, node.x, node.z]),
    edges: roadEdges.map(edge => [edge.id, edge.from, edge.to, edge.width, edge.bridge ?? false, edge.structure ?? "ground-road", edge.points.map(point => [point.x, point.z])]),
    nodeGroundMeters: roadNodes.map(node => [node.id, toMeters(layout.terrain.height(node.x, node.z))]),
    edgeGroundMeters: roadEdges.map(edge => {
      const midpoint = cityRoadPointAtFraction(edge.points, 0.5);
      return midpoint ? [edge.id, toMeters(layout.terrain.height(midpoint.x, midpoint.z))] : [edge.id, null];
    }),
  };
  const serializedRoadFacts = JSON.stringify(roadFacts);
  // This is a deterministic freshness identity, not a security digest. Four
  // independently seeded 32-bit lanes reduce accidental collisions as the
  // local Creator layout catalog grows without adding async Web Crypto here.
  const fingerprint = [0, 1, 2, 3].map(lane =>
    Math.floor(hashSeed(`${lane}:${serializedRoadFacts}`) * 0x1_0000_0000).toString(16).padStart(8, "0"),
  ).join("");
  const worldRevision = `city-road-v2:${layout.seed}:${fingerprint}`;
  return createCityLayoutSdkView({
    layoutId: `city-layout-v1:${layout.seed}:${layout.derivedNetworkVersion ?? 0}:${fingerprint}`,
    worldRevision,
    roadNodes,
    roadEdges,
    preferredStart: layout.core,
    seed: layout.seed,
    groundHeight: (x, z) => layout.terrain.height(x, z),
  });
}
