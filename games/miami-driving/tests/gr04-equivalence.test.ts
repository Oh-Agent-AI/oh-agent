import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { runAll } from "./gr04-harness.ts";
import * as asDrivingSim from "../src/DrivingSimulation.ts";
import * as carDimensions from "../src/carDimensions.ts";
import * as DrivingWorldMod from "../src/DrivingWorld.ts";
import * as CarCameraMod from "../src/CarCamera.ts";
import * as VehicleChaseCameraMod from "../src/VehicleChaseCamera.ts";
import * as DrivingKernelMod from "../src/driving/DrivingKernel.ts";
import * as createKernelMod from "../src/driving/createContinuousDrivingKernel.ts";
import * as DrivingCollisionMod from "../src/driving/DrivingCollision.ts";
import * as solverMod from "../src/driving/DrivingCollisionSolver.ts";
import * as continuousMod from "../src/driving/ContinuousDrivingEnvironment.ts";
import * as surfaceFootprintMod from "../src/driving/surfaceFootprint.ts";
import * as vehicleFootprintMod from "../src/driving/vehicleFootprint.ts";
import * as citySolidsMod from "../src/driving/citySolids.ts";
import * as cameraQueryMod from "../src/driving/cameraCollisionQuery.ts";
import * as collisionIndexMod from "../src/driving/CollisionIndex.ts";
import * as staticSolidContractsMod from "../src/driving/staticSolidContracts.ts";
import * as surface from "@oh-agent/city-game-sdk/surface";

// GR-04 行为等价基线（迁移 SPEC §11）。digest 基线由逐字节副本实测：
// `git show 7be23ce7:apps/agent-city/ui/src/...` 的 21 个原实现文件抽入独立
// scratch 目录（game/ + engine/surface/ 原相对结构），由与本文件逐字节相同的
// `gr04-harness.ts`（tests 与 scratch 各一份）驱动三段固定步轨迹：
//   1. physics：DrivingWorld 合成坡道/障碍环境 + stepDriving，dt=1/60 × 900 tick，
//      每 30 tick 对 12 字段状态做 canonical JSON 采样，30 行 sha256；
//   2. continuous：合成路面（buildSurfaceIndex/buildSurfaceRegions）+ 冻结固体 +
//      ContinuousDrivingEnvironment + createContinuousDrivingKernel，dt=1/60 × 600
//      tick，每 20 tick 采样状态 + motion 记账（blocked/reason/contact/contacts/末端
//      轨迹位姿），30 行 sha256；
//   3. camera：冻结固体净空查询（createCameraCollisionQuery）+ CarCamera 阻尼/收缩/
//      held 判定，dt=1/60 × 600 帧，每 10 帧采样相机位姿/FOV/safety，60 行 sha256。
// 数值或机制单侧漂移会在这里失败；不许以「视觉一致」替代本对比。
const GR04_BASELINE_DIGESTS = Object.freeze({
  physics: "e359688452a3edb90d0d073ecbab5ebbe1562f40f5949b2ab878b1d599985fbe",
  continuous: "e6531123bd096d340dd0e912f3a6539106a0c97396c3f152630b362f64a83d86",
  camera: "bf326693d13f4fce5bdcbee8b77264ec1c5598d46d2de001d1de51d1b229f251",
});

test("GR-04: the package driving kernel reproduces the pre-migration engine digests", () => {
  // 版本钉：纯迁移不得改变任何内核身份常量。
  assert.equal(asDrivingSim.DRIVING_PHYSICS_VERSION, 3);
  assert.equal(asDrivingSim.DRIVING_DT, 1 / 60);
  assert.equal(continuousMod.CONTINUOUS_DRIVING_QUERY_VERSION, 5);
  assert.equal(DrivingCollisionMod.DRIVING_COLLISION_VERSION, 7);
  assert.equal(surface.COLLISION_RULES_VERSION, 2);
  assert.equal(surface.CITY_SOLID_COMPILER_VERSION, 6);
  assert.equal(surface.SURFACE_REGION_RULES_VERSION, 4);
  assert.equal(cameraQueryMod.CAMERA_COLLISION_QUERY_VERSION, 2);

  const m: Record<string, unknown> = {
    ...(asDrivingSim as Record<string, unknown>),
    ...(carDimensions as Record<string, unknown>),
    ...(DrivingWorldMod as Record<string, unknown>),
    ...(CarCameraMod as Record<string, unknown>),
    ...(VehicleChaseCameraMod as Record<string, unknown>),
    ...(DrivingKernelMod as Record<string, unknown>),
    ...(createKernelMod as Record<string, unknown>),
    ...(DrivingCollisionMod as Record<string, unknown>),
    ...(solverMod as Record<string, unknown>),
    ...(continuousMod as Record<string, unknown>),
    ...(surfaceFootprintMod as Record<string, unknown>),
    ...(vehicleFootprintMod as Record<string, unknown>),
    ...(citySolidsMod as Record<string, unknown>),
    ...(cameraQueryMod as Record<string, unknown>),
    ...(collisionIndexMod as Record<string, unknown>),
    ...(staticSolidContractsMod as Record<string, unknown>),
    ...((surface as unknown) as Record<string, unknown>),
  };
  const digests = runAll(m as Parameters<typeof runAll>[0], THREE);
  assert.deepEqual(digests, GR04_BASELINE_DIGESTS,
    "fixed-step trajectory digests must equal the pre-migration engine kernel");
});
