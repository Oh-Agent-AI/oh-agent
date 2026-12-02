import { useEffect, useRef, useState, type ReactNode } from "react";
import type { WorkspaceAction, WorkspaceStep } from "./workspaceNextStep";
import { workspaceAreaProps } from "../workspace/workspaceFocus";
import "./workspacePreview.css";

const tabs = { city: "城市", model: "模型", game: "玩法", story: "剧情", tests: "测试" } as const;
type ContentTab = Exclude<keyof typeof tabs, "tests">;
export type PreviewBadge = Readonly<{ label: string; tone: "candidate" | "locked" | "saved" }>;

export function WorkspacePreview({ children, title, saveStatus, badge, step, busy, hasProject, browserPreview, playtest, diagnostics, releaseRequest, contentOpen, contentTab, onCloseContent, toolPanel, onAction, onOpenContent, onOpenTests, focus, onToggleFocus, onShowChat }: Readonly<{
  children: ReactNode;
  contentOpen: boolean;
  contentTab: ContentTab;
  onCloseContent: () => void;
  toolPanel?: ReactNode;
  title: string;
  saveStatus: string | null;
  badge?: PreviewBadge;
  step: WorkspaceStep;
  busy: boolean;
  hasProject: boolean;
  browserPreview: boolean;
  releaseRequest: number;
  playtest: ReactNode;
  diagnostics: ReactNode;
  onAction: (action: Exclude<WorkspaceAction, "details">) => void;
  onOpenContent: (tab: ContentTab) => void;
  onOpenTests: () => void;
  /** 布局模式：preview = 收起 Session 与对话，预览占满（设计基线 §1）。 */
  focus: "balanced" | "preview";
  onToggleFocus: () => void;
  /** ≤700px 单栏时切回对话；宽屏不渲染入口。 */
  onShowChat?: () => void;
}>) {
  const [open, setOpen] = useState<"playtest" | "diagnostics" | null>(null);
  const previewHeading = useRef<HTMLDivElement>(null);
  const contentWasOpen = useRef(contentOpen);
  useEffect(() => {
    if (contentOpen) setOpen(null);
    if (!contentOpen && contentWasOpen.current && document.activeElement === document.body) previewHeading.current?.focus();
    contentWasOpen.current = contentOpen;
  }, [contentOpen]);
  const details = useRef<HTMLDivElement>(null);
  const handledRelease = useRef(releaseRequest);
  useEffect(() => {
    if (handledRelease.current === releaseRequest) return;
    handledRelease.current = releaseRequest;
    if (hasProject) { setOpen("playtest"); window.requestAnimationFrame(() => details.current?.focus()); }
  }, [releaseRequest, hasProject]);
  const drawer = contentOpen ? null : open;
  const action = step.action;
  const activeTab = contentOpen ? contentTab : drawer === "playtest" ? "game" : drawer === "diagnostics" ? "tests" : "city";
  const selectTab = (tab: keyof typeof tabs) => {
    if (tab === "tests") { onOpenTests(); setOpen("diagnostics"); return; }
    setOpen(null);
    onOpenContent(tab);
  };
  const evidence = step.evidence ?? (browserPreview ? "浏览器场景预览 · 合成数据" : hasProject ? "试玩使用固定版本" : "");
  return <section className="workspace-preview" {...workspaceAreaProps("preview", 2, "游戏预览工作区")}>
    <div ref={previewHeading} tabIndex={-1} className="workspace-preview-heading">
      <div className="workspace-preview-identity">
        <strong title={title}>{title}</strong>
        {badge && <span className={`preview-badge ${badge.tone}`}>{badge.label}</span>}
        {saveStatus && <small>{saveStatus}</small>}
      </div>
      <span role="status">{step.status}</span>
      {action && step.label && <button className="workspace-next-action" type="button" disabled={busy}
        onClick={() => {
          if (action !== "details") { onAction(action); return; }
          onCloseContent();
          setOpen("playtest");
          window.requestAnimationFrame(() => details.current?.focus());
        }}>{step.label}</button>}
      {focus !== "preview" && <button className="workspace-mobile-chat" type="button" onClick={onShowChat}>对话</button>}
      <button className="workspace-focus-toggle" type="button" aria-pressed={focus === "preview"}
        onClick={onToggleFocus}>{focus === "preview" ? "返回三栏" : "全屏预览"}</button>
    </div>
    <div className="workspace-preview-tabs" role="tablist" aria-label="作品工作区">
      {(Object.keys(tabs) as (keyof typeof tabs)[]).map(tab => <button key={tab} type="button" role="tab" aria-selected={activeTab === tab}
        onClick={() => selectTab(tab)}>{tabs[tab]}</button>)}
      <span className="preview-evidence" title={evidence}>{evidence}</span>
    </div>
    <div className="workspace-preview-canvas">{children}</div>
    {toolPanel}
    <div ref={details} tabIndex={-1} id="workspace-preview-details" className="workspace-preview-details" hidden={!drawer}>
      {drawer === "playtest" && playtest}
      {drawer === "diagnostics" && diagnostics}
    </div>
  </section>;
}
