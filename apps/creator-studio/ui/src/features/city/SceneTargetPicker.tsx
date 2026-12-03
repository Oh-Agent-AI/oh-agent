import { useEffect, useRef, useState } from "react";
import { nearestRoadTarget, type CityRoadLayoutV1 } from "@oh-agent/city-sdk/layout-adapter";

/** Studio 需要的最小拾取宿主口；CityEngine 以结构类型满足，不 import 引擎类。 */
type SceneTargetClick = Readonly<{
  pickedId: string | null;
  ground: Readonly<{ x: number; z: number }> | null;
  ray: Readonly<{
    origin: Readonly<{ x: number; y: number; z: number }>;
    direction: Readonly<{ x: number; y: number; z: number }>;
  }>;
}>;
type SceneTargetRepairHook = Readonly<{
  onSecondary(): void;
  onClick(click: SceneTargetClick): void;
}>;
export type SceneTargetEnginePort = Readonly<{
  currentLayout: CityRoadLayoutV1 | null;
  setCursor(cursor: string): void;
  setRepairHook(hook: SceneTargetRepairHook | null): void;
}>;

/** Mounted only for an isolated, generated authoring scene. */
export function SceneTargetPicker({ getEngine, onSelect }: {
  getEngine: () => SceneTargetEnginePort | null;
  onSelect: (target: string) => void;
}) {
  const [engine, setEngine] = useState<SceneTargetEnginePort | null>(null);
  const [hint, setHint] = useState("");
  const select = useRef(onSelect);
  select.current = onSelect;
  useEffect(() => {
    if (!engine) return;
    const cancel = () => { setEngine(null); setHint(""); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") cancel(); };
    engine.setCursor("crosshair");
    engine.setRepairHook({ onSecondary: cancel, onClick({ pickedId, ground }) {
      const road = !pickedId && ground && engine.currentLayout && nearestRoadTarget(engine.currentLayout, ground.x, ground.z);
      const target = pickedId ? `场景对象 ${pickedId}` : road ? `${road.kind === "edge" ? "道路" : "路口"} ${road.id}` : null;
      if (!target) { setHint("此处没有可关联的对象，请点击建筑、道路或场景对象"); return; }
      select.current(target);
      cancel();
    } });
    window.addEventListener("keydown", key);
    return () => { engine.setRepairHook(null); engine.setCursor(""); window.removeEventListener("keydown", key); };
  }, [engine]);
  return <div className="scene-target-picker"><button type="button" aria-pressed={!!engine} onClick={() => {
    if (engine) { setEngine(null); setHint(""); return; }
    const ready = getEngine();
    setEngine(ready);
    setHint(ready ? "点选建筑、道路或场景对象，Esc 取消" : "等待城市加载完成");
  }}>{engine ? "取消选择" : "关联场景对象"}</button>{hint && <span role="status">{hint}</span>}</div>;
}
