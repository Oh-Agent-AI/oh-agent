import * as THREE from "three";
import { createAircraftModel } from "../engine/assets/createAircraftModel";
import type { FlightSimState, FlightParams } from "./FlightSimulation";
import type { CourseRing } from "./RaceCourse";

const RING_ACTIVE_COLOR = new THREE.Color("#8fe3ff");
const RING_NEAR_COLOR = new THREE.Color("#4d7d99");
const RING_FAR_COLOR = new THREE.Color("#27414f");
const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, value));

export class FlightVisuals {
  /** 飞机本体（随 sim 移动）。 */
  readonly group: THREE.Group;
  /** 场景根（不移动）：环等世界坐标固定对象挂这里，不继承飞机位移。 */
  readonly sceneRoot = new THREE.Group();
  private readonly params: FlightParams;
  private readonly aircraft: ReturnType<typeof createAircraftModel>;
  private readonly flash: THREE.PointLight;
  /** 12 个环共用一个 InstancedMesh（1 次 draw call，§10 绘制预算）。 */
  private ringMesh: THREE.InstancedMesh | null = null;
  private ringData: CourseRing[] = [];
  private ringMatrix = new THREE.Matrix4();
  private ringQuaternion = new THREE.Quaternion();
  private ringAxis = new THREE.Vector3(0, 0, 1);
  private ringNormal = new THREE.Vector3();
  private ringScale = new THREE.Vector3();
  private ringPosition = new THREE.Vector3();

  constructor(params: FlightParams) {
    this.params = params;
    this.aircraft = createAircraftModel(params.planeRadius);
    this.group = this.aircraft.group;
    this.flash = new THREE.PointLight("#ffb257", 0, params.planeRadius * 14, 2);
    this.group.add(this.flash);
  }

  /** 每渲染帧：位置 + 朝向（yaw/pitch/roll 均为视觉量）+ 舵面偏转 + 围巾。 */
  update(sim: FlightSimState, dt: number): void {
    this.group.position.set(sim.x, sim.y, sim.z);
    // 前向 = (cos h, 0, sin h)：three 的 yaw 绕 Y，+X 前向 → rotation.y = -heading。
    // 欧拉顺序必须是 偏航 → 俯仰(局部 Z) → 滚转(局部 X，机头轴)：滚转放在俯仰前面就会绕着歪掉的轴转。
    this.group.rotation.set(0, 0, 0);
    this.group.rotateY(-sim.heading);
    const pitch = Math.atan2(sim.verticalSpeed, Math.max(1e-3, sim.speed)) * 0.6;
    this.group.rotateZ(pitch); // 绕 +Z 正转：+X 机头抬向 +Y
    this.group.rotateX(sim.bank); // +bank：右翼(+Z)下沉

    const bankNorm = clamp(sim.bank / this.params.bankMax, -1, 1);
    const turnNorm = clamp(sim.turnRate / this.params.turnRate, -1, 1);
    const climbNorm = clamp(sim.verticalSpeed / (sim.verticalSpeed >= 0 ? this.params.climbRate : this.params.sinkRate), -1, 1);
    this.aircraft.animate(dt, {
      bankNorm,
      turnNorm,
      climbNorm,
      speedRatio: clamp(sim.speed / this.params.maxSpeed, 0, 1),
      propellerRadiansPerSecond: Math.min(40, 6 + sim.speed),
    });
    if (this.flash.intensity > 0) {
      this.flash.intensity = Math.max(0, this.flash.intensity - dt * 6);
    }
  }

  /** 碰撞温和反馈：短促灯光脉冲（无声、不依赖颜色语义）。 */
  pulseFeedback(): void {
    this.flash.intensity = 5;
  }

  /** 生成/替换路线圆环（一次创建，重试复用；实例化渲染）。
   *  环必须挂在**不动**的 sceneRoot 上——挂在 this.group 上会继承飞机位移
   *  （group.position=飞机位置），环的世界坐标叠加偏移后跟着飞机跑
   *  （2026-10-09 用户实测「环跟着镜头走」）。 */
  setRings(rings: CourseRing[]): void {
    this.clearRings();
    const geometry = new THREE.TorusGeometry(1, 0.07, 8, 40);
    const material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.9 });
    const mesh = new THREE.InstancedMesh(geometry, material, rings.length);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; // 实例包围球不随矩阵更新，禁用裁剪避免整组消失
    this.ringMesh = mesh;
    this.ringData = rings;
    this.sceneRoot.add(mesh);
    this.updateRings(0, 0);
  }

  /** 每帧环状态：已过的隐藏（零缩放）、当前高亮呼吸、其后渐弱（实例颜色）。 */
  updateRings(elapsed: number, targetIndex: number): void {
    const mesh = this.ringMesh;
    if (!mesh) return;
    for (let index = 0; index < this.ringData.length; index += 1) {
      const ring = this.ringData[index];
      const scale = index < targetIndex ? 0 : index === targetIndex ? ring.radius * (1 + Math.sin(elapsed * 4) * 0.04) : ring.radius;
      this.ringNormal.set(ring.nx, ring.ny, ring.nz).normalize();
      this.ringQuaternion.setFromUnitVectors(this.ringAxis, this.ringNormal);
      this.ringScale.setScalar(scale);
      this.ringMatrix.compose(this.ringPosition.set(ring.x, ring.y, ring.z), this.ringQuaternion, this.ringScale);
      mesh.setMatrixAt(index, this.ringMatrix);
      const color = index === targetIndex ? RING_ACTIVE_COLOR : index - targetIndex <= 3 ? RING_NEAR_COLOR : RING_FAR_COLOR;
      mesh.setColorAt(index, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  clearRings(): void {
    if (this.ringMesh) {
      this.ringMesh.removeFromParent();
      this.ringMesh.geometry.dispose();
      (this.ringMesh.material as THREE.Material).dispose();
      this.ringMesh.dispose();
      this.ringMesh = null;
      this.ringData = [];
    }
  }

  dispose(): void {
    this.aircraft.dispose();
    this.sceneRoot.removeFromParent();
    this.clearRings();
    this.flash.dispose();
  }
}
