/**
 * 城里「点一下就能开」的载具（2026-10-22，用户：「把飞机游戏的建模放到机场，用户点击以后可以开始玩开飞机；
 * 每个城区地标楼下面的停车场可以放汽车模型，点击以后进入开车模式，出发点就是这个地标楼，车的颜色按城区 harness 楼的配色」）。
 *
 * 拾取契约归引擎：模型组按名字认领 `city-playable-car:<districtId>`、`city-playable-plane`、
 * `city-playable-mecha`，拾取（uiOverlays.decorAt）据此给出 `play:car:<districtId>` / `play:plane` /
 * `play:mecha`，引擎点击时把世界位姿交给宿主去开游戏（CityEngine.playableAt）。
 * 停靠汽车/飞机的造型经 ParkedVehiclePort 注入（PR-03：引擎不 import 游戏视觉，实现见
 * game/runtime/cityEngineInjection.ts）；机甲停靠用 app render 的战棋模型（本文件内实现）。
 * 只做静态摆放：不随帧更新、不挂灯（FlightVisuals 自带的闪光点光源关掉——多一盏灯会让全城材质重编译、
 * 场景基线也跟着变）。
 */
import * as THREE from "three";
import { createAssault, createGunner, createSupport, disposeMechaModel } from "../../render/mecha/models";
import { VISUAL_BOOST } from "../worldScale";
// 名字与机甲间距的单一来源在 entryModelSlot（W5-C 的占位替换也认同一份契约）；
// 这里 re-export 保持既有 import 路径（uiOverlays/CityEngine/cityEngineInjection）不变。
import { ENTRY_MODEL_MECHA_SPACING, PLAYABLE_CAR_PREFIX, PLAYABLE_MECHA_NAME, PLAYABLE_PLANE_NAME } from "./entryModelSlot";

export { PLAYABLE_CAR_PREFIX, PLAYABLE_MECHA_NAME, PLAYABLE_PLANE_NAME };
/** 停着的车、飞机、机甲的缩放登记在 worldScale.VISUAL_BOOST；开起来的车和飞机仍是游戏里那一份原尺寸。机甲停着和开战用同一个倍数。 */
const PARKED_MECHA_SCALE = VISUAL_BOOST.parkedMecha;

/** 三台玩家机甲并排停在机坪上。脚在组原点，面朝局部 −Z（和战棋模型一致）。点任何一台都进同一场战斗。 */
export function parkedMechaSquad(disposables: Array<{ dispose: () => void }>): THREE.Group {
  const group = new THREE.Group();
  group.name = PLAYABLE_MECHA_NAME;
  // Parked actors are not animated; CityParts holds their model upgrades while
  // a driving snapshot is leased. Their current posed geometry remains solid.
  group.userData.cityDrivingStaticPose = true;
  // 间距与台数见 entryModelSlot：外部 GLB 替换成 N 台时用同一份间距，逐台拾取盒才对得上。
  for (const [index, make] of [createAssault, createGunner, createSupport].entries()) {
    const mech = make();
    mech.scale.setScalar(PARKED_MECHA_SCALE);
    mech.position.set((index - 1) * ENTRY_MODEL_MECHA_SPACING, 0, 0);
    mech.traverse((node) => {
      if ((node as THREE.Mesh).isMesh) { node.castShadow = true; node.receiveShadow = true; }
    });
    group.add(mech);
    disposables.push({ dispose: () => disposeMechaModel(mech) });
  }
  return group;
}

export type PlayTarget =
  | { kind: "car"; districtId: string; color: string; x: number; z: number; heading: number }
  | { kind: "plane"; x: number; y: number; z: number; heading: number }
  | { kind: "mecha" };

/** 拾取 id → 载具种类（不是载具 id 时为 null）。 */
export function playableKind(id: string | null | undefined): "car" | "plane" | "mecha" | null {
  if (!id) return null;
  if (id === "play:plane") return "plane";
  if (id === "play:mecha") return "mecha";
  return id.startsWith("play:car:") ? "car" : null;
}
