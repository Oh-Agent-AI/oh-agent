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
import { resolveEntryExport, startCodeGameRunV2, validateRunBootPairing, type DeriveBattleSitesV1 } from "../game/codeGameHost/codeGameRunV2";
import {
  compileOverlaySceneSolids, overlayEntitySetIsCurrent, overlayPhysicsSolids,
} from "../game/codeGameHost/compileOverlaySceneSolids";
import type { CodeRunBoot } from "./boot";
import { loadRunnerFrozenWorld } from "./runnerFrozenWorld";
import { createRunStatusPoller } from "./runStatusPoller";
import { createRunnerKeyboard } from "./runnerKeyboard";
import { describeSettlementOutcome, describeUnsettledOutcome, type RunOutcomeView } from "./runOutcome";
import type { WorldSceneCandidateProps } from "@oh-agent/city-sdk/scene-runtime";

/**
 * `settling` 是 RUN-02 最终审核 P0-03 新增的阶段：本局已停、结算在途。从进入它的
 * 那一刻起，终态**只**由宿主回执决定——轮询、撤销与超时都不得自己宣布终态。没有
 * `revoked` 阶段：撤销是回执的一种终态（`RunResultKind`），不是 UI 自己能判的阶段。
 */
export type CodeGameRunPhase = "claiming" | "preparing" | "starting" | "running" | "settling" | "finished" | "error";

