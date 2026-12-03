/**
 * 开车模式解析街灯（CITY_NIGHT_LIGHTING_SPEC N5）：仅游戏相机（cameraOwner === "game"）激活。
 * 普通模式 / 飞行模式 / 导片 worker 的 uCarLampCount 恒为 0，所有受光材质的注入块早退，行为不变。
 *
 * PR-08 随包（迁移 SPEC §3.3 #7，PR-07 登记的诚实偏差项）：蝙蝠翼光度学形状、钠灯 warm-up
 * 曲线、GLSL 求值块、最近灯选取与贴纸交叉淡化全部是 Miami 车灯语义，自引擎
 * engine/render/drivingStreetLights 逐字节迁入本包（three 允许）。引擎侧收敛为通用注入
 * 通道 port（engine/gamePort 的 DrivingStreetLightChannel）：引擎消费方
 * （roadSurfaceSystem/terrainSystem/nightLighting/cityParts）只调接口，宿主
 * （game/runtime/cityEngineInjection 的 CITY_ENGINE_PORTS.streetLights）注入本实现——
 * 注入方向只能是 宿主→包→接口回填，引擎不 import games、本包不 import apps。
 *
 * 唯一留引擎的是 N4 预算锚点（analyticCd 与 warm-up 端点）：解析光的 cd 标定锚是被它在
 * 交叉带里替换掉的贴纸光斑（贴纸预算在引擎 LIGHT_BUDGET.street 单源），随 update() 每帧
 * 经 StreetLampBudget 注入，本包不自备强度，避免与贴纸光斑漂移。
 *
 * 架构沿 night-street（MIT，github.com/StarKnightt/night-street）的「解析式光源」：灯不是
 * THREE.Light 对象，而是 uniform 数组里的数据（位置+坎德拉 / 发射轴+横路压缩 / 色度），
 * 由每个真正受光的材质在自己的 shader 里解析求值，加进 reflectedLight.directDiffuse——
 * 与 three 自身光照管线同构，天然吃材质反照率与法线，并与其他光照正确相加。
 *
 * 光度学分布是路灯的「蝙蝠翼」：平坦路面要均匀照度，强度须 ∝ 1/cos³（nadir 角）——
 * 余弦幂是收窄函数（灯下最亮、四周单调衰掉），恰好是贴纸圆片的病根；真反光器把光
 * 往远处扔，相邻光池才会搭接。横路方向用压缩因子 k 收紧（光投向车道而不是两侧），
 * 截止角之外 smoothstep 归零（光不进窗户、不照亮灯碗上方）。立方先取下限再倒数：
 * 截止区零乘无穷 = 沿路缘每帧一个黑 NaN 碎片（night-street 实测踩过）。
 *
 * 交叉淡化：解析光在 FADE_NEAR..FADE_FAR 带内随「相机到灯」的距离淡出，nightLighting 的
 * 贴纸光斑在同一距离带上淡入（vPoolWorld 片元距离），两边互补——总量近似守恒，无双重
 * 照亮；被换出 16 盏名单的灯在带外权重已为 0，无切换爆闪。
 *
 * 每盏灯的 warm-up 进度由灯位种子确定性哈希，同一盏灯每帧同色，灯与灯之间按钠灯启辉
 * 曲线错开（颜色先于亮度稳定）。
 */
import * as THREE from "three";

/** 每帧参与求值的灯数（相机最近者）。30m 间距双侧交错 ≈ 每 15m 一盏，16 盏覆盖前方两三百米。 */
export const CAR_LAMP_COUNT_MAX = 16;
/** 交叉淡化带（米）：解析光在此带内淡出、贴纸光斑淡入。两端常量同时注入两处 shader，必须同步。 */
export const CAR_LAMP_FADE_NEAR = 40;
export const CAR_LAMP_FADE_FAR = 70;

/* 蝙蝠翼形状参数（光度学形状，不是强度——强度走预算 analyticCd）：
 * k 横路压缩；峰值上限（倍天底）；截止的余弦带。取自 night-street 标定的半截止光学。 */
const LAMP_CROSS = 2.2;
const LAMP_PEAK = 2.4;
const LAMP_CUT0 = 0.18;
const LAMP_CUT1 = 0.32;

