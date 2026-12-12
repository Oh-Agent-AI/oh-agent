/**
 * 正式 Runner 页面（RUN-01 SPEC §7 + RUN-02A）：与 Preview 同源的城市构建
 * （seed / profile / planPatch），叠加 Host 启动时冻结的已提交 Scene Overlay
 * （W05 WorldSceneCandidateLayer，viewRole=base）。命令面只有
 * city_game_run_request 一条通道（SPEC §5.5）。
 */
import { useMemo, useRef, useState } from "react";
import type { CityEngine } from "../engine/CityEngine";
import { CityActivityCoordinator } from "../game/activity/CityActivityCoordinator";
import { CityViewport, type WorldSceneCandidateProps } from "../viewport/CityViewport";
import { invokeHost } from "../host";
import { stopRunnerRun } from "../game/codeGameHost/cityRuntimeCalls";
import { readCodeRunBoot } from "./boot";
import { useCodeGameRun, type CodeGameRunPhase } from "./useCodeGameRun";
import { deriveMechaBattleSites } from "./mechaBattleSites";
import "./run.css";
import { AcceptanceOverlayHud } from "../acceptance/AcceptanceOverlayHud";
import { acceptanceEnabled, pickFocusEntity } from "../acceptance/acceptanceOverlayView";

const PHASE_TITLE: Record<CodeGameRunPhase, string> = {
  claiming: "正在获取运行授权",
  preparing: "正在准备城市",
  starting: "正在启动游戏",
  running: "游戏运行中",
  settling: "正在结算",
  finished: "游戏已结束",
  error: "运行错误",
};

export function RunnerApp() {
  const boot = useMemo(readCodeRunBoot, []);
  const engineRef = useRef<CityEngine | null>(null);
  const [coordinator] = useState(() => new CityActivityCoordinator());
  const [worldSceneCandidate, setWorldSceneCandidate] = useState<WorldSceneCandidateProps | undefined>(undefined);
  const run = useCodeGameRun({
    engineRef,
    coordinator,
    seed: boot.ok ? boot.value.source.seed : 0,
    boot: boot.ok ? boot.value : null,
    setWorldSceneCandidate,
    // RUN-04 W4-A(D4-03 候选 C):mecha 正式 Run 的战场候选由宿主(本 Runner)
    // 用 City 选址管线派生——在 startCodeGameRunV2 冻结进快照的那份布局上
    // (H3/I4-08 同源绑定);其他游戏不派生(ctx.battle 缺席,游戏显式失败)。
    deriveBattleSites: boot.ok && boot.value.gameId === "miami.mecha"
      ? (frozen) => {
          const engine = engineRef.current;
          if (!engine) throw new Error("mecha_battle_site_engine_missing");
          return deriveMechaBattleSites(engine, frozen);
        }
      : undefined,
  });
  if (!boot.ok) {
    return <main className="city-run city-run--unavailable">
      <section className="city-run-status is-error" role="alert"><strong>无法启动正式游戏</strong><p>{boot.error}</p></section>
    </main>;
  }
  const source = boot.value.source;
  const alert = run.phase === "error";
  // F37：结束面板按判定显示 挑战成功 / 坠毁 · 挑战失败 / 时间到 · 挑战失败。
  const finishedOutcome = run.phase === "finished" ? run.outcome : null;
  const finishedTitle = finishedOutcome?.title ?? null;
  const outcomeClass = finishedOutcome ? ` is-outcome-${finishedOutcome.kind}` : "";
  return <main className="city-run">
    <CityViewport
      seed={source.seed}
      worldProfile={source.profile}
      isolatedDraft
      isolatedProjectPatch={source.planPatch}
      editable={false}
      registerProbe={false}
      worldSceneCandidate={worldSceneCandidate}
      onEngineChange={(engine) => { engineRef.current = engine; }}
    />
    <header className="city-run-header">
      <div>
        <p>CITY GAME · OFFICIAL RUN</p>
        <h1>{boot.value.gameId}</h1>
      </div>
      <span className={`city-run-badge is-${run.phase}`}>{finishedTitle ?? PHASE_TITLE[run.phase]}</span>
    </header>
    <aside className="city-run-permissions">
      <p>本次运行已授权的权限</p>
      <ul>{run.granted.map((permission) => <li key={permission}><code>{permission}</code></li>)}</ul>
    </aside>
    {run.hud && <aside className="city-run-hud" aria-label="游戏信息"><dl>{Object.entries(JSON.parse(run.hud) as Record<string, unknown>).map(([key, value]) =>
      <div key={key}><dt>{key}</dt><dd>{typeof value === "string" ? value : JSON.stringify(value)}</dd></div>)}</dl></aside>}
    {run.phase === "running" && run.uiActions.length > 0 && <aside className="city-run-actions" aria-label="操作">
      {run.uiActions.map((action) => <button key={action.id} type="button" disabled={action.enabled === false}
        onClick={() => run.dispatchUiAction(action.id)}>{action.label}</button>)}
    </aside>}
    {run.phase !== "running" && <section className={`city-run-status is-${run.phase}${outcomeClass}`} role={alert ? "alert" : "status"} aria-live="polite">
      <strong>{finishedTitle ?? PHASE_TITLE[run.phase]}</strong>
      {run.message && <p>{run.message}</p>}
      {finishedOutcome?.reason && <p className="city-run-reason">结束原因代码 <code>{finishedOutcome.reason}</code></p>}
      <code>Run {boot.value.runId}</code>
    </section>}
    {acceptanceEnabled() && <AcceptanceOverlayHud
      engine={() => engineRef.current}
      label="RUNNER"
      sceneDigest={source.sceneDigest}
      focusEntityId={worldSceneCandidate ? pickFocusEntity(worldSceneCandidate.definition.objects as never) : null}
    />}
    <footer className="city-run-footer">
      <span>冻结构建 <code>{boot.value.contentDigest.slice(0, 12)}</code></span>
      {source.sceneDigest && <span>世界 <code>{source.sceneDigest.slice(0, 15)}</code></span>}
      <button type="button" onClick={() => { void stopRunnerRun(); void invokeHost("close", {}).catch(() => {}); }}>关闭</button>
    </footer>
  </main>;
}
