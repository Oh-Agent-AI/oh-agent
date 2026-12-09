/**
 * 已安装游戏面板（RUN-01.3 + RUN-01b）：主 City 窗口的玩家入口。两段列表：
 * 「已安装」（city.game.install.list）与「可安装的官方游戏」（city.game.preset.list，
 * 安装目标经 city.game.city.list 选择）。组件只做展示与转发：安装走
 * city.game.install.preset（Host 复用既有 preview→commit 管线），启动走
 * city.game.run.launch → Host 原生确认 → 隔离 Runner。不做任何授权判定。
 *
 * F26/F32/F27：运行中显示停止；货架轮询刷新以免 Studio 停用后残留启动按钮；
 * 提供玩家面停用/卸载（同一 deactivate API）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  listCityGameInstallations, listCityGamePresets, listCityGameCities, launchCityGameRun, installCityGamePreset,
  stopCityGameRun, deactivateCityGameInstall,
  type CityGameInstallRowV1, type CityGamePresetRowV1, type CityGameCityRowV1,
} from "./game/codeGameHost/cityRuntimeCalls";
import { launchBlockerText, pickInstallTargets, pickLaunchEntry } from "./game/codeGameHost/launchBlockers";
import { clearShelfActionError, clearShelfPollError, recordShelfPollError, setShelfActionError, visibleShelfError } from "./game/codeGameHost/shelfErrors";
import { createLatestOnlyLoader, type LatestOnlyLoader } from "./game/codeGameHost/latestOnly";

const SHELF_REFRESH_MS = 2500;

function errorText(raw: string): string {
  if (/^(city|game|preview)_[a-z_]+$/.test(raw)) {
    const mapped = launchBlockerText(raw);
    return mapped === raw ? `操作失败：${raw}` : `操作失败：${mapped}`;
  }
  return raw;
}

export function InstalledGamesShelf(props: Readonly<{ onClose: () => void; onFormalRunner?: (runId: string) => void }>) {
  const [rows, setRows] = useState<readonly CityGameInstallRowV1[] | null>(null);
  const [presets, setPresets] = useState<readonly CityGamePresetRowV1[] | null>(null);
  const [cities, setCities] = useState<readonly CityGameCityRowV1[]>([]);
  const [target, setTarget] = useState<string>("");
  const [busyId, setBusyId] = useState<string | null>(null);
  // F44 最终评审：用户操作错误与轮询错误拆成两路（shelfErrors.ts），显示 actionError ?? pollError。
  const [actionError, setActionError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const visibleError = visibleShelfError({ actionError, pollError });
  const [localRuns, setLocalRuns] = useState<Readonly<Record<string, string>>>({});
  // F38：不用 window.confirm —— 原生模态框会阻塞 City 页面的 JS（心跳停 ≥5s →
  // Host 判 plugin_unresponsive）。改为卡片内二次确认。
  const [confirming, setConfirming] = useState<Readonly<{ installationId: string; action: "disable" | "uninstall" }> | null>(null);

  // 轮询只读写 pollError；瞬时的挂起期拒绝由 recordShelfPollError 丢弃。
  const reportPollError = (reason: unknown): void => setPollError((current) => recordShelfPollError({ actionError: null, pollError: current }, reason).pollError);
  const clearPollError = (): void => setPollError((current) => clearShelfPollError({ actionError: null, pollError: current }).pollError);
  // 用户操作只读写 actionError。
  const beginAction = (): void => setActionError((current) => clearShelfActionError({ actionError: current, pollError: null }).actionError);
  const failAction = (reason: unknown): void => setActionError((current) => setShelfActionError({ actionError: current, pollError: null }, reason).actionError);
  // P0：轮询只认最新响应、不重叠；用户操作期间暂停轮询并作废在飞请求。
  const loaders = useRef<{ installs: LatestOnlyLoader; catalog: LatestOnlyLoader } | null>(null);
  const mutating = useRef(0);
  if (!loaders.current) {
    loaders.current = {
      installs: createLatestOnlyLoader(listCityGameInstallations, (installations) => {
        setRows(installations);
        clearPollError();
        // Host activeRunId 为准；本地 launch 刚返回、列表尚未跟上时保留 localRuns。
        setLocalRuns((current) => {
          const next: Record<string, string> = { ...current };
          for (const row of installations) {
            if (row.activeRunId) next[row.installationId] = row.activeRunId;
            else delete next[row.installationId];
          }
          for (const installationId of Object.keys(next)) {
            if (!installations.some((row) => row.installationId === installationId)) delete next[installationId];
          }
          return next;
        });
      }, reportPollError),
      catalog: createLatestOnlyLoader(async () => {
        const presetRows = await listCityGamePresets();
        const cityRows = await listCityGameCities().catch(() => null);
        return { presetRows, cityRows };
      }, ({ presetRows, cityRows }) => {
        setPresets(presetRows);
        if (!cityRows) return;
        const candidates = cityRows.filter((city) => !city.archived);
        setCities(candidates);
        if (candidates.length > 0) {
          setTarget((current) => (current && candidates.some((city) => city.cityId === current) ? current : candidates[0].cityId));
        }
      }, reportPollError),
    };
  }

  const refresh = useCallback((force = false) => {
    const current = loaders.current!;
    void current.installs.refresh({ force });
    void current.catalog.refresh({ force });
  }, []);

  /** 用户操作包装：开始时作废在飞轮询并暂停定时轮询，结束后强制刷新一次。 */
  const mutate = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    mutating.current += 1;
    loaders.current!.installs.invalidate();
    loaders.current!.catalog.invalidate();
    return work().finally(() => {
      mutating.current -= 1;
      refresh(true);
    });
  }, [refresh]);

  useEffect(() => {
    refresh(true);
    return () => { loaders.current?.installs.dispose(); loaders.current?.catalog.dispose(); };
  }, [refresh]);

  // F32：货架打开期间轮询，Studio 停用后卡会消失，不再残留「启动」。
  useEffect(() => {
    const timer = window.setInterval(() => { if (mutating.current === 0) refresh(); }, SHELF_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const activeRunIdFor = (row: CityGameInstallRowV1): string | null =>
    row.activeRunId ?? localRuns[row.installationId] ?? null;

  const launch = (row: CityGameInstallRowV1): void => {
    if (!row.launchable || busyId || activeRunIdFor(row)) return;
    const entry = pickLaunchEntry(row.entries);
    if (!entry) { failAction("game_entry_preview_only"); return; }
    setBusyId(row.installationId);
    beginAction();
    void mutate(() => launchCityGameRun({
      installationId: row.installationId,
      cityId: row.cityId,
      expectedCityRevision: row.installedCityRevision,
      entry: entry.id,
      presentation: "exclusive",
    })).then((summary) => {
      setLocalRuns((current) => ({ ...current, [row.installationId]: summary.runId }));
      props.onFormalRunner?.(summary.runId);
    })
      .catch((reason) => {
        const message = reason instanceof Error ? reason.message : String(reason);
        failAction(errorText(message));
      })
      .finally(() => setBusyId(null));
  };

  const stop = (row: CityGameInstallRowV1): void => {
    const runId = activeRunIdFor(row);
    if (!runId || busyId) return;
    setBusyId(row.installationId);
    beginAction();
    void mutate(() => stopCityGameRun(runId))
      .then(() => {
        setLocalRuns((current) => {
          const next = { ...current };
          delete next[row.installationId];
          return next;
        });
      })
      .catch((reason) => failAction(errorText(reason instanceof Error ? reason.message : String(reason))))
      .finally(() => setBusyId(null));
  };

  const deactivate = (row: CityGameInstallRowV1, action: "disable" | "uninstall"): void => {
    if (busyId) return;
    setConfirming(null);
    setBusyId(row.installationId);
    beginAction();
    void mutate(() => deactivateCityGameInstall({
      installationId: row.installationId,
      cityId: row.cityId,
      buildId: row.buildId,
      expectedUpdatedAtMs: row.updatedAtMs,
      action,
      operationId: `city-shelf-${action}-${crypto.randomUUID()}`,
    })).then(() => {
      setLocalRuns((current) => {
        const next = { ...current };
        delete next[row.installationId];
        return next;
      });
    }).catch((reason) => {
      failAction(errorText(reason instanceof Error ? reason.message : String(reason)));
    }).finally(() => setBusyId(null));
  };

  const install = (row: CityGamePresetRowV1): void => {
    if (busyId || !target) return;
    const city = cities.find((candidate) => candidate.cityId === target);
    if (!city) { failAction("city_not_selected"); return; }
    setBusyId(row.gameId);
    beginAction();
    void mutate(() => installCityGamePreset({
      gameId: row.gameId,
      cityId: city.cityId,
      expectedCityRevision: city.revision,
      operationId: `city-preset-${crypto.randomUUID()}`,
    })).then((result) => {
      if (result.kind === "installed") return;
      failAction(errorText(result.diagnostics[0]?.code ?? "city_game_incompatible"));
    }).catch((reason) => {
      failAction(errorText(reason instanceof Error ? reason.message : String(reason)));
    }).finally(() => setBusyId(null));
  };

  return <section className="city-games-shelf" role="dialog" aria-label="已安装游戏">
    <header>
      <h2>已安装游戏</h2>
      <button type="button" onClick={props.onClose} aria-label="关闭已安装游戏">关闭</button>
    </header>
    {visibleError && <p role="alert" className="city-games-error">{errorText(visibleError)}</p>}
    {!rows && !visibleError && <p className="city-games-note" role="status">正在读取安装列表…</p>}
    {rows?.length === 0 && <p className="city-games-note">这座城市还没有安装任何游戏。</p>}
    {rows && rows.length > 0 && <ul>
      {rows.map((row) => {
        const activeRunId = activeRunIdFor(row);
        return <li key={row.installationId}>
          <div>
            <strong>{row.displayName}</strong>
            <span>{row.cityName || row.cityId} · rev {row.installedCityRevision}{activeRunId ? " · 运行中" : ""}</span>
          </div>
          <span className="city-games-install">
            {activeRunId
              ? <button type="button" disabled={busyId !== null} onClick={() => stop(row)}>
                {busyId === row.installationId ? "正在停止…" : "停止"}</button>
              : row.launchable
                ? <button type="button" disabled={busyId !== null} onClick={() => launch(row)}>
                  {busyId === row.installationId ? "正在启动…" : "启动"}</button>
                : <span className="city-games-blocked">{launchBlockerText(row.reason)}</span>}
            <button type="button" className="secondary" disabled={busyId !== null} onClick={() => setConfirming({ installationId: row.installationId, action: "disable" })}>停用</button>
            <button type="button" className="secondary" disabled={busyId !== null} onClick={() => setConfirming({ installationId: row.installationId, action: "uninstall" })}>卸载</button>
          </span>
          {confirming?.installationId === row.installationId && <div className="city-games-confirm" role="alertdialog" aria-label={confirming.action === "disable" ? "确认停用" : "确认卸载"}>
            <span>{confirming.action === "disable"
              ? `停用「${row.displayName}」？停用后可在官方游戏里重新启用。`
              : `卸载「${row.displayName}」？卸载后可重新安装。`}</span>
            <button type="button" disabled={busyId !== null} onClick={() => deactivate(row, confirming.action)}>{confirming.action === "disable" ? "确认停用" : "确认卸载"}</button>
            <button type="button" className="secondary" disabled={busyId !== null} onClick={() => setConfirming(null)}>取消</button>
          </div>}
        </li>;
      })}
    </ul>}
    {presets && presets.length > 0 && <div className="city-games-presets">
      <p className="city-games-note">可安装的官方游戏</p>
      <ul>
        {presets.map((row) => {
          const targets = pickInstallTargets(row, cities);
          return <li key={row.gameId}>
            <div>
              <strong>{row.displayName}</strong>
              <span>{row.permissions.join(" · ") || "无特殊权限"}</span>
            </div>
            {row.installable && targets.length > 0
              ? <span className="city-games-install">
                <select aria-label={`安装目标 · ${row.displayName}`} value={target} disabled={busyId !== null}
                  onChange={(event) => setTarget(event.target.value)}>
                  {targets.map((city) => <option key={city.cityId} value={city.cityId}>{city.name || city.cityId}</option>)}
                </select>
                <button type="button" disabled={busyId !== null} onClick={() => install(row)}>
                  {busyId === row.gameId ? "正在安装…" : "安装"}</button>
              </span>
              : <span className="city-games-blocked">{launchBlockerText(row.reason)}</span>}
          </li>;
        })}
      </ul>
    </div>}
  </section>;
}