/** 引擎 nightLighting 的 StreetLampPlan 交给本通道的结构子集（灯位纯函数表仍由引擎单源）。 */
export type StreetLampFeed = Readonly<{
  x: number; z: number;
  /** 灯头光学中心。 */
  hx: number; hy: number; hz: number;
  /** 路面法向（发射轴朝 −n 下倾）。 */
  nx: number; nz: number;
  /** warm-up 确定性哈希种子。 */
  seed: number;
  /** 道路等级（lampTier）：亮度同乘。 */
  tier: number;
}>;

/** N4 预算锚点（引擎 LIGHT_BUDGET.street 单源，经通道 update 注入；本包不自备强度）。 */
export type StreetLampBudget = Readonly<{
  /** tier-1 灯的天底坎德拉（场景单位）。 */
  analyticCd: number;
  /** 钠灯启辉 warm-up 色度端点（峰值通道归一）：起辉暗红粉 → 工作橙。 */
  warmStrike: readonly [number, number, number];
  warmWorking: readonly [number, number, number];
  /** 每盏灯 warm-up 进度的下限：夜里没有全黑灯，但也不盏盏全亮。 */
  warmthFloor: number;
}>;

/* 模块级共享 uniform（night-street 的单例模式）：一份灯位数据，所有受光材质看同一组对象。 */
const ptP: THREE.Vector4[] = [];   // xyz 灯头光学中心，w = cd × night × fade × warm-up
const ptD: THREE.Vector4[] = [];   // xyz 发射轴（向下、朝路心），w = 横路压缩因子
const ptC: THREE.Vector3[] = [];   // 色度（峰值通道 1）
for (let i = 0; i < CAR_LAMP_COUNT_MAX; i++) {
  ptP.push(new THREE.Vector4(0, -1000, 0, 0));
  ptD.push(new THREE.Vector4(0, -1, 0, LAMP_CROSS));
  ptC.push(new THREE.Vector3(1, 1, 1));
}
const lampCount = { value: 0 };
const poolFadeCenter = { value: new THREE.Vector3(0, 0, 0) };
const poolFadeOn = { value: 0 };

/** 受光材质 onBeforeCompile 里合并这份 uniforms（同一对象引用，更新一处全体可见）。 */
export function carStreetLightUniforms(): Record<string, { value: unknown }> {
  return {
    uCarLampP: { value: ptP },
    uCarLampD: { value: ptD },
    uCarLampC: { value: ptC },
    uCarLampCount: lampCount,
  };
}

/** 贴纸光斑淡化 uniforms（nightLighting 的 pools 材质用，与本模块的解析淡入互补）。 */
export function carPoolFadeUniforms(): Record<string, { value: unknown }> {
  return { uPoolFadeCenter: poolFadeCenter, uPoolFadeOn: poolFadeOn };
}

