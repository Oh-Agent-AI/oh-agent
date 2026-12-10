/**
 * W-D：宿主侧的 SDK 相机端口（RUN-02 Closeout P1-6）。
 *
 * SDK 的 `CameraAPIV1` 此前**没有任何宿主实现**（`CameraPortV1` 只在 SDK 内部出现），
 * 正式 Run 里 `context.camera` 缺席，相机靠「跟随第一个生成的实体」隐式决定。
 * 本测试钉住宿主实现的行为：
 *
 *  1. `follow(entityId)` 按**指定实体**摆位（不是第一个 spawn 的）；
 *  2. 跟随选项是**米**（distanceMeters / heightMeters），场景是布局单位；
 *  3. 实体移动后相机跟着更新；
 *  4. `release()` 幂等，且释放后宿主**不再驱动相机**（连隐式跟随也停）；
 *  5. `lookAt` 改注视点但不夺走跟随目标。
 */
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { createThreeCodeGameRender } from "../src/game/codeGameHost/threeRenderPort";
import type { CodeGameCameraPoseV1, CodeGameSceneLeaseV1 } from "../src/game/codeGameHost/codeGameSession";

/** 记录相机位姿的最小场景租约。 */
function fakeLease(poses: CodeGameCameraPoseV1[]): CodeGameSceneLeaseV1<THREE.Object3D> {
  return {
    token: Symbol("lease"),
    isCurrent: () => true,
    setFrameHook: () => {},
    attach: () => {},
    detach: () => {},
    setCamera: (pose: CodeGameCameraPoseV1) => { poses.push(pose); },
    release: () => {},
  } as unknown as CodeGameSceneLeaseV1<THREE.Object3D>;
}

const entity = (id: string, position: readonly number[]) => ({
  id,
  prefabId: "plane",
  transform: { position: position as readonly [number, number, number] },
  props: {},
});

test("the host camera follows the requested entity, not the first spawned one", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
  });
  const camera = render.camera;
  assert.ok(camera, "the render backend must expose the SDK camera port");

  render.port.spawn(entity("gate-0", [0, 0, 0]));
  render.port.spawn(entity("plane", [10, 20, 30]));
  poses.length = 0;

  camera.follow("plane", { mode: "chase", distanceMeters: 20, heightMeters: 14 });

  assert.equal(poses.length, 1);
  // 目标是被请求的实体。
  assert.deepEqual(poses[0].target, [10, 20, 30]);
  // 跟随参数是米，场景是布局单位（1 单位 = 2 米）：20 m = 10 单位，14 m = 7 单位。
  assert.deepEqual(poses[0].position, [20, 27, 40]);
  render.dispose();
});

test("the camera keeps following while the entity moves and stops after release", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
  });
  const camera = render.camera!;
  render.port.spawn(entity("plane", [10, 20, 30]));
  camera.follow("plane", { mode: "chase" });
  poses.length = 0;

  render.port.update(entity("plane", [10, 21, 30]));
  assert.equal(poses.length, 1, "the camera follows the entity's new position");
  assert.deepEqual(poses[0].target, [10, 21, 30]);

  // release 是幂等的，且释放后宿主不再驱动相机。
  camera.release();
  camera.release();
  poses.length = 0;
  render.port.update(entity("plane", [10, 22, 30]));
  assert.equal(poses.length, 0, "a released camera is not driven any more");
  render.dispose();
});

test("lookAt moves the look-at point without taking the follow target away", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
  });
  const camera = render.camera!;
  render.port.spawn(entity("plane", [10, 20, 30]));
  camera.follow("plane", { mode: "chase" });
  poses.length = 0;

  camera.lookAt({ entityId: "plane", offset: [0, 5, 0] });

  assert.equal(poses.length, 1);
  assert.deepEqual(poses[0].target, [10, 25, 30]);
  render.dispose();
});
