/**
 * 正式 Runner 的启动编排（RUN-01 SPEC §7）：claim（一次性 grant）→ 等引擎
 * 首帧（≤60s）→ 冻结字节分块读取 → 启动会话 → 每秒轮询 Host 状态。轮询非
 * active 或连续失败即 Host 主导兜底之外的自停路径；pagehide 主动停止。授权
 * 语义与 Preview 完全不同：这里绝不调用 city.game.run.start，也绝不自行拼装
 * grant。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Object3D } from "three";
import type { CodeGameManifest } from "@oh-agent/city-game-sdk/protocol";
import { validateCodeGameManifest } from "@oh-agent/city-game-sdk/protocol";
import type { CityEngine } from "../engine/CityEngine";
import type { CityActivityCoordinator } from "../game/activity/CityActivityCoordinator";
import {
  claimCityGameRun, readCityGameRunBytes, readCityGameRunStatus, stopRunnerRun, type CityGameRunClaimV1,
} from "../game/codeGameHost/cityRuntimeCalls";
import { resolveEntryExport, startCodeGameRunV2, validateRunBootPairing } from "../game/codeGameHost/codeGameRunV2";
import type { CodeRunBoot } from "./boot";
import { loadRunnerFrozenWorld } from "./runnerFrozenWorld";
import { createRunStatusPoller } from "./runStatusPoller";
import { createRunnerKeyboard } from "./runnerKeyboard";
import { describeRunOutcome, type RunOutcomeView } from "./runOutcome";
import type { WorldSceneCandidateProps } from "@oh-agent/city-sdk/scene-runtime";

export type CodeGameRunPhase = "claiming" | "preparing" | "starting" | "running" | "finished" | "revoked" | "error";

/** 冻结 bundle 的模块命名空间；入口导出由 Host 绑定的 entryExport 选择（F20）。 */
async function importGameModule(bundleText: string): Promise<unknown> {
  const blobUrl = URL.createObjectURL(new Blob([bundleText], { type: "text/javascript" }));
  try {
    return await import(/* @vite-ignore */ blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export function useCodeGameRun(options: Readonly<{
  engineRef: RefObject<CityEngine | null>;
  coordinator: CityActivityCoordinator;
  seed: number;
  boot: CodeRunBoot | null;
  /** RUN-02A：把冻结 overlay 交给 CityViewport 的 W05 层；无 overlay 传 undefined。 */
  setWorldSceneCandidate?: (candidate: WorldSceneCandidateProps | undefined) => void;
}>) {
  const { engineRef, coordinator } = options;
  const [phase, setPhase] = useState<CodeGameRunPhase>("claiming");
  const [message, setMessage] = useState<string | null>(null);
  const [granted, setGranted] = useState<readonly string[]>([]);
  const [hud, setHud] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<RunOutcomeView | null>(null);
  const runRef = useRef<import("../game/codeGameHost/codeGameSessionV2").CodeGameRunV2<Object3D> | null>(null);
  const stoppedRef = useRef(false);

  const stop = useCallback((reason: string): void => {
    stoppedRef.current = true;
    if (runRef.current) {
      const run = runRef.current;
      runRef.current = null;
      void run.stop(reason);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let pollTimer = 0;
    const finish = (next: CodeGameRunPhase, text: string | null): void => {
      if (!active) return;
      stoppedRef.current = true;
      setPhase(next);
      setMessage(text);
    };
    void (async () => {
      try {
        const claim: CityGameRunClaimV1 = await claimCityGameRun();
        if (!active) return;
        if (!options.boot || !validateRunBootPairing(options.boot, claim)) throw new Error("game_run_authorization_required");
        setGranted(claim.grant.grantedPermissions);
        setPhase("preparing");
        // 等引擎首帧（与 Preview 同源城市构建）；超时按启动失败处理。
        let ready = false;
        for (let attempt = 0; attempt < 240; attempt += 1) {
          const engine = engineRef.current;
          if (engine?.currentLayout && engine.getCitySdkLayoutView()) { ready = true; break; }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        if (!active) return;
        if (!ready) throw new Error("city_layout_not_ready");
        // RUN-02A：挂载启动时冻结的 Scene Overlay；无 overlay 旧 City 直接继续。
        // 损坏 / 身份不一致 fail-closed（不降级到空世界冒充成功）。
        const frozen = await loadRunnerFrozenWorld(options.boot);
        if (!active) return;
        if (frozen.candidate) {
          let overlayStatus: "pending" | "rendered" | "failed" = "pending";
          options.setWorldSceneCandidate?.({
            ...frozen.candidate,
            onStatus: (status) => {
              if (status === "rendered") overlayStatus = "rendered";
              if (status === "failed") overlayStatus = "failed";
            },
          });
          for (let attempt = 0; attempt < 240; attempt += 1) {
            if (overlayStatus !== "pending") break;
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          if (!active) return;
          if (overlayStatus !== "rendered") throw new Error("run_city_scene_invalid");
        } else {
          options.setWorldSceneCandidate?.(undefined);
        }
        const parsed = validateCodeGameManifest(claim.manifest);
        if (!parsed.ok) throw new Error(parsed.diagnostics[0]?.code ?? "game_manifest_invalid");
        const manifest: CodeGameManifest = parsed.value;
        // 正式 Run 只接受 V2（Host 的入口绑定同样要求 schemaVersion 2）。
        if (manifest.schemaVersion !== 2) throw new Error("game_manifest_invalid");
        setPhase("starting");
        const bundleBytes = await readCityGameRunBytes("game.js");
        const assetBytes: Record<string, Uint8Array> = {};
        for (const asset of manifest.assets) assetBytes[asset.id] = await readCityGameRunBytes(`asset:${asset.id}`);
        const namespace = await importGameModule(new TextDecoder("utf-8", { fatal: true }).decode(bundleBytes));
        const definition = resolveEntryExport(namespace, claim.run.entryExport);
        const run = await startCodeGameRunV2({
          definition, manifest, claim, engine: engineRef.current!, coordinator,
          seed: options.seed, cityId: claim.run.cityId, cityRevision: claim.run.cityRevision, assetBytes,
          onStop: ({ reason, telemetry }) => {
            if (!active) return;
            // F37：区分胜利 / 失败（坠毁）/ 超时；原始 reason 只作次要细节。
            const view = describeRunOutcome({ outcome: telemetry.outcome ?? null, reason });
            setOutcome(view);
            finish("finished", view.detail);
          },
        });
        if (!active || stoppedRef.current) { void run.stop("superseded"); return; }
        runRef.current = run;
        setPhase("running");
        const poller = createRunStatusPoller({ readStatus: readCityGameRunStatus });
        pollTimer = window.setInterval(() => {
          void poller.tick().then((outcome) => {
            if (!active || stoppedRef.current) return;
            if (outcome === "revoked") { stop("authorization_revoked"); void stopRunnerRun(); finish("revoked", "运行已撤销。"); }
            if (outcome === "unconfirmed") { stop("authorization_unknown"); finish("error", "无法确认运行状态，已停止。"); }
          });
        }, 1_000);
      } catch (error) {
        void stopRunnerRun();
        finish("error", error instanceof Error ? error.message : String(error));
      }
    })();
    const onHide = (): void => { stop("page_hidden"); void stopRunnerRun(); };
    window.addEventListener("pagehide", onHide);
    return () => {
      active = false;
      window.clearInterval(pollTimer);
      window.removeEventListener("pagehide", onHide);
      stop("unmounted");
      void stopRunnerRun();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase !== "running" || !granted.includes("input.read")) return;
    const keyboard = createRunnerKeyboard(actions => runRef.current?.setInput(actions));
    const keydown = (event: KeyboardEvent) => {
      const target = event.target;
      if (event.metaKey || event.ctrlKey || event.altKey || (target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(target.tagName)))) return;
      if (keyboard.update(event.code, true)) event.preventDefault();
    };
    const keyup = (event: KeyboardEvent) => { keyboard.update(event.code, false); };
    const clear = () => keyboard.clear();
    const visibility = () => { if (document.visibilityState !== "visible") clear(); };
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("focusin", clear);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("focusin", clear);
      clear();
    };
  }, [phase, granted]);

  useEffect(() => {
    if (phase !== "running" || !granted.includes("ui.hud")) { setHud(null); return; }
    const read = () => {
      const value = runRef.current?.telemetry().hud;
      const next = value ? JSON.stringify(value, null, 2) : null;
      setHud(previous => previous === next ? previous : next);
    };
    read();
    const timer = window.setInterval(read, 100);
    return () => window.clearInterval(timer);
  }, [phase, granted]);

  return { phase, message, granted, hud, outcome };
}