/** 片元声明 + 求值函数：注入受光材质 fragment 的 <common> 之后。 */
export const CAR_STREET_LIGHT_GLSL = /* glsl */ `
#define CAR_LAMP_MAX ${CAR_LAMP_COUNT_MAX}
uniform vec4 uCarLampP[CAR_LAMP_MAX];
uniform vec4 uCarLampD[CAR_LAMP_MAX];
uniform vec3 uCarLampC[CAR_LAMP_MAX];
uniform float uCarLampCount;

vec3 carStreetLight(vec3 P, vec3 N){
  vec3 E = vec3(0.0);
  int count = int(uCarLampCount + 0.5);
  for (int i = 0; i < CAR_LAMP_MAX; i++){
    if (i >= count) break;
    vec3 d = uCarLampP[i].xyz - P;
    // 平方反比在 200mm 处下限：灯具几何内部是奇点，唯一会触发的地方是灯杆自己脚下。
    float d2 = max(dot(d, d), 0.04);
    // 单比较距离剔除：w 已含 night 与 fade，零贡献的灯一次比较就走。
    if (uCarLampP[i].w * ${LAMP_PEAK.toFixed(2)} < 0.001 * d2) continue;
    vec3 L = d * inversesqrt(d2);
    float ndl = max(dot(N, L), 0.0);
    if (ndl <= 0.0) continue;
    vec3 A = uCarLampD[i].xyz;
    float ax = max(-dot(L, A), 0.0);
    // T：光源→受光点方向去掉轴向分量后的横向部分（A 近竖直 ⇒ T 近水平）。
    vec3 T = (-L) - ax * A;
    // 臂指向路心的水平方向 Ah：横路 = T 在 Ah 上的分量，沿路 = 其垂直分量。
    vec3 Ah = normalize(vec3(A.x, 0.0, A.z));
    float ts = dot(T, vec3(-Ah.z, 0.0, Ah.x));
    float tc = dot(T, Ah);
    // 压缩后的等效天底余弦：横路分量按 k 放大，光池沿路拉长、横路收紧。
    float cs = ax * inversesqrt(ax * ax + ts * ts + uCarLampD[i].w * uCarLampD[i].w * tc * tc + 1e-9);
    // 蝙蝠翼 1/cs^3 封顶 + 截止带；立方先取下限，截止区的 0×∞ 是 NaN。
    float lobe = min(1.0 / max(cs * cs * cs, 1.0 / ${LAMP_PEAK.toFixed(2)}), ${LAMP_PEAK.toFixed(2)})
               * smoothstep(${LAMP_CUT0.toFixed(3)}, ${LAMP_CUT1.toFixed(3)}, cs);
    E += uCarLampC[i].rgb * (uCarLampP[i].w * lobe * ndl / d2);
  }
  return E;
}
`;

/** 求值注入块：挂在 <lights_fragment_end> 之后（Lambert/Standard 通吃，BRDF_Lambert 两边都有）。 */
export function carLampsAdd(worldPos: string, worldNormal: string): string {
  return /* glsl */ `
{
  if (uCarLampCount > 0.5) {
    vec3 carLampE = carStreetLight(${worldPos}, normalize(${worldNormal}));
    reflectedLight.directDiffuse += carLampE * BRDF_Lambert(diffuseColor.rgb);
  }
}`;
}

/** 灯位种子 → 钠灯 warm-up 进度 [warmthFloor, 1]。确定性哈希：同一盏灯每帧同一颜色，
 * 不随帧闪；两盏灯的进度错开靠 seed（灯位坐标拼接）而不是随机数。 */
export function lampWarmth(seed: number, warmthFloor: number): number {
  const h = Math.sin(seed * 12.9898) * 43758.5453;
  const f = h - Math.floor(h);
  return warmthFloor + (1 - warmthFloor) * f;
}

