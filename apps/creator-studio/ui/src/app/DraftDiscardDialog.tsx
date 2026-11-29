import { useEffect, useRef } from "react";

export type DraftDiscardRequest = Readonly<{ action: string; proceed: () => void }>;

/**
 * 未保存草稿的显式确认。
 *
 * 之前的 5 秒二次点击和 window.confirm 都有同一个问题：在桌面 WebView 里
 * 原生 confirm 可能不可用，用户会卡在"永远无法离开当前作品"或"静默丢弃"两端；
 * 而双击确认把丢弃藏在第二次点击里。这里只做两件事：说清将要去哪、把焦点锁在
 * 取消/丢弃两个动作上，Esc 与遮罩点击都等于取消。
 */
export function DraftDiscardDialog(props: Readonly<{
  request: DraftDiscardRequest;
  onCancel: () => void;
  onDiscard: () => void;
}>) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  // 父组件每次渲染都会传新的 onCancel；effect 只挂一次，回调走 ref，
  // 否则 Host 心跳导致的父渲染会反复抢焦点、重挂 keydown。
  const cancelCallback = useRef(props.onCancel);
  cancelCallback.current = props.onCancel;
  useEffect(() => {
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); cancelCallback.current(); return; }
      if (event.key !== "Tab") return;
      const first = cancelRef.current, last = discardRef.current;
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      restoreRef.current?.focus();
    };
  }, []);
  return <div className="studio-dialog-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) props.onCancel(); }}>
    <section className="studio-dialog" role="dialog" aria-modal="true" aria-labelledby="studio-draft-title" aria-describedby="studio-draft-body">
      <h2 id="studio-draft-title">有未提交的草稿</h2>
      <p id="studio-draft-body">继续将{props.request.action}。当前作品里未保存的编辑会丢失；已保存的版本和 Host 台账不受影响。如需保留草稿，请取消并先在当前作品保存。</p>
      <div className="studio-dialog-actions">
        <button type="button" className="secondary" ref={cancelRef} onClick={props.onCancel}>取消，留在当前作品</button>
        <button type="button" ref={discardRef} onClick={props.onDiscard}>丢弃草稿并继续</button>
      </div>
    </section>
  </div>;
}
