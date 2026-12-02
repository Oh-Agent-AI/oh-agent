import { useEffect, useRef, useState } from "react";
import { AssetStage } from "@oh-agent/asset-runtime";
import { modelViewSource } from "./modelViewSource";
import type { ProjectSceneView } from "./projectSceneView";
import "./modelView.css";

/** A separate renderer owns its camera and GLB resources; it never issues City receipts. */
export function ModelView({ scene, city }: { scene: ProjectSceneView | null; city: unknown }) {
  const container = useRef<HTMLDivElement>(null);
  const stage = useRef<AssetStage | null>(null);
  const [selected, setSelected] = useState(0);
  const [status, setStatus] = useState("");
  const models = modelViewSource(city, scene);
  // 渲染器归挂载期所有：资产读取经 ref 取最新 scene，effect 不得依赖
  // scene/selected——曾经的写法把 WebGL 上下文和全部 GLB 资源跟着「切换下拉框」
  // 一起销毁重建，这正是 ModelView 的 renderer 生命周期缺陷。
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  useEffect(() => {
    if (!container.current) return;
    const instance = new AssetStage(container.current, async ref => {
      const live = sceneRef.current;
      const entry = live?.assets.entries.find(item => item.assetId === ref.assetId && item.sha256 === ref.digest);
      const bytes = entry && live?.files.get(entry.relativePath);
      return bytes ? { ref, bytes } : undefined;
    });
    stage.current = instance;
    return () => { stage.current = null; instance.dispose(); };
  }, []);
  useEffect(() => {
    const model = models[selected];
    if (!model || !stage.current) { setStatus("没有可预览的模型"); return; }
    let live = true;
    setStatus("正在加载模型…");
    void stage.current.preview(model.ref).then(ok => {
      if (live) setStatus(ok ? "模型已加载" : "模型加载失败，请检查资源授权和完整性");
    });
    return () => { live = false; };
  }, [scene, city, selected]);
  return <section aria-label="模型视图" className="model-view">
    <label>模型 <select value={selected} onChange={event => setSelected(Number(event.target.value))} disabled={!models.length}>
      {models.map((model, index) => <option key={model.id} value={index}>{model.id}</option>)}
    </select></label>
    <p role="status">{models.length ? status : "打开包含模型的城市或项目以预览。"}</p>
    <div ref={container} className="model-view-stage" />
  </section>;
}
