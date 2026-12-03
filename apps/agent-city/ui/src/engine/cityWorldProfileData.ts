/**
 * 内置世界 profile 数据（迁移 SPEC §10 PR-03：「cityWorldProfile Miami 常量外置为
 * 通用 profile 数据」）。纯数据 leaf：不依赖引擎生成器实现——citySeaside（海岸生成）
 * 与 cityWorldProfile（世界契约/偏好）反过来消费这里的同一份数字，游戏包或宿主将来
 * 读取内置世界参数时也只引这一个模块。数值与外置前逐位一致。
 */
import { COASTAL_PROFILE_ID_V1, type CityWorldProfileV1 } from "@oh-agent/city-sdk";
import type { CoastalConfig } from "./citySeaside";

export type MiamiCityWorldProfileV1 = Extract<CityWorldProfileV1, { geography: { generator: "coastal-islands-v1" } }>;

/** Miami 海岸剖面参数（原 citySeaside.MIAMI_COASTAL 原样外置；消费方各自冻结拷贝）。 */
export const MIAMI_COASTAL_PROFILE_DATA_V1: CoastalConfig = {
  profile: COASTAL_PROFILE_ID_V1,
  version: 3,
  biome: "tropical",
  // 海滩朝 +x：开湾后 +x 一侧是窄的东岛，海滩铺在它背向海湾的外岸（Ocean Beach 的位置）。
  // 曾朝 +z（π/2），海滩落在整岛的南端，与海湾、东西两岛的构图无关。
  preferredAzimuth: 0,
  azimuthTolerance: 1.2,
  segmentArc: (85 * Math.PI) / 180,
  // 海滨休闲带按 South Beach 的断面放宽（用户反馈「沙滩景观带不够宽」）：
  // 湿沙 0–8 → 干沙 8–40（遮阳伞/沙排场）→ 棕榈公园 40–62（草坪 + 三排错落棕榈，natureSystem 种）
  // → 步道 62 → 滨海大道 74 → 酒店线 92。曾是干沙到 20、步道紧贴在 24，沙滩和大道之间没有公园。
  wetSandWidth: 8,
  drySandWidth: 40,
  promenadeOffset: 62,
  boulevardOffset: 74,
  hotelOffset: 92,
  bandOuter: 108,
  maxCoastalSlope: 0.9,
  maxCoastalHeight: 6,
  riverMargin: 26,
  siteMargin: 14,
  minValidRatio: 0.6,
  // 比例照 Vice City 地图：西岛 ~45%、海湾 ~25%、东岛 ~20%（东岛最窄处约 0.4 个岛半宽）。
  bayHalfWidth: 0.22,
  bayShift: 0.33,
};

export const MIAMI_CITY_WORLD_V1: MiamiCityWorldProfileV1 = Object.freeze({
  schemaVersion: 1,
  id: "miami-islands",
  version: 1,
  biome: "tropical",
  geography: Object.freeze({
    generator: "coastal-islands-v1",
    parameters: Object.freeze({ coastal: Object.freeze({ ...MIAMI_COASTAL_PROFILE_DATA_V1 }) }),
  }),
  visuals: Object.freeze({ themeId: "miami" }),
});
