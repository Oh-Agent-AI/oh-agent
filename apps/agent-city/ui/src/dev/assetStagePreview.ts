import type { CreatorAssetFactoryV1, SceneAssetRefV2 } from "@oh-agent/city-sdk";
import { AssetStage, type AssetStageView } from "@oh-agent/asset-runtime";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = new AssetStage(element("stage"));
const asset = element<HTMLSelectElement>("asset");
const time = element<HTMLInputElement>("time");
const play = element<HTMLButtonElement>("play");
const step = element<HTMLButtonElement>("step");
const speed = element<HTMLSelectElement>("speed");
const status = element("status");
const catalog: readonly CreatorAssetFactoryV1[] = stage.list();
const parameters = new Map<string, HTMLInputElement>();
let playing = false;

for (const item of catalog) {
  asset.add(new Option(item.name, `${item.id}/${item.version}`));
}

function selectedAsset() {
  return catalog.find(item => asset.value === `${item.id}/${item.version}`);
}

function refreshParameters(): void {
  const form = element("parameters");
  form.replaceChildren();
  parameters.clear();
  for (const [key, rule] of Object.entries(selectedAsset()?.parameterSchema.properties ?? {})) {
    const input = document.createElement("input");
    input.type = rule.type === "number" ? "number" : rule.type === "boolean" ? "checkbox" : key === "color" ? "color" : "text";
    if (rule.default !== undefined) input.value = String(rule.default);
    if (rule.type === "number") {
      input.step = "any";
      if (rule.minimum !== undefined) input.min = String(rule.minimum);
      if (rule.maximum !== undefined) input.max = String(rule.maximum);
    }
    if (rule.type === "boolean") input.checked = rule.default ?? false;
    const label = document.createElement("label");
    label.append(key === "color" ? "机身颜色" : key === "radiusMeters" ? "半径（米）" : key, input);
    form.append(label);
    parameters.set(key, input);
  }
}

function setPlayback(next: boolean): void {
  playing = next;
  stage.setPlayback(next, Number(speed.value));
  play.textContent = next ? "暂停" : "播放";
  play.setAttribute("aria-pressed", String(next));
}

function updateStats(): void {
  const state = stage.validate();
  if (playing && !state.playing) setPlayback(false);
  if (document.activeElement !== time) time.value = String(state.time);
  element("time-value").textContent = `${state.time.toFixed(2)} s`;
  play.disabled = step.disabled = time.disabled = !state.animation;
  element<HTMLButtonElement>("capture").disabled = !state.ready;
  const size = state.sizeMeters?.map(value => value.toFixed(2)).join(" × ") ?? "—";
  element("stats").textContent = [
    `尺寸 ${size} m`,
    `模型三角面 ${state.modelTriangles}`,
    `舞台 draw calls ${state.stageDrawCalls} · 三角面 ${state.stageTriangles}`,
    `GPU 几何 ${state.gpuGeometries} · 纹理 ${state.gpuTextures}`,
  ].join("\n");
}

async function preview(): Promise<void> {
  const item = selectedAsset();
  if (!item) return;
  const params: Record<string, boolean | number | string> = {};
  for (const [key, input] of parameters) {
    if (!input.reportValidity()) return;
    params[key] = input.type === "number" ? input.valueAsNumber : input.type === "checkbox" ? input.checked : input.value;
  }
  const ref: SceneAssetRefV2 = { kind: "factory", id: item.id, version: item.version, digest: item.digest, params };
  setPlayback(false);
  const loaded = await stage.preview(ref);
  status.textContent = loaded ? "" : stage.validate().diagnostic ?? "当前候选未加载。";
  updateStats();
}

asset.onchange = () => { refreshParameters(); void preview(); };
element<HTMLSelectElement>("view").onchange = event => stage.setView((event.currentTarget as HTMLSelectElement).value as AssetStageView);
element<HTMLInputElement>("guides").onchange = event => stage.setGuides((event.currentTarget as HTMLInputElement).checked);
element("apply").onclick = () => void preview();
element("unload").onclick = () => { setPlayback(false); stage.unload(); status.textContent = ""; updateStats(); };
play.onclick = () => setPlayback(!playing);
speed.onchange = () => setPlayback(playing);
async function seek(seconds: number): Promise<void> {
  setPlayback(false);
  if (!await stage.seek(seconds)) status.textContent = stage.validate().diagnostic ?? "";
  updateStats();
}
time.onchange = () => void seek(Number(time.value));
step.onclick = () => void seek(stage.validate().time + 1 / 60);
element("capture").onclick = async () => {
  try {
    const url = URL.createObjectURL(await stage.screenshot());
    const link = document.createElement("a");
    link.href = url;
    link.download = "asset-stage.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { status.textContent = error instanceof Error ? error.message : "截图失败"; }
};

// The local development entry exposes only the isolated stage operations.
Object.assign(window, { assetStage: stage });
refreshParameters();
void preview();
const statsTimer = window.setInterval(updateStats, 250);
window.addEventListener("pagehide", () => {
  window.clearInterval(statsTimer);
  stage.dispose();
}, { once: true });
