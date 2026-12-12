import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { EntitySnapshotV1 } from "@oh-agent/city-game-sdk";
import type { CodeGameCameraPoseV1, CodeGameSceneLeaseV1 } from "../src/game/codeGameHost/codeGameSession.ts";
import { createThreeCodeGameRender } from "../src/game/codeGameHost/threeRenderPort.ts";
import { GameSdkError } from "@oh-agent/city-game-sdk/protocol";

/**
 * The render port is the only Three-aware piece of the code-game host. Its
 * contract is small but load-bearing: manifest GLBs are preloaded once, each
 * entity gets a clone that shares template geometry, and dispose detaches the
 * group exactly once. A leak here is a ghost object in the City after exit.
 */

const entity = (id: string, position: readonly [number, number, number]): EntitySnapshotV1 =>
  Object.freeze({
    id,
    prefabId: "cube",
    transform: Object.freeze({ position }),
    props: Object.freeze({}),
  });

function createLease(): {
  lease: CodeGameSceneLeaseV1<THREE.Object3D>;
  attached: THREE.Object3D[];
  detached: THREE.Object3D[];
  cameras: CodeGameCameraPoseV1[];
} {
  const attached: THREE.Object3D[] = [];
  const detached: THREE.Object3D[] = [];
  const cameras: CodeGameCameraPoseV1[] = [];
  return {
    attached,
    detached,
    cameras,
    lease: {
      token: Symbol("scene"),
      isCurrent: () => true,
      setFrameHook: () => undefined,
      attach: (objects) => attached.push(...objects),
      detach: (objects) => detached.push(...objects),
      setCamera: (pose) => cameras.push(pose),
      release: () => undefined,
    },
  };
}

/** 逐分量比较（相机内核走三角函数，允许浮点尾差）。 */
const near = (actual: readonly number[], expected: readonly number[], epsilon = 1e-9): void => {
  assert.equal(actual.length, expected.length);
  for (let index = 0; index < expected.length; index += 1) {
    assert.ok(
      Math.abs(actual[index] - expected[index]) <= epsilon,
      `component ${index}: ${actual[index]} is not within ${epsilon} of ${expected[index]}`,
    );
  }
};

const cubeLoader = (loaded: string[]) => async (url: string): Promise<THREE.Object3D> => {
  loaded.push(url);
  const group = new THREE.Group();
  group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  return group;
};

test("declared GLB assets are preloaded and cloned per entity", async () => {
  const { lease, attached, cameras } = createLease();
  const loaded: string[] = [];
  let now = 0;
  const render = await createThreeCodeGameRender(lease, {
    assets: [{ id: "cube", path: "assets/cube.glb", type: "model/glb" }],
    assetBaseUrl: "https://example.test/code-games/",
    loadModel: cubeLoader(loaded),
    nowMs: () => now,
  });
  assert.deepEqual(loaded, ["https://example.test/code-games/assets/cube.glb"]);
  assert.equal(attached.length, 1);
  const group = attached[0] as THREE.Group;

  render.port.spawn(entity("e1", [1, 2, 3]));
  render.port.spawn(entity("e2", [4, 5, 6]));
  const first = group.children[0] as THREE.Group;
  const second = group.children[1] as THREE.Group;
  assert.equal(group.children.length, 2);
  assert.equal(first.position.x, 1);
  assert.equal(second.position.x, 4);
  const firstMesh = first.children[0] as THREE.Mesh;
  const secondMesh = second.children[0] as THREE.Mesh;
  assert.notEqual(firstMesh, secondMesh, "each entity gets its own clone");
  assert.equal(firstMesh.geometry, secondMesh.geometry, "clones share template geometry");

  // 相机由实体的 update 驱动（内核追尾），spawn 不再摆位。
  assert.equal(cameras.length, 0, "spawn does not place the camera; entity updates drive it");
  render.port.update(entity("e1", [1, 2, 3]));
  assert.equal(cameras.length, 1, "the camera follows the first run-owned entity");
  // 内核追尾几何：后方 10 单位（20 m）、上方 7 单位（14 m），航向取自实体姿态（缺省 0）。
  near(cameras[0].position, [-9, 9, 3]);

  now += 100;
  render.port.update(entity("e1", [7, 8, 9]));
  assert.equal(first.position.x, 7);
  assert.equal(cameras.length, 2, "the camera is driven again for the moved entity");
  const chased = cameras[cameras.length - 1].position;
  assert.ok(chased[0] > -9 && chased[0] < -3, `the camera chases the moved entity: ${chased[0]}`);

  render.port.destroy("e1");
  assert.equal(group.children.length, 1);
  render.port.destroy("e1");
  render.port.destroy("missing");
  assert.equal(group.children.length, 1);

  render.dispose();
  assert.equal(group.children.length, 0);
});

test("an entity whose prefab was not declared still renders as a placeholder", async () => {
  const { lease, attached } = createLease();
  const render = await createThreeCodeGameRender(lease, { assets: [], assetBaseUrl: "https://example.test/" });
  const group = attached[0] as THREE.Group;
  render.port.spawn(entity("e1", [0, 0, 0]));
  assert.equal(group.children[0] instanceof THREE.Mesh, true);
  render.dispose();
});

test("a failing GLB load fails the run with game_asset_invalid", async () => {
  const { lease } = createLease();
  await assert.rejects(
    createThreeCodeGameRender(lease, {
      assets: [{ id: "cube", path: "assets/missing.glb", type: "model/glb" }],
      assetBaseUrl: "https://example.test/",
      loadModel: async () => {
        throw new Error("404");
      },
    }),
    (error) => {
      assert.equal(error instanceof GameSdkError, true);
      assert.equal((error as GameSdkError).code, "game_asset_invalid");
      return true;
    },
  );
});

test("dispose detaches exactly once and ignores later calls", async () => {
  const { lease, detached } = createLease();
  const render = await createThreeCodeGameRender(lease, { assets: [], assetBaseUrl: "https://example.test/" });
  render.port.spawn(entity("e1", [0, 0, 0]));

  render.dispose();
  render.dispose();
  assert.equal(detached.length, 1);

  render.port.spawn(entity("e2", [0, 0, 0]));
  assert.equal(detached.length, 1, "a disposed renderer must not create new meshes");
});

test("sealed asset mode never falls back to a workspace URL", async () => {
  const { lease } = createLease();
  const loaded: string[] = [];
  await assert.rejects(createThreeCodeGameRender(lease, {
    assets: [{ id: "cube", path: "assets/cube.glb", type: "model/glb" }],
    assetBaseUrl: "https://example.test/workspace/",
    assetBytes: {},
    loadModel: cubeLoader(loaded),
  }), /sealed asset bytes are missing/);
  assert.deepEqual(loaded, []);
});
