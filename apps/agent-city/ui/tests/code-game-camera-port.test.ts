/**
 * W-D：宿主侧的 SDK 相机端口（RUN-02 Closeout P1-6）。
 *
 * SDK 的 `CameraAPIV1` 此前**没有任何宿主实现**（`CameraPortV1` 只在 SDK 内部出现），
 * 正式 Run 里 `context.camera` 缺席，相机靠「跟随第一个生成的实体」隐式决定。
 * 本测试钉住宿主实现的行为：
 *
 *  1. **航向来自实体**：相机摆在实体的哪一侧由实体的姿态决定（局部 +X 为前向轴），
 *     姿态缺省是**显式缺省**（heading = 0，相机在 −X 侧），不是静默忽略；
 *  2. 跟随选项是**米**（distanceMeters / heightMeters），场景是布局单位；
 *  3. `damping` 真的映射到内核阻尼（缺省=内核缺省，0=立即到位）；
 *  4. `mode` 只实现 "chase"，其余**显式拒绝**（`game_world_capability_missing`）；
 *  5. `collisionAvoidance` 要么真扫掠、要么显式拒绝，没有静默降级；
 *  6. `release()` 幂等；释放后宿主**不再驱动相机**（连隐式跟随也停），
 *     但 release **不是永久的**——之后再次 `follow()` 能重新拿到相机；
 *  7. `lookAt` 的边界语义：米制偏移、只给偏移时是**世界绝对点**、
 *     未知实体与释放后调用都**显式报错**、且**不夺走**跟随目标；
 *  8. 净空扫掠**持续无法认证**时，超过阈值的 hold 降级为**未认证跟随**
 *     （真机回归 2026-12-11：正式 Run 窗口里扫掠整场无法认证，相机冻在
 *     锚点而飞机飞出画——fail-closed 是为瞬态遮挡设计的，不是为永久失效）；
 *     显式 `collisionAvoidance: true` 例外，保持 hold 不降级。
 */
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { GameSdkError } from "@oh-agent/city-game-sdk/protocol";
import { createThreeCodeGameRender, MAX_CAMERA_SWEEP_HOLDS } from "../src/game/codeGameHost/threeRenderPort";
import type { CodeGameCameraPoseV1, CodeGameSceneLeaseV1 } from "../src/game/codeGameHost/codeGameSession";
import type { CameraClearanceQuery, CameraClearanceResult } from "@oh-agent/city-game-sdk/surface";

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

const entity = (id: string, position: readonly number[], rotation?: readonly number[]) => ({
  id,
  prefabId: "plane",
  transform: {
    position: position as readonly [number, number, number],
    ...(rotation ? { rotation: rotation as readonly [number, number, number] } : {}),
  },
  props: {},
});

/** 逐分量比较（内核算的是三角函数，允许浮点尾差）。 */
const near = (actual: readonly number[], expected: readonly number[], epsilon = 1e-9): void => {
  assert.equal(actual.length, expected.length, `length: ${actual.length} vs ${expected.length}`);
  for (let index = 0; index < expected.length; index += 1) {
    assert.ok(
      Math.abs(actual[index] - expected[index]) <= epsilon,
      `component ${index}: ${actual[index]} is not within ${epsilon} of ${expected[index]}`,
    );
  }
};

/** 可推进的单调时钟（测试替身，不读墙钟）。 */
function fakeClock(): { now: () => number; advance: (ms: number) => void } {
  let time = 0;
  return { now: () => time, advance: (ms: number) => { time += ms; } };
}

const isCode = (code: string) => (error: unknown): boolean =>
  error instanceof GameSdkError && error.code === code;

test("the chase heading comes from the entity rotation, and a missing rotation is an explicit default", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const clock = fakeClock();
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
    nowMs: clock.now,
  });
  const camera = render.camera!;
  render.port.spawn(entity("plane", [10, 20, 30]));

  // 姿态缺省 → heading = 0（显式缺省）：相机停在实体的 −X 侧。
  camera.follow("plane", { mode: "chase", distanceMeters: 20, heightMeters: 14, damping: 0 });
  render.port.update(entity("plane", [10, 20, 30]));
  assert.equal(poses.length, 1);
  near(poses[0].position, [0, 27, 30]);

  // 偏航 90°：模型的局部 +X 指向 −Z，相机跟到实体后方（+Z）。
  poses.length = 0;
  clock.advance(100);
  render.port.update(entity("plane", [10, 20, 30], [0, Math.PI / 2, 0]));
  assert.equal(poses.length, 1);
  near(poses[0].position, [10, 27, 40]);
  render.dispose();
});

