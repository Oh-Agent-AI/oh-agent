import { useEffect, useRef, useState } from "react";
import type { CityEngine, AcceptanceViewReadout } from "../engine/CityEngine";

/** 仅验收：角落读数 + 实体中心十字标记。开关关闭时调用方不渲染本组件。 */
export function AcceptanceOverlayHud({ engine, label, sceneDigest, focusEntityId, distanceUnits = 60 }: {
  engine: () => CityEngine | null;
  label: string;
  sceneDigest: string | null;
  focusEntityId: string | null;
  distanceUnits?: number;
}) {
  const [readout, setReadout] = useState<AcceptanceViewReadout | null>(null);
  const engineGetter = useRef(engine);
  engineGetter.current = engine;
  useEffect(() => {
    let timer: number | undefined;
    let attached: CityEngine | null = null;
    const tick = () => {
      const current = engineGetter.current();
      if (current && current !== attached) {
        attached = current;
        current.setAcceptanceView({ entityId: focusEntityId, distanceUnits });
      }
      if (attached) setReadout(attached.acceptanceViewReadout());
      timer = window.setTimeout(tick, 500);
    };
    tick();
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      attached?.setAcceptanceView(null);
    };
  }, [focusEntityId, distanceUnits]);
  const fmt = (v: { x: number; y: number; z: number } | null | undefined) => v ? "(" + v.x + ", " + v.y + ", " + v.z + ")" : "—";
  return <>
    <div data-acceptance-hud={label} style={{
      position: "fixed", left: 8, bottom: 56, zIndex: 2147483000, pointerEvents: "none",
      background: "rgba(0,0,0,0.72)", color: "#fff", font: "12px/1.45 ui-monospace, monospace",
      padding: "6px 8px", borderRadius: 6, maxWidth: 560,
    }}>
      <div><b>ACCEPTANCE {label}</b> · overlay {sceneDigest ? sceneDigest.slice(0, 22) : "none"}</div>
      <div>entity {readout?.entityId ?? focusEntityId ?? "—"} · {readout?.found ? "found" : "not found"}</div>
      <div>center units {fmt(readout?.worldUnits)} · meters {fmt(readout?.meters)}</div>
      <div>screen px {readout?.screen ? "(" + readout.screen.x + ", " + readout.screen.y + ")" : "—"} · norm {readout?.screen ? "(" + readout.screen.nx + ", " + readout.screen.ny + ")" : "—"} · canvas {readout ? readout.canvas.width + "×" + readout.canvas.height : "—"}</div>
      <div>camera {readout?.camera ? "(" + readout.camera.position.join(", ") + ") fov " + readout.camera.fov : "—"}</div>
    </div>
    {readout?.screen && <div aria-hidden style={{
      position: "fixed", left: readout.screen.x + readout.canvasOffset.left - 14, top: readout.screen.y + readout.canvasOffset.top - 14, width: 28, height: 28, zIndex: 2147483000,
      pointerEvents: "none", border: "2px solid #ff3bd4", borderRadius: "50%", boxSizing: "border-box",
    }} />}
  </>;
}
