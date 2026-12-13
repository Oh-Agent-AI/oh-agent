/**
 * I4-12 双入口闸门的取数侧（City 窗口用）：轮询玩家面安装列表，把「这个包里有没有
 * 可启动的正式入口」喂给纯判定模块 cityBuiltinEntryGate.ts。
 *
 * - 没有 per-game 开关 → 不轮询（没有要判的东西，默认保留 City 侧内建入口）。
 * - 读不到（未读到 / 读失败 / 货架数据出错）→ rows = null → 纯判定 fail-open 保留
 *   内建入口。宁可多露一个入口，不可把玩家已有功能藏掉。
 */
import { useEffect, useState } from "react";
import { listCityGameInstallations, type CityGameInstallRowV1 } from "./cityRuntimeCalls";
import { cityBuiltinEntryHiddenV1, type CityEntryGateModeV1 } from "./cityBuiltinEntryGate";

/** 轮询间隔：装好包游戏后，内建入口最迟一个间隔内让位。 */
const POLL_MS = 5000;

export type CityBuiltinEntryGateStateV1 = Readonly<{
  /** City 侧内建入口是否必须隐藏。 */
  hidden: boolean;
  /** 最近一次读到的安装行；null = 数据不可得。 */
  rows: readonly CityGameInstallRowV1[] | null;
}>;

export function useCityBuiltinEntryGate(
  gameId: string | null,
  gate: CityEntryGateModeV1 | null,
): CityBuiltinEntryGateStateV1 {
  const [rows, setRows] = useState<readonly CityGameInstallRowV1[] | null>(null);
  useEffect(() => {
    if (gate === null || !gameId) { setRows(null); return; }
    let cancelled = false;
    const load = (): void => {
      void listCityGameInstallations().then(
        (next) => { if (!cancelled) setRows(next); },
        () => { if (!cancelled) setRows(null); },
      );
    };
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [gameId, gate]);
  return {
    hidden: cityBuiltinEntryHiddenV1({ gate, rows, gameId: gameId ?? "" }),
    rows,
  };
}
