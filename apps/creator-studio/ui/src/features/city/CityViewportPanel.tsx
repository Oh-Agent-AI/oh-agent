import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { validateWorldPlanPatch, type CityInstanceV1, type CityProjectAssetCatalogV1, type CityWorldProfileV1, type SceneDraftV1 } from "@oh-agent/city-sdk";
import type { CityViewStatus, CityWorldSnapshot, Project, ProjectCityState } from "../../contracts/creatorStudio";
// 视口与 City 插件共享同一份引擎与装配管线，保证 Studio 看到的是同一座城市。
import { CityViewport, type PreparedCityBase, type WorldSceneCandidateProps } from "../../../../../agent-city/ui/src/viewport/CityViewport";
// 视口引擎契约单源自 city-sdk/viewport-engine；Layout/Model/Backdrop 经 PreparedCityBase 的
// 默认实例取真实引擎类型，叠加层对象与真实引擎一致（THREE.Object3D），Studio 不再 import
// engine/CityEngine，渲染实现仍归 CityViewport/真实引擎。
import type { ViewportEngine } from "@oh-agent/city-sdk/viewport-engine";
import type { Object3D } from "three";
import type { CityEntitySelection } from "@oh-agent/city-sdk/scene-runtime";
import type { EntityVerificationLevel, PreviewEntityReference, PreviewEntityReferenceStatus } from "../../contracts/previewContext";
import { PreviewEntityDiagnosticCard, type PreviewEntityDiagnosticState } from "../preview/PreviewEntityContext";
import type { ProjectSceneView } from "../preview/projectSceneView";

export type PreviewViewportSource = "base" | "draft" | "agent";
/**
 * Studio 侧的视口引擎实例化：泛型以真实引擎类型实例化（见上方 import 注释），保住
 * 预览基线（readScenePreviewBaseline → PreparedCityBase）、SceneTargetPicker 拾取 face
 * 与 collider overlay（useColliderViewport）的保真链路，不以 unknown 伪造。
 */
export type StudioViewportEngine = ViewportEngine<
  PreparedCityBase["layout"], PreparedCityBase["model"], PreparedCityBase["backdrop"], Object3D>;
import { CITY_GENERATOR_VERSION } from "@oh-agent/city-sdk/generator-version";
// 补丁契约单源自 city-sdk/plan-patch；规划补丁引擎本体仍归 agent-city。
import type { PlanPatchV1 } from "@oh-agent/city-sdk/plan-patch";

import { SceneTargetPicker } from "./SceneTargetPicker";
import { committedCityScene, selectCityScene } from "./committedCityScene";

export type AgentCityPreview = {
  patch?: PlanPatchV1;
  preparedBase?: PreparedCityBase;
  layoutDrift?: boolean;
  worldScene?: { scene: SceneDraftV1; assets: CityProjectAssetCatalogV1; files: ReadonlyMap<string, Uint8Array> };
  worldScenePreview?: boolean;
  worldSceneCandidate?: WorldSceneCandidateProps;
  seed: number;
  worldRevision: string;
  baseEngine: StudioViewportEngine | null;
  isolated: boolean;
  profile: CityWorldProfileV1;
};

