import test from "node:test";
import assert from "node:assert/strict";
import { nearestRoadTarget, type CityRoadEdgeV1, type CityRoadLayoutV1 } from "../src/layoutAdapter";

const node = (id: string) => { const [x, z] = id.split(":").map(Number); return { id, x, z }; };
const edge = (from: string, to: string, width = 5, extra: Partial<CityRoadEdgeV1> = {}): CityRoadEdgeV1 => {
  const a = node(from); const b = node(to);
  return { id: [from, to].sort().join("/"), from, to, width, kind: width >= 8 ? "arterial" : "local",
    points: [{ x: a.x, z: a.z }, { x: b.x, z: b.z }], ...extra };
};
function layout(overrides: { edges?: CityRoadEdgeV1[] } = {}): CityRoadLayoutV1 {
  const edges = overrides.edges ?? [edge("0:0", "100:0"), edge("100:0", "200:0"), edge("100:0", "100:100"),
    edge("100:100", "0:100"), edge("0:100", "0:0"), edge("200:0", "200:60")];
  const ids = [...new Set(edges.flatMap(item => [item.from, item.to]))];
  return { roadNodes: ids.map(node), roadEdges: edges };
}

// 与 scripts/verify-plan-road-rules.mjs 的拾取基线同义，但这次直接消费 SDK 公开面。
test("nearest road target preserves node/edge/lock picking semantics", () => {
  assert.deepEqual(nearestRoadTarget(layout(), 102, 3), { kind: "node", id: "100:0", locked: false });
  assert.deepEqual(nearestRoadTarget(layout(), 50, 1.5), { kind: "edge", id: "0:0/100:0", locked: false });
  assert.equal(nearestRoadTarget(layout(), 50, 50), null);
  const locked = layout({ edges: [edge("0:0", "100:0", 5, { bridge: true, structure: "deck" })] });
  assert.equal(nearestRoadTarget(locked, 50, 0)?.locked, true);
  assert.equal(nearestRoadTarget(locked, 1, 1)?.locked, true);
});
