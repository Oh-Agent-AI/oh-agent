/**
 * 已安装游戏面板（RUN-01.3）：主 City 窗口的玩家入口。列表来自
 * city.game.install.list（Host 权威判定），不可启动的行禁用并显示 Host 给出的
 * 原因码文案；launch 走 city.game.run.launch → Host 原生确认 → 隔离 Runner。
 * 本组件只做展示与转发，不做任何授权判定。
 */
import { useEffect, useState } from "react";
import {
  listCityGameInstallations, launchCityGameRun,
  type CityGameInstallRowV1,
} from "./game/codeGameHost/cityRuntimeCalls";
import { launchBlockerText } from "./game/codeGameHost/launchBlockers";

export function InstalledGamesShelf(props: Readonly<{ onClose: () => void }>) {
  const [rows, setRows] = useState<readonly CityGameInstallRowV1[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void listCityGameInstallations()
      .then((installations) => { if (active) setRows(installations); })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, []);

  const launch = (row: CityGameInstallRowV1): void => {
    if (!row.launchable || busyId) return;
    const entry = row.entries.find((candidate) => candidate.presentation.includes("exclusive"));
    if (!entry) { setError("game_entry_preview_only"); return; }
    setBusyId(row.installationId);
    setError(null);
    void launchCityGameRun({
      installationId: row.installationId,
      cityId: row.cityId,
      expectedCityRevision: row.installedCityRevision,
      entry: entry.id,
      presentation: "exclusive",
    }).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setBusyId(null));
  };

  return <section className="city-games-shelf" role="dialog" aria-label="已安装游戏">
    <header>
      <h2>已安装游戏</h2>
      <button type="button" onClick={props.onClose} aria-label="关闭已安装游戏">关闭</button>
    </header>
    {error && <p role="alert" className="city-games-error">启动失败：{error}</p>}
    {!rows && !error && <p className="city-games-note" role="status">正在读取安装列表…</p>}
    {rows?.length === 0 && <p className="city-games-note">这座城市还没有安装任何游戏。安装入口在 Creator Studio。</p>}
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
  </section>;
}