/** 回执迟迟不到的上限：超过它按「结算未完成」展示（中性文案），绝不按客户端判定显示成功。 */
const SETTLE_TIMEOUT_MS = 15_000;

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
  /** RUN-04 W4-A(D4-03 候选 C):宿主侧战场候选派生(miami.mecha 专属)。这里
   *  只转发、不吞错:派生在 startCodeGameRunV2 内对着**冻结进快照的布局**执行
   *  (H3/I4-08 同源绑定),失败 = Run 显式失败(mecha_battle_site_derivation_
   *  failed,原因进宿主日志与面板);返回空表 = 无候选,ctx.battle 缺席,游戏
   *  显式失败(I4-06)。 */
  deriveBattleSites?: DeriveBattleSitesV1;
}>) {
  const { engineRef, coordinator, deriveBattleSites } = options;
  const [phase, setPhase] = useState<CodeGameRunPhase>("claiming");
  const [message, setMessage] = useState<string | null>(null);
  const [granted, setGranted] = useState<readonly string[]>([]);
  const [hud, setHud] = useState<string | null>(null);
  /** 游戏声明的 HUD 动作表(RUN-04 W4-P3/D4-06):宿主渲染为按钮,点击经
   *  dispatchUiAction 把 ui.action 事件回投给游戏(动作 id 由游戏定义)。 */
  const [uiActions, setUiActions] = useState<readonly { id: string; label: string; enabled?: boolean }[]>([]);
  const [outcome, setOutcome] = useState<RunOutcomeView | null>(null);
  const runRef = useRef<import("../game/codeGameHost/codeGameSessionV2").CodeGameRunV2<Object3D> | null>(null);
  const stoppedRef = useRef(false);
  /**
   * C-14：运行期 overlay 变更（非空即已 fail-closed）。冻结实体集与屏幕上的 overlay
   * 是同一份冻结定义的两个投影；内容摘要一变，实体集就过期，必须显式不可用——
   * 绝不静默使用过期实体集。
   */
  const overlayFailClosedRef = useRef<string | null>(null);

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
    let settleTimer = 0;
    const finish = (next: CodeGameRunPhase, text: string | null): void => {
      if (!active) return;
      stoppedRef.current = true;
      setPhase(next);
      setMessage(text);
    };
    /**
     * P0-03：进入 settling。轮询与结算序列共用这一个入口——它只把面板切到「正在结算」，
     * 并给回执设一个上限；终态展示留给 onStop 里的回执。
     */
    const beginSettling = (text: string): void => {
      if (!active) return;
      setPhase("settling");
      setMessage(text);
      if (settleTimer) return;
      settleTimer = window.setTimeout(() => {
        if (!active) return;
        const view = describeUnsettledOutcome({ error: "settlement_timeout" });
        setOutcome(view);
        finish("finished", view.detail);
      }, SETTLE_TIMEOUT_MS);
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
        // RUN-04 W4-A(D4-03 候选 C):候选派生移入 startCodeGameRunV2——只在冻结
        // 进快照的那一份布局上派生并把身份绑到快照头(H3/I4-08)。这里只转发回
        // 调,绝不 .catch(() => []):派生失败必须显式终止 Run,绝不静默降级成
        // 「没有候选」(I4-06);空候选表仍由派生函数返回,是合法的显式结果。
        // RUN-02A：挂载启动时冻结的 Scene Overlay；无 overlay 旧 City 直接继续。
        // 损坏 / 身份不一致 fail-closed（不降级到空世界冒充成功）。
        const frozen = await loadRunnerFrozenWorld(options.boot);
        if (!active) return;
        // C-14：碰撞实体集绑定的 candidate 内容身份——实体集编译自这一份 definition。
        const overlayIdentity = frozen.candidate ? { sceneDigest: frozen.candidate.sceneDigest } : null;
        // C-14：运行期 overlay 一变（内容摘要不同），冻结实体集即过期 → fail-closed：
        // 停 Run 并把 physics 判为不可用，绝不静默使用过期实体集。
        const failClosedOverlay = (reason: string): void => {
          if (overlayFailClosedRef.current) return;
          overlayFailClosedRef.current = reason;
          stop("overlay_changed");
          finish("error", reason);
        };
        // C-14：发布 candidate 的唯一接缝——内容身份必须与实体集编译时一致。
        const publishCandidate = (candidate: WorldSceneCandidateProps | undefined): void => {
          const identity = candidate ? { sceneDigest: candidate.sceneDigest } : null;
          if (!overlayEntitySetIsCurrent(overlayIdentity, identity)) {
            failClosedOverlay("run_overlay_changed");
            return;
          }
          options.setWorldSceneCandidate?.(candidate);
        };
        if (frozen.candidate) {
          const candidate = frozen.candidate;
          const overlay = { status: "pending" as "pending" | "rendered" | "failed" };
          publishCandidate({
            ...candidate,
            onStatus: (status) => {
              if (status === "rendered" || status === "failed") overlay.status = status;
            },
            // C-14：W05 层渲染出的内容身份必须还是编译实体集时的那一份。
            onReceipt: (receipt) => {
              if (!overlayEntitySetIsCurrent(overlayIdentity, { sceneDigest: receipt.sceneDigest })) {
                failClosedOverlay("run_overlay_changed");
              }
              candidate.onReceipt?.(receipt);
            },
          });
          for (let attempt = 0; attempt < 240; attempt += 1) {
            if (overlay.status === "rendered" || overlay.status === "failed") break;
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          if (!active) return;
          if (overlay.status !== "rendered") throw new Error("run_city_scene_invalid");
        } else {
          publishCandidate(undefined);
        }
        // C-14：挂载期间就已 fail-closed（overlay 身份对不上）→ 不再启动 Run。
        if (overlayFailClosedRef.current) throw new Error(overlayFailClosedRef.current);
        // W-C（C-5 / C-6 / D-15）：Overlay 里作者**显式声明**的 collider 进冻结实体集。
        // 编译时机**晚于** overlay 挂载与 rendered——早于挂载编译的实体集不含用户造物（C-6）。
        // 模型对象绝不派生碰撞体（D-15）；没有 collider 时是空数组，不制造任何额外实体。
        const overlaySolids = frozen.candidate
          ? overlayPhysicsSolids(compileOverlaySceneSolids(frozen.candidate.definition))
          : [];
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
          deriveBattleSites,
          // W-C：Overlay 显式 collider（索引空间 = 布局单位）并入 sceneSolids 代理通道。
          physicsSolids: overlaySolids,
          // P1-03：冻结的世界身份参与正式结算核验（宿主冻结过就必须声明）。
          sceneDigest: frozen.sceneDigest,
          // P0-03：finalize 发出之前先进 settling。
          onSettling: () => beginSettling("本局已结束，正在向宿主确认终态…"),
          onStop: ({ reason, receipt, finalizeError }) => {
            if (!active) return;
            window.clearTimeout(settleTimer);
            // C-14：overlay 变更导致的 fail-closed 优先于结局展示——实体集已过期，
            // 这不是「挑战失败」，不能被结局面板盖掉。
            const failClosed = overlayFailClosedRef.current;
            if (failClosed) { finish("error", failClosed); return; }
            // RUN-02 Closeout：结局按**宿主结算回执**展示——不再按客户端自己的
            // success 展示；回执缺失 / 宿主不可达 / 方法未上线按未结算（中性文案）
            // 处理，原始 reason 只作次要细节。
            const view = describeSettlementOutcome(receipt, { reason, error: finalizeError });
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
            if (outcome === "active") return;
            if (outcome === "unconfirmed") { stop("authorization_unknown"); finish("error", "无法确认运行状态，已停止。"); return; }
            // P0-03：轮询只让本局停下并进入 settling。撤销 / 结束 / 过期的展示一律等宿主
            // 回执——旧口径会把正常通关（finalize 落成 finished）误判成撤销并触发重复停止。
            // 收尾由 run.stop() 的结算序列负责，这里不再重复调用 stopRunnerRun。
            stop(outcome === "revoked" ? "authorization_revoked" : "host_run_ended");
            beginSettling(outcome === "revoked"
              ? "运行授权已被撤销，正在向宿主确认终态…"
              : "运行已结束，正在向宿主确认终态…");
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
      window.clearTimeout(settleTimer);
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
      const run = runRef.current;
      const value = run?.telemetry().hud;
      const next = value ? JSON.stringify(value, null, 2) : null;
      setHud(previous => previous === next ? previous : next);
      const actions = run?.telemetry().actions ?? [];
      setUiActions(previous => (previous.length === actions.length && previous.every((a, i) => a.id === actions[i]?.id && a.enabled === actions[i]?.enabled) ? previous : actions));
    };
    read();
    const timer = window.setInterval(read, 100);
    return () => window.clearInterval(timer);
  }, [phase, granted]);

  const dispatchUiAction = useCallback((id: string): void => {
    runRef.current?.dispatchUiAction(id);
  }, []);
  return { phase, message, granted, hud, uiActions, dispatchUiAction, outcome };
}