test("the follow options are metres while the scene is layout units", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const clock = fakeClock();
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
    nowMs: clock.now,
  });
  render.port.spawn(entity("plane", [10, 20, 30]));

  // 40 m = 20 单位，8 m = 4 单位（1 单位 = 2 米）。
  render.camera!.follow("plane", { mode: "chase", distanceMeters: 40, heightMeters: 8, damping: 0 });
  render.port.update(entity("plane", [10, 20, 30]));
  near(poses[0].position, [-10, 24, 30]);
  render.dispose();
});

test("damping maps onto the kernel: undefined keeps the kernel default, 0 snaps", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const clock = fakeClock();
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
    nowMs: clock.now,
  });
  const camera = render.camera!;
  render.port.spawn(entity("plane", [10, 20, 30]));

  // 缺省阻尼：内核缺省 4.2（1/s）→ 一步只走完 1 - exp(-4.2 * 0.1) 的路程。
  camera.follow("plane", { mode: "chase" });
  render.port.update(entity("plane", [10, 20, 30]));
  near(poses[0].position, [0, 27, 30]);

  poses.length = 0;
  clock.advance(100);
  render.port.update(entity("plane", [30, 20, 30]));
  near(poses[0].position, [20 * (1 - Math.exp(-4.2 * 0.1)), 27, 30], 1e-6);

  // damping = 0 → 立即到位（内核阻尼 1000）。
  poses.length = 0;
  camera.follow("plane", { mode: "chase", damping: 0 });
  render.port.update(entity("plane", [30, 20, 30]));
  clock.advance(100);
  render.port.update(entity("plane", [30, 20, 30]));
  near(poses[0].position, [20, 27, 30], 1e-6);
  render.dispose();
});

test("follow modes other than chase are rejected explicitly", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
  });
  const camera = render.camera!;
  // 第一个生成的实体触发隐式兜底跟随（内核同一条路径）。
  render.port.spawn(entity("gate", [0, 0, 0]));
  render.port.spawn(entity("plane", [10, 20, 30]));

  assert.throws(() => camera.follow("plane", { mode: "orbit" }), isCode("game_world_capability_missing"));
  assert.throws(() => camera.follow("plane", { mode: "first-person" }), isCode("game_world_capability_missing"));

  // 被拒绝的请求没有把跟随目标换成 "plane"：相机仍然跟着隐式兜底的 "gate"。
  poses.length = 0;
  render.port.update(entity("plane", [10, 20, 30]));
  assert.equal(poses.length, 0, "a rejected follow request must not silently take over the follow target");
  render.dispose();
});

test("collisionAvoidance either sweeps against the injected query or is rejected", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const clock = fakeClock();
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
    nowMs: clock.now,
  });
  const camera = render.camera!;
  render.port.spawn(entity("plane", [10, 20, 30]));

  // 没有认证过的净空查询时，true 是能力缺口，不得静默降级。
  assert.throws(
    () => camera.follow("plane", { mode: "chase", collisionAvoidance: true }),
    isCode("game_world_capability_missing"),
  );

  let calls = 0;
  const query: CameraClearanceQuery = () => {
    calls += 1;
    return Object.freeze({ status: "clear" as const });
  };
  render.setCameraClearance?.(query);

  // undefined + 有查询 → 真的扫掠。
  calls = 0;
  camera.follow("plane", { mode: "chase", collisionAvoidance: undefined });
  render.port.update(entity("plane", [10, 20, 30]));
  assert.ok(calls > 0, "the injected clearance query must be used");

  // false → 明确不跑净空扫掠。
  calls = 0;
  camera.follow("plane", { mode: "chase", collisionAvoidance: false });
  render.port.update(entity("plane", [10, 20, 30]));
  assert.equal(calls, 0, "collisionAvoidance: false must not sweep");
  render.dispose();
});

test("a blocked clearance sweep holds the last certified camera position", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const clock = fakeClock();
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
    nowMs: clock.now,
  });
  render.port.spawn(entity("plane", [10, 20, 30]));
  render.setCameraClearance?.(() => Object.freeze({ status: "blocked" as const, safeFraction: 0 }));

  render.camera!.follow("plane", { mode: "chase", collisionAvoidance: true, damping: 0 });
  render.port.update(entity("plane", [10, 20, 30]));
  near(poses[0].position, [0, 27, 30]);

  // 实体跑远了，但净空始终被挡 → 相机保持上一次已认证的位姿。
  poses.length = 0;
  clock.advance(100);
  render.port.update(entity("plane", [30, 20, 30]));
  near(poses[0].position, [0, 27, 30]);
  render.dispose();
});