export function CityViewportPanel(props: Readonly<{
  agentFeedback?: string | null;
  selectionScope: string;
  getProjectEngine: () => StudioViewportEngine | null;
  onSelectTarget: (target: string) => void;
  onEntitySelect: (selection: CityEntitySelection | null, source: PreviewViewportSource) => void;
  /** 关闭对象 Inspector；只清 UI 选区，不碰任何 Preview/任务状态。 */
  onClearSelection: () => void;
  selectedEntity: PreviewEntityReference | null;
  selectedEntityStatus: PreviewEntityReferenceStatus;
  selectedEntityVerification: EntityVerificationLevel;
  entityDiagnostic: PreviewEntityDiagnosticState;
  onFocusEntity: () => void;
  onInspectEntity: () => void;
  installedWorldView: CityWorldSnapshot | null;
  draftCityView: CityInstanceV1 | null;
  draftCityViewRef: RefObject<CityInstanceV1 | null>;
  draftEngineRef: RefObject<StudioViewportEngine | null>;
  draftViewStatusRef: RefObject<CityViewStatus>;
  draftViewFailureRef: RefObject<string | undefined>;
  recordCityDiagnostic: (city: CityInstanceV1, event: string, code?: string) => Promise<void>;
  projectCityKey: string | null;
  projectCity: ProjectCityState | null;
  project: Project | null;
  projectSceneView: ProjectSceneView | null;
  viewportSeed: number | null;
  viewportUnavailable: boolean;
  worldProfile: CityWorldProfileV1;
  focusSignal: number;
  busy: boolean;
  browserPreview: boolean;
  citySceneCandidate?: WorldSceneCandidateProps | null;
  agentCityPreview: AgentCityPreview | null;
  agentPreviewId: string | undefined;
  agentRevealSignal: number;
  onResetView: () => void;
  previewLocked: boolean;
  canLockPreview: boolean;
  onTogglePreviewLock: () => void;
  onCloseInstalledWorld: () => void;
  onCloseDraftCity: () => void;
  onOpenProject: () => void;
  onExportCitySource: () => void;
  onMessage: (message: string) => void;
  setBaseEngine: (engine: StudioViewportEngine | null, isolated?: boolean) => void;
  setAgentEngine: (engine: StudioViewportEngine | null) => void;
  setBaseStatus: (status: CityViewStatus) => void;
  commitPatchRef: RefObject<(patch: PlanPatchV1) => void>;
  onAgentViewportStatus: (status: CityViewStatus, code?: string) => void;
}>) {
  const {
    installedWorldView, draftCityView, draftCityViewRef, draftEngineRef, draftViewStatusRef, draftViewFailureRef,
    recordCityDiagnostic, projectCityKey, projectCity, project, projectSceneView, viewportSeed, viewportUnavailable, worldProfile, focusSignal, busy, browserPreview,
    agentCityPreview, citySceneCandidate, agentPreviewId, onResetView, onCloseInstalledWorld, onCloseDraftCity, onOpenProject, onExportCitySource, onMessage,
    setBaseEngine, setAgentEngine, setBaseStatus, commitPatchRef, onAgentViewportStatus,
    onEntitySelect, selectedEntity, selectedEntityStatus, selectedEntityVerification, entityDiagnostic, onFocusEntity, onInspectEntity,
  } = props;
  const messageRef = useRef(onMessage);
  messageRef.current = onMessage;
  const committedDraft = useMemo(() => {
    if (!draftCityView) return undefined;
    const layer = committedCityScene(draftCityView, installedWorldView);
    return layer && { ...layer, onStatus: (status: "rendered" | "failed" | "stale", code?: string) => {
      if (status === "failed") messageRef.current(`已保存的城市实体加载失败${code ? `（${code}）` : ""}，请检查资产和场景诊断。`);
      else if (status === "rendered") messageRef.current("已保存的城市实体已加载并渲染。");
    } };
  }, [draftCityView, installedWorldView]);
  const committedProject = useMemo(() => {
    if (!projectCity?.city) return undefined;
    const layer = committedCityScene(projectCity.city, projectCity.worldScene);
    return layer && { ...layer, onStatus: (status: "rendered" | "failed" | "stale", code?: string) => {
      if (status === "failed") messageRef.current(`已保存的城市实体加载失败${code ? `（${code}）` : ""}，请检查资产和场景诊断。`);
      else if (status === "rendered") messageRef.current("已保存的城市实体已加载并渲染。");
    } };
  }, [projectCity]);
  const draftScene = draftCityView ? selectCityScene(draftCityView, committedDraft, citySceneCandidate) : undefined;
  const projectWorldScene = projectCity?.city ? selectCityScene(projectCity.city, committedProject, citySceneCandidate) : undefined;
  const comparisonEngine = useRef<StudioViewportEngine | null>(null);
  const initializedComparison = useRef<StudioViewportEngine | null>(null);
  const [baseForPreview, setBaseForPreview] = useState<string | null>(null);
  useEffect(() => { setBaseForPreview(null); }, [props.agentRevealSignal]);
  const showBase = !!agentPreviewId && baseForPreview === agentPreviewId;
  // A live W05 candidate is pickable even when the project City also has a
  // fixed world package; without a candidate the base world remains read-only.
  const canPick = !installedWorldView && !agentCityPreview && !!props.selectionScope &&
    (!!draftCityView || (!!projectCityKey && projectCity?.key === projectCityKey && !!projectCity.city
      && (!projectCity.worldScene || !!props.citySceneCandidate)));
  const scopedProjectPatch = projectCity?.city ? project?.cityPatch ?? projectCity.city.planPatch : null;
  const isolatedPatchResult = projectCityKey && projectCity?.key === projectCityKey && projectCity.city && scopedProjectPatch
    ? validateWorldPlanPatch(scopedProjectPatch, projectCity.city.seed, CITY_GENERATOR_VERSION) : null;
  return <section className="viewport" aria-label="City 实时视口">
    <div className="viewport-head">
      <div className="viewport-head-title"><span className="section-title">城市视图</span><span className="viewport-hint">拖动旋转 · 滚轮缩放</span></div>
      <div className="viewport-head-actions">
        {canPick && <SceneTargetPicker key={props.selectionScope} getEngine={() => draftCityView
          ? draftViewStatusRef.current === "ready" ? draftEngineRef.current : null
          : props.getProjectEngine()} onSelect={props.onSelectTarget} />}
        {agentCityPreview && agentPreviewId && <button type="button" className="secondary preview-compare" aria-pressed={showBase}
          onClick={() => {
            const base = agentCityPreview.baseEngine, preview = comparisonEngine.current;
            if (base && preview) (showBase ? preview : base).copyOrbitViewFrom(showBase ? base : preview);
            setBaseForPreview(showBase ? null : agentPreviewId);
          }}>{showBase ? "查看 Agent 修改" : "查看修改前"}</button>}
        <button className="secondary" aria-pressed={props.previewLocked} disabled={!props.previewLocked && !props.canLockPreview} onClick={props.onTogglePreviewLock}>{props.previewLocked ? "解锁 Preview" : "锁定 Preview"}</button>
        <button className="secondary reset-view" onClick={onResetView}>重置视角</button>
      </div>
    </div>
    <div className="viewport-base">{installedWorldView && "defaultSeed" in installedWorldView.manifest.entry ? <div className="viewport-frame"><CityViewport key={draftCityView ? `${draftCityView.cityId}:${draftCityView.revision}:${installedWorldView.manifest.contentDigest}` : installedWorldView.manifest.contentDigest} seed={installedWorldView.manifest.entry.defaultSeed} worldProfile={installedWorldView.profile} isolatedDraft isolatedProjectPatch={installedWorldView.patch as PlanPatchV1 | null} worldScene={installedWorldView} worldSceneCandidate={draftScene} onEntitySelect={selection => onEntitySelect(selection, "draft")} registerProbe={false} onEngineChange={engine => { if (draftCityView && draftCityViewRef.current === draftCityView) draftEngineRef.current = engine; }} onViewportStatus={(status, code) => {
      if (draftCityView) {
        draftViewStatusRef.current = status; draftViewFailureRef.current = code;
        void recordCityDiagnostic(draftCityView, status === "ready" ? "view_ready" : status === "failed" ? "view_failed" : "view_started", code);
        if (status === "ready") onMessage(`独立城市 ${draftCityView.name} 的固定世界包场景已加载；场景碰撞和玩法尚未启用。`);
        else if (status === "failed") onMessage(`独立城市世界包预览失败（${code ?? "content_preview_failed"}）。`);
      } else if (status === "ready") onMessage("世界包只读预览已加载；场景碰撞和玩法尚未启用。");
      else if (status === "failed") onMessage(`世界包预览失败（${code ?? "content_preview_failed"}）。`);
    }} /><div className="viewport-savebar" role="status">{draftCityView ? `独立城市 ${draftCityView.name} · 固定世界包 · 只读预览` : "世界包只读预览"} · 场景碰撞和玩法未启用 <button onClick={onCloseInstalledWorld}>返回项目视图</button></div></div> : draftCityView ? <div className="viewport-frame"><CityViewport key={`${draftCityView.cityId}:${draftCityView.revision}`} seed={draftCityView.seed} worldProfile={draftCityView.profile} isolatedDraft isolatedProjectPatch={(draftCityView.planPatch ?? null) as PlanPatchV1 | null} worldSceneCandidate={draftScene} focusSignal={focusSignal} onEntitySelect={selection => onEntitySelect(selection, "draft")}
      onEngineChange={engine => { if (draftCityViewRef.current === draftCityView) draftEngineRef.current = engine; }}
      onViewportStatus={(status, code) => { if (draftCityViewRef.current === draftCityView) {
        draftViewStatusRef.current = status; draftViewFailureRef.current = code;
        if (status === "ready") { void recordCityDiagnostic(draftCityView, "view_ready"); onMessage(`独立城市 ${draftCityView.name}（版本 ${draftCityView.revision}）已加载，可进行只读预览。`); }
        else if (status === "failed") {
          const safeCode = code?.includes("planning-outcome-failed") ? "planning_outcome_failed" : code?.startsWith("engine_initialization_failed") ? "engine_initialization_failed" : "layout_preparation_failed";
          void recordCityDiagnostic(draftCityView, "view_failed", safeCode); onMessage(`独立城市预览加载失败${code ? `（${code}）` : ""}。`);
        }
      } }} />
      <div className="viewport-savebar" role="status">独立城市只读预览 · {draftCityView.name} · 版本 {draftCityView.revision} <button disabled={busy || browserPreview} onClick={onExportCitySource}>导出城市源码…</button> <button onClick={onCloseDraftCity}>返回项目视图</button></div></div>
      : projectCityKey ? (projectCity?.key !== projectCityKey
        ? <div className="empty viewport-empty">正在读取项目绑定的城市…</div>
        : projectCity.city && isolatedPatchResult && !isolatedPatchResult.ok ? <div className="empty viewport-empty">城市编辑补丁无效或与当前生成器不兼容，无法安全预览。</div>
        : projectCity.city ? <div className="viewport-frame"><CityViewport key={`${projectCityKey}:${projectCity.worldScene?.manifest.contentDigest ?? "generated"}`} seed={projectCity.city.seed} worldProfile={projectCity.city.profile} isolatedDraft isolatedProjectPatch={projectCity.worldScene?.patch as PlanPatchV1 | null ?? (isolatedPatchResult?.ok ? isolatedPatchResult.value as unknown as PlanPatchV1 : null)} worldScene={projectSceneView ?? projectCity.worldScene} worldScenePreview={!!projectSceneView} worldSceneCandidate={projectWorldScene} focusSignal={focusSignal} onEntitySelect={selection => onEntitySelect(selection, "base")} onEngineChange={engine => setBaseEngine(engine, true)} onViewportStatus={setBaseStatus} />
          <div className="viewport-savebar" role="status">独立城市只读预览{projectCity.worldScene ? " · 已恢复固定世界包场景" : ""}{projectCity.error ? ` · 世界包场景不可用（${projectCity.error}）` : ""} · 城市编辑尚不可用</div></div>
        : <div className="empty viewport-empty">{projectCity.error}</div>)
      : viewportSeed !== null
      ? <div className="viewport-frame"><CityViewport seed={viewportSeed} worldProfile={worldProfile} editable={!!project} focusSignal={focusSignal}
          worldScene={projectSceneView ?? undefined} worldScenePreview={!!projectSceneView} onEntitySelect={selection => onEntitySelect(selection, "base")}
          projectPatch={(project?.cityPatch ?? null) as PlanPatchV1 | null} onPatchCommit={patch => commitPatchRef.current(patch)}
          onEngineChange={setBaseEngine} onViewportStatus={setBaseStatus} />{!project && <div className="viewport-welcome"><div className="welcome-card"><span className="welcome-kicker">YOUR CITY, YOUR IDEAS</span><h2>从一座城市开始创作</h2><p>打开已有项目，或选择一个玩法模板创建新项目。</p><button onClick={onOpenProject}>创建模板 Game 项目</button></div></div>}</div>
      : <div className="empty viewport-empty">{viewportUnavailable
        ? "当前项目没有绑定的 City 布局快照，视口无法恢复它编辑的城市。请在 City 中重新生成道路地图后新建项目。"
        : "先打开 City 生成道路地图，这里会显示同一座实时城市。"}</div>}</div>
    {props.agentFeedback && <div className="viewport-agent-feedback" role="status">{props.agentFeedback}</div>}
    {agentCityPreview && <div aria-hidden={showBase} style={{ visibility: showBase ? "hidden" : "visible" }} className="viewport-frame viewport-agent-preview"><CityViewport key={agentPreviewId} seed={agentCityPreview.seed} preparedBase={agentCityPreview.preparedBase} worldProfile={agentCityPreview.profile} isolatedDraft={agentCityPreview.isolated} previewPatch={agentCityPreview.patch} worldScene={agentCityPreview.worldScene} worldScenePreview={agentCityPreview.worldScenePreview} worldSceneCandidate={agentCityPreview.worldSceneCandidate} registerProbe="agent-preview" focusSignal={focusSignal}
      onEntitySelect={selection => onEntitySelect(selection, "agent")}
      onEngineChange={engine => { comparisonEngine.current = engine; setAgentEngine(engine); }} onViewportStatus={(status, code) => {
        const engine = comparisonEngine.current;
        if (status === "ready" && engine && agentCityPreview.baseEngine && initializedComparison.current !== engine) {
          engine.copyOrbitViewFrom(agentCityPreview.baseEngine);
          initializedComparison.current = engine;
        }
        onAgentViewportStatus(status, code);
      }} />
      <div className="viewport-savebar" role="status">Agent 临时预览{agentCityPreview.layoutDrift ? " · 使用当前城市视图，项目绑定布局较旧" : ""}</div></div>}
    {selectedEntity && <PreviewEntityDiagnosticCard reference={selectedEntity} status={selectedEntityStatus} verification={selectedEntityVerification} diagnostic={entityDiagnostic}
      onInspect={onInspectEntity} onFocus={onFocusEntity} onClear={props.onClearSelection} />}
  </section>;
}
