import { type ReactNode } from "react";

export function WorkspaceContentDrawer({ open, onClose, children }: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return <section className="workspace-tool-panel" id="workspace-content" hidden={!open} aria-label="作品内容"
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); onClose(); }
    }}>
    <header className="workspace-content-header">
      <button type="button" className="secondary" onClick={onClose}>关闭内容</button>
    </header>
    <div className="workspace-content-body">{children}</div>
  </section>;
}
