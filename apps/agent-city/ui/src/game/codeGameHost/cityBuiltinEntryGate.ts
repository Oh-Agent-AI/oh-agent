/**
 * I4-12 双入口闸门（2026-12-13 裁定）：City 侧内建入口是否让位给包入口。
 *
 * 单一事实源是**注册表条目上的 per-game 开关**（game/runtime/builtinGamesRegistry.ts
 * 的 cityEntryGate，来自 City 侧封存注册表 builtin-games-registry 的条目字段）。
 * UI 不硬编码 gameId：调用方从活动目录解析出 gameId，再来这里问「藏不藏」。
 *
 * 三条语义，每条都写明失败方向：
 * 1. **没有开关 → 保留 City 侧内建入口**（今天的可见行为不变）。注册表没为某个游戏
 *    开闸，就说明它的双入口问题还没被裁定；UI 不许替它擅自决定藏入口。
 * 2. **「已安装」不等于「可启动」**：只有安装行 launchable 且存在**正式**（非
 *    preview）的 exclusive 入口，才算「包入口在本 City 里确实可启动」。正式入口的
 *    判定复用货架同一条 pickLaunchEntry（它只选正式入口、不回退 preview 壳），
 *    这里不改它的语义。
 * 3. **数据不可得 → fail-open 保留内建入口**（还没读到 / 读失败 / 货架数据出错）：
 *    藏掉玩家已有的功能比多露一个入口更糟。
 *
 * 作用域：安装行取自玩家面安装列表（city.game.install.list，与「已安装游戏」货架
 * 同源），即**这个 City 窗口看得见、也点得动的**包游戏安装。City 窗口本身不绑定
 * 单一 creator 城市（同一个窗口里既开着内建 Mecha、也开着货架），所以「双入口」
 * 的口径是「同窗可见」：窗口里已经看得见的正式包入口，就不能再让内建入口同窗可见。
 */
import type { CityGameInstallRowV1 } from "./cityRuntimeCalls";
import { pickLaunchEntry } from "./launchBlockers";

/** 注册表开关的取值域。新增取值必须同时给出判定语义——未知取值一律不藏入口。 */
export const CITY_ENTRY_GATE_MODES_V1 = ["hide-when-formal-launchable"] as const;

export type CityEntryGateModeV1 = typeof CITY_ENTRY_GATE_MODES_V1[number];

export type CityBuiltinEntryGateInputV1 = Readonly<{
  /** 注册表里该游戏的 per-game 开关；null = 注册表没有为它开闸（语义 1）。 */
  gate: CityEntryGateModeV1 | null;
  /** 玩家面安装行；null = 数据不可得（语义 3）。 */
  rows: readonly CityGameInstallRowV1[] | null;
  /** 待判定的游戏（由调用方从活动目录解析，UI 不硬编码）。 */
  gameId: string;
}>;

/** 这一行安装是否代表「正式包入口在本 City 里确实可启动」（语义 2）。 */
export function formalEntryLaunchableV1(row: CityGameInstallRowV1): boolean {
  return row.launchable === true && pickLaunchEntry(row.entries) !== null;
}

/** City 侧内建入口是否必须隐藏。false = 保持可见。 */
export function cityBuiltinEntryHiddenV1(input: CityBuiltinEntryGateInputV1): boolean {
  // 语义 1：注册表没开闸 → 保留内建入口。
  if (input.gate === null) return false;
  // 语义 3：数据不可得 → fail-open，保留内建入口。
  if (input.rows === null) return false;
  // 未知取值不猜：没有判定语义就一律不藏。
  if (input.gate !== "hide-when-formal-launchable") return false;
  // 语义 2：必须是「可启动 + 有正式入口」，仅安装不算。
  return input.rows.some((row) => row.gameId === input.gameId && formalEntryLaunchableV1(row));
}