test("release is idempotent, stops the host from driving the camera, and is not permanent", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const clock = fakeClock();
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
    nowMs: clock.now,
  });
  const camera = render.camera!;
  render.port.spawn(entity("plane", [10, 20, 30]));
  camera.follow("plane", { mode: "chase", damping: 0 });
  render.port.update(entity("plane", [10, 20, 30]));
  assert.equal(poses.length, 1);

  camera.release();
  camera.release();
  poses.length = 0;
  render.port.update(entity("plane", [10, 21, 30]));
  assert.equal(poses.length, 0, "a released camera is not driven any more");

  // 释放后调用 lookAt 是无效参数。
  assert.throws(() => camera.lookAt({ entityId: "plane" }), isCode("game_argument_invalid"));

  // 但 release 不是永久的：再次 follow 能重新拿到相机。
  camera.follow("plane", { mode: "chase", damping: 0 });
  clock.advance(100);
  render.port.update(entity("plane", [10, 21, 30]));
  assert.equal(poses.length, 1);
  near(poses[0].position, [0, 28, 30]);
  render.dispose();
});

test("lookAt keeps the follow target and never folds an offset-only target to the origin", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const clock = fakeClock();
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
    nowMs: clock.now,
  });
  const camera = render.camera!;
  render.port.spawn(entity("plane", [10, 20, 30]));
  camera.follow("plane", { mode: "chase", damping: 0 });
  render.port.update(entity("plane", [10, 20, 30]));

  // 实体 + 偏移：偏移是米（10 m = 5 单位），落在实体位置之上。
  poses.length = 0;
  camera.lookAt({ entityId: "plane", offset: [0, 10, 0] });
  assert.equal(poses.length, 1);
  near(poses[0].target, [10, 25, 30]);
  near(poses[0].position, [0, 27, 30], 1e-6);

  // 只给偏移：世界绝对点（100 m = 50 单位），绝不归零。
  poses.length = 0;
  camera.lookAt({ offset: [100, 0, 0] });
  assert.equal(poses.length, 1);
  near(poses[0].target, [50, 0, 0]);

  // 未知实体 → 显式报错，不静默回退。
  assert.throws(() => camera.lookAt({ entityId: "nope" }), isCode("game_entity_unknown"));

  // 注视覆盖不夺走跟随目标：实体继续带动相机，注视点保持不变。
  poses.length = 0;
  clock.advance(100);
  render.port.update(entity("plane", [10, 30, 30]));
  assert.equal(poses.length, 1);
  near(poses[0].position, [0, 37, 30], 1e-6);
  near(poses[0].target, [50, 0, 0]);

  // 下一次 follow() 清掉注视覆盖：目标回到内核的前视方向（position + forward * 10）。
  poses.length = 0;
  camera.follow("plane", { mode: "chase", damping: 0 });
  clock.advance(100);
  render.port.update(entity("plane", [10, 30, 30]));
  assert.equal(poses.length, 1);
  const position = poses[0].position;
  const look = [15, 30, 30]; // 实体 + lookAhead（baseBack * 0.5 = 5 单位）
  const delta = [look[0] - position[0], look[1] - position[1], look[2] - position[2]];
  const length = Math.hypot(delta[0], delta[1], delta[2]);
  near(poses[0].target, [
    position[0] + delta[0] / length * 10,
    position[1] + delta[1] / length * 10,
    position[2] + delta[2] / length * 10,
  ], 1e-6);
  render.dispose();
});

/** 战术俯视(RUN-04 W4-P2/D4-04):固定俯视位,视图以米表达;棋盘是静态的,
 *  实体更新不再驱动相机;follow() 把相机拿回去;release() 归还宿主。 */
test("setTactical frames the centre once, entity updates never move it, and follow takes the camera back", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
  });
  render.port.spawn(entity("plane", [10, 20, 30]));
  // 中心 (20,0,0) 米 = 布局 (10,0,0);半径 30 米 = 15 单位;高度 = 2×15 = 30;
  // 后撤 = 30 / tan(0.9)(缺省俯角 0.9 rad),不超过 6×高度的上限。
  render.camera!.setTactical({ centerMeters: [20, 0, 0], radiusMeters: 30 });
  assert.equal(poses.length, 1);
  const back = 30 / Math.tan(0.9);
  near(poses[0].position, [10, 30, back], 1e-6);
  near(poses[0].target, [10, 0, 0], 1e-6);

  // 棋盘是静态的:实体更新不再驱动战术相机(对比追尾:每帧发布新位姿)。
  render.port.update(entity("plane", [40, 20, 30]));
  assert.equal(poses.length, 1);

  // follow() 把相机拿回去:战术视图清除,追尾几何恢复。
  render.camera!.follow("plane", { mode: "chase", damping: 0 });
  render.port.update(entity("plane", [40, 20, 30]));
  assert.equal(poses.length, 2);
  near(poses[1].position, [30, 27, 30], 1e-6);

  // release() 归还宿主后,实体更新不发布位姿。
  render.camera!.release();
  poses.length = 0;
  render.port.update(entity("plane", [40, 20, 30]));
  assert.equal(poses.length, 0);
  render.dispose();
});

