/**
 * 已安装游戏面板（RUN-01.3 + RUN-01b）：主 City 窗口的玩家入口。两段列表：
 * 「已安装」（city.game.install.list）与「可安装的官方游戏」（city.game.preset.list，
 * 安装目标经 city.game.city.list 选择）。组件只做展示与转发：安装走
 * city.game.install.preset（Host 复用既有 preview→commit 管线），启动走
 * city.game.run.launch → Host 原生确认 → 隔离 Runner。不做任何授权判定。
 */
import { useCallback, useEffect, useState } from "react";
import {
  listCityGameInstallations, listCityGamePresets, listCityGameCities, launchCityGameRun, installCityGamePreset,
  type CityGameInstallRowV1, type CityGamePresetRowV1, type CityGameCityRowV1,
} from "./game/codeGameHost/cityRuntimeCalls";
import { launchBlockerText, pickInstallTargets, pickLaunchEntry } from "./game/codeGameHost/launchBlockers";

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
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void listCityGameInstallations().then(setRows)
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
    void listCityGamePresets().then((presetRows) => {
      setPresets(presetRows);
      void listCityGameCities().then((cityRows) => {
        const candidates = cityRows.filter((city) => !city.archived);
        setCities(candidates);
        if (candidates.length > 0) {
          setTarget((current) => (current && candidates.some((city) => city.cityId === current) ? current : candidates[0].cityId));
        }
      }).catch(() => {});
    }).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const launch = (row: CityGameInstallRowV1): void => {
    if (!row.launchable || busyId) return;
    const entry = pickLaunchEntry(row.entries);
    if (!entry) { setError("game_entry_preview_only"); return; }
    setBusyId(row.installationId);
    setError(null);
    void launchCityGameRun({
      installationId: row.installationId,
      cityId: row.cityId,
      expectedCityRevision: row.installedCityRevision,
      entry: entry.id,
      presentation: "exclusive",
    }).then((summary) => { props.onFormalRunner?.(summary.runId); })
      .catch((reason) => setError(errorText(reason instanceof Error ? reason.message : String(reason))))
      .finally(() => setBusyId(null));
  };

  const install = (row: CityGamePresetRowV1): void => {
    if (busyId || !target) return;
    const city = cities.find((candidate) => candidate.cityId === target);
    if (!city) { setError("city_not_selected"); return; }
    setBusyId(row.gameId);
    setError(null);
    void installCityGamePreset({
      gameId: row.gameId,
      cityId: city.cityId,
      expectedCityRevision: city.revision,
      operationId: `city-preset-${crypto.randomUUID()}`,
    }).then((result) => {
      if (result.kind === "installed") { refresh(); return; }
      setError(errorText(result.diagnostics[0]?.code ?? "city_game_incompatible"));
    }).catch((reason) => setError(errorText(reason instanceof Error ? reason.message : String(reason))))
      .finally(() => setBusyId(null));
  };

  return <section className="city-games-shelf" role="dialog" aria-label="已安装游戏">
    <header>
      <h2>已安装游戏</h2>
      <button type="button" onClick={props.onClose} aria-label="关闭已安装游戏">关闭</button>
    </header>
    {error && <p role="alert" className="city-games-error">{errorText(error)}</p>}
    {!rows && !error && <p className="city-games-note" role="status">正在读取安装列表…</p>}
    {rows?.length === 0 && <p className="city-games-note">这座城市还没有安装任何游戏。</p>}
    {rows && rows.length > 0 && <ul>
      {rows.map((row) => <li key={row.installationId}>
        <div>
          <strong>{row.displayName}</strong>
          <span>{row.cityName || row.cityId} · rev {row.installedCityRevision}</span>
        </div>
        {row.launchable
          ? <button type="button" disabled={busyId !== null} onClick={() => launch(row)}>
            {busyId === row.installationId ? "正在启动…" : "启动"}</button>
          : <span className="city-games-blocked">{launchBlockerText(row.reason)}</span>}
      </li>)}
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