/** warm-up → 输出比例：w^0.55 强凹（真实钠灯 1 分钟到半输出），半热灯不留光池空洞。 */
export function lampWarmOutput(w: number): number {
  return Math.pow(Math.min(1, Math.max(0, w)), 0.55);
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * Math.min(1, Math.max(0, t));

/** warm-up → 发光色度：w^0.75 插值（颜色先于亮度稳定——刚亮灯的街，读出的是灯与灯
 * 颜色不一致，而不是明暗不一致）。峰值通道归一，乘 analyticCd 得各通道坎德拉。 */
export function lampWarmChroma(w: number, warmStrike: readonly [number, number, number], warmWorking: readonly [number, number, number]): [number, number, number] {
  const t = Math.pow(Math.min(1, Math.max(0, w)), 0.75);
  return [lerp(warmStrike[0], warmWorking[0], t), lerp(warmStrike[1], warmWorking[1], t), lerp(warmStrike[2], warmWorking[2], t)];
}

const smoothstepRange = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/** 每帧由开车模式调用：取离相机最近的灯写入 uniform 数组。夜量 night ∈ [0,1] 由调用方给；
 * 强度/色度全部取注入的 N4 预算锚点（引擎 LIGHT_BUDGET.street 单源，与贴纸光斑同预算）。 */
export function updateCarStreetLamps(plan: readonly StreetLampFeed[], camX: number, camZ: number, night: number, budget: StreetLampBudget): void {
  if (night <= 0.03) { clearCarStreetLamps(); return; }
  // 最近 N 盏：小顶数组插入，全表一遍线性扫（4600 盏量级，一次比较为主）。
  const top: Array<{ d2: number; index: number }> = [];
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i];
    const dx = p.x - camX; const dz = p.z - camZ;
    const d2 = dx * dx + dz * dz;
    if (top.length < CAR_LAMP_COUNT_MAX) {
      top.push({ d2, index: i }); top.sort((a, b) => a.d2 - b.d2);
    } else if (d2 < top[CAR_LAMP_COUNT_MAX - 1].d2) {
      top[CAR_LAMP_COUNT_MAX - 1] = { d2, index: i };
      for (let k = top.length - 1; k > 0 && top[k].d2 < top[k - 1].d2; k--) {
        const swap = top[k]; top[k] = top[k - 1]; top[k - 1] = swap;
      }
    }
  }
  for (let slot = 0; slot < top.length; slot++) {
    const p = plan[top[slot].index];
    const d = Math.sqrt(top[slot].d2);
    // 交叉淡出：与贴纸光斑的片元淡入同带互补。
    const fade = 1 - smoothstepRange(CAR_LAMP_FADE_NEAR, CAR_LAMP_FADE_FAR, d);
    const warmth = lampWarmth(p.seed, budget.warmthFloor);
    const cd = budget.analyticCd * (0.4 + 0.6 * p.tier) * lampWarmOutput(warmth) * night * fade;
    const chroma = lampWarmChroma(warmth, budget.warmStrike, budget.warmWorking);
    ptP[slot].set(p.hx, p.hy, p.hz, cd);
    const axis = new THREE.Vector3(-p.nx * 0.39, -1, -p.nz * 0.39).normalize();
    ptD[slot].set(axis.x, axis.y, axis.z, LAMP_CROSS);
    ptC[slot].set(chroma[0], chroma[1], chroma[2]);
  }
  lampCount.value = top.length;
  poolFadeCenter.value.set(camX, 0, camZ);
  poolFadeOn.value = 1;
}

/** 退出开车模式（或白天）：清零解析灯并放开贴纸光斑。 */
export function clearCarStreetLamps(): void {
  lampCount.value = 0;
  poolFadeOn.value = 0;
}

/** 引擎 gamePort.DrivingStreetLightChannel 的实现形状（结构等价，包内不 import 引擎类型；
 *  宿主装配处以引擎 port 类型标注，赋值即完成结构校验）。 */
export type StreetLightsChannel = Readonly<{
  /** 受光材质（Lambert/Standard 通用）共享 uniforms：onBeforeCompile 里合并进 shader.uniforms。 */
  litUniforms(): Record<string, { value: unknown }>;
  /** fragment <common> 注入的 GLSL：声明 + carStreetLight 求值函数。 */
  readonly litDeclarations: string;
  /** fragment <lights_fragment_end> 注入的求值块（worldPos/worldNormal = 材质自己的世界 varying 名）。 */
  litFragmentAdd(worldPos: string, worldNormal: string): string;
  /** 贴纸光斑交叉淡化 uniforms（nightLighting 的 pools 材质）。 */
  poolFadeUniforms(): Record<string, { value: unknown }>;
  /** 交叉淡化带（米）：解析光淡出、贴纸光斑淡入；两端常量进 pool shader。 */
  readonly poolFadeBand: Readonly<{ near: number; far: number }>;
  /** 每帧（仅开车相机）：取相机最近灯写共享 uniform。 */
  update(lamps: readonly StreetLampFeed[], camX: number, camZ: number, night: number, budget: StreetLampBudget): void;
  /** 退出开车模式（或白天）：清零解析灯、放开贴纸光斑。 */
  clear(): void;
}>;

/** 通道装配：引擎消费方只经这个接口注入面（材质 uniforms / GLSL / 每帧驱动），
 *  Miami 车灯语义全部留在包内。 */
export function createMiamiStreetLights(): StreetLightsChannel {
  return {
    litUniforms: carStreetLightUniforms,
    litDeclarations: CAR_STREET_LIGHT_GLSL,
    litFragmentAdd: carLampsAdd,
    poolFadeUniforms: carPoolFadeUniforms,
    poolFadeBand: { near: CAR_LAMP_FADE_NEAR, far: CAR_LAMP_FADE_FAR },
    update: updateCarStreetLamps,
    clear: clearCarStreetLamps,
  };
}