test("the implicit fallback follows the first spawned entity through the same kernel", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
  });
  render.port.spawn(entity("plane", [10, 20, 30]));
  render.port.update(entity("plane", [10, 20, 30]));
  assert.equal(poses.length, 1);
  // 内核追尾几何（后方 10 单位、上方 7 单位），不是旧的固定世界对角线偏移。
  near(poses[0].position, [0, 27, 30]);

  // release 之后连隐式兜底跟随也停。
  render.camera!.release();
  poses.length = 0;
  render.port.spawn(entity("gate", [0, 0, 0]));
  render.port.update(entity("gate", [0, 0, 0]));
  assert.equal(poses.length, 0);
  render.dispose();
});

/** 真机回归 2026-12-11：正式 Run 窗口里净空查询整场无法认证，内核每帧 hold，
 * 相机冻在锚点而飞机飞出画。阈值内的 hold 是 fail-closed 的正确行为；越过
 * MAX_CAMERA_SWEEP_HOLDS 后端口必须放弃「已认证」声明、降级为未认证跟随，
 * 让相机重新动起来——绝不冒充已认证，也绝不冻死。 */
test("a sweep that never certifies degrades to uncertified follow instead of freezing forever", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const clock = fakeClock();
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
    nowMs: clock.now,
  });
  render.setCameraClearance?.((): CameraClearanceResult => Object.freeze({ status: "unresolved" as const }));
  render.port.spawn(entity("plane", [10, 20, 30]));
  render.camera!.follow("plane", { mode: "chase", damping: 0 });
  render.port.update(entity("plane", [10, 20, 30]));
  assert.equal(poses.length, 1);
  const frozen = poses[0].position;

  // 阈值内（hold 计数 1..MAX-1）：保持已认证位姿——瞬态遮挡的 fail-closed 照旧。
  for (let index = 1; index < MAX_CAMERA_SWEEP_HOLDS; index += 1) {
    clock.advance(16);
    render.port.update(entity("plane", [10 + index, 20, 30]));
  }
  assert.equal(poses.length, MAX_CAMERA_SWEEP_HOLDS);
  near(poses[poses.length - 1].position, frozen, 1e-9);

  // 越过阈值：扫掠被弃用，相机恢复追赶（与无查询的 preview 同一契约：未认证运动，
  // 从不冒充 clear）。
  for (let index = 0; index < 30; index += 1) {
    clock.advance(16);
    render.port.update(entity("plane", [10 + MAX_CAMERA_SWEEP_HOLDS + index, 20, 30]));
  }
  assert.ok(poses.length > MAX_CAMERA_SWEEP_HOLDS + 5, "the degraded camera keeps publishing poses");
  const last = poses[poses.length - 1].position;
  assert.ok(Math.abs(last[0] - frozen[0]) > 1, `the camera moved off the frozen anchor: ${last}`);
  render.dispose();
});

/** 显式 `collisionAvoidance: true` 是游戏点名要的认证：扫掠无法认证时保持 hold
 * （响亮的能力缺口），绝不静默降级为未认证跟随。 */
test("an explicit collisionAvoidance demand keeps holding rather than degrading", async () => {
  const poses: CodeGameCameraPoseV1[] = [];
  const clock = fakeClock();
  const render = await createThreeCodeGameRender(fakeLease(poses), {
    assets: [],
    assetBaseUrl: "http://localhost/",
    nowMs: clock.now,
  });
  render.setCameraClearance?.((): CameraClearanceResult => Object.freeze({ status: "unresolved" as const }));
  render.port.spawn(entity("plane", [10, 20, 30]));
  render.camera!.follow("plane", { mode: "chase", damping: 0, collisionAvoidance: true });
  render.port.update(entity("plane", [10, 20, 30]));
  const frozen = poses[0].position;

  for (let index = 0; index < MAX_CAMERA_SWEEP_HOLDS + 60; index += 1) {
    clock.advance(16);
    render.port.update(entity("plane", [10 + index, 20, 30]));
  }
  assert.equal(poses.length, MAX_CAMERA_SWEEP_HOLDS + 61);
  for (const pose of poses) near(pose.position, frozen, 1e-9);
  render.dispose();
});
