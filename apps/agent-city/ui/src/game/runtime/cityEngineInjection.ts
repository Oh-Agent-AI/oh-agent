/**
 * PR-03（迁移 SPEC §6.1/§10）：引擎反向依赖剪断的注入装配。
 *
 * CityEngine 不再 import 相机实现（CarCamera/FlightCameraControls）、驾驶物理参数
 * （DRIVING_PARAMS/CAR_DIMENSIONS）、载具支撑语义（footprintSupport）与游戏视觉
 * （CarVisuals/FlightVisuals/flightParamsFor）；它们由宿主构造点经
 * `CityEngineOptions` 的三个 port 注入。本模块是 game 侧的统一装配：行为数值与
 * 剪断前逐位一致（极速 13、半高 0.575、汽车相机阻尼、停靠缩放等），只是来源从
 * 引擎 import 改为这里的显式注入。
 */
import * as THREE from "three";
import { CarCamera } from "../CarCamera";
import { FlightCameraControls } from "../FlightCameraControls";
import { CarVisuals } from "../CarVisuals";
import { FlightVisuals } from "../FlightVisuals";
import { flightParamsFor } from "../FlightSimulation";
import { DRIVING_PARAMS } from "../DrivingSimulation";
import { CAR_DIMENSIONS } from "../carDimensions";
import { footprintSupport } from "../driving/surfaceFootprint";
import type { DrivingCameraFactoryContext, DrivingCameraInjection, DrivingStreetLightChannel, GroundSupportProbe, ParkedVehiclePort } from "../../engine/gamePort";
import { createMiamiStreetLights } from "@oh-agent/miami-driving/StreetLights";
import { VISUAL_BOOST } from "../../engine/worldScale";

const PARKED_CAR_SCALE = VISUAL_BOOST.parkedCar;
const PARKED_PLANE_SCALE = VISUAL_BOOST.parkedPlane;

/** 一辆停着的车：车头朝局部 +z（地标场地的「朝街」方向），城区配色。 */
function parkedCar(districtId: string, color: string, disposables: Array<{ dispose: () => void }>): THREE.Group {
  const group = new THREE.Group();
  group.name = `city-playable-car:${districtId}`;
  const car = new CarVisuals(color);
  car.update({ x: 0, y: 0, z: 0, heading: Math.PI / 2, pitch: 0, roll: 0, steering: 0, distance: 0, braking: false, reversing: false });
  car.root.scale.setScalar(PARKED_CAR_SCALE);
  car.root.traverse((node) => { if ((node as THREE.Mesh).isMesh) { node.castShadow = true; node.receiveShadow = true; } });
  group.add(car.root);
  disposables.push({ dispose: () => car.dispose() });
  return group;
}

/** 一架停在机坪上的飞机：机头朝局部 +x（与跑道平行），机轮落在 group 原点的高度上。diagonal = 城区对角线（与飞行游戏同一份尺度）。 */
function parkedPlane(diagonal: number, disposables: Array<{ dispose: () => void }>): THREE.Group {
  const group = new THREE.Group();
  group.name = "city-playable-plane";
  const plane = new FlightVisuals(flightParamsFor(diagonal));
  plane.group.traverse((node) => {
    if ((node as THREE.Light).isLight) node.visible = false;
    if ((node as THREE.Mesh).isMesh) { node.castShadow = true; node.receiveShadow = true; }
  });
  plane.group.scale.setScalar(PARKED_PLANE_SCALE);
  plane.group.updateMatrixWorld(true);
  const bottom = new THREE.Box3().setFromObject(plane.group).min.y;
  plane.group.position.y = Number.isFinite(bottom) ? -bottom : 0;
  group.add(plane.group);
  disposables.push({ dispose: () => plane.dispose() });
  return group;
}

export const CITY_PARKED_VEHICLES: ParkedVehiclePort = Object.freeze({
  car: parkedCar,
  plane: parkedPlane,
});

/** 驾驶追逐相机：汽车参数标定（VehicleChaseCamera 内核阻尼 15/20，zoom 0.5–3.0），
 *  环绕/缩放由 FlightCameraControls 驱动；数值与剪断前 CityEngine 内联构造逐位一致。 */
export const CITY_DRIVING_CAMERA: DrivingCameraInjection = Object.freeze({
  tuning: Object.freeze({ maxSpeed: DRIVING_PARAMS.maxForward, sweepLift: CAR_DIMENSIONS.height / 2 }),
  create({ scratch, reducedMotion, canvas, isActive }: DrivingCameraFactoryContext) {
    const camera = new CarCamera(scratch, reducedMotion);
    const controls = canvas ? new FlightCameraControls({ canvas, camera: () => camera, isActive }) : null;
    return { camera, controls };
  },
});

/** 地面接触检查：全车支撑判定沿用驾驶的默认脚印与参数（DRIVING_FOOTPRINT/DEFAULT_FOOTPRINT_PARAMS）。 */
export const CITY_GROUND_SUPPORT: GroundSupportProbe = (regions, input, regionId) => footprintSupport(regions, input, regionId);

/** N5 解析街灯通道：蝙蝠翼光度学形状、钠灯 warm-up 曲线、GLSL 求值块、最近灯选取与
 *  贴纸交叉淡化全部随 games/miami-driving 包（PR-08 streetLights 随包，PR-07 登记的
 *  偏差项）；引擎消费方（roadSurface/terrain/nightLighting/cityParts）只认
 *  DrivingStreetLightChannel 接口，强度 N4 锚点由引擎随帧注入，不随包漂移。 */
export const CITY_STREET_LIGHTS: DrivingStreetLightChannel = Object.freeze(createMiamiStreetLights());

/** CityEngine 构造点的统一注入包（CityApp / CityViewport / RemoteCityScene / film.worker）。 */
export const CITY_ENGINE_PORTS = Object.freeze({
  drivingCamera: CITY_DRIVING_CAMERA,
  groundSupport: CITY_GROUND_SUPPORT,
  parkedVehicles: CITY_PARKED_VEHICLES,
  streetLights: CITY_STREET_LIGHTS,
});
