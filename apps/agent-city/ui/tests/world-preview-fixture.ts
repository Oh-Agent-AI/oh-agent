import * as THREE from "three";
import { OFFICIAL_ASSET_FACTORIES_V1, type SceneDraftV2 } from "@oh-agent/city-sdk";
import { AssetInstanceManager } from "../src/engine/world/assetInstanceManager";
import { createAssetResolver } from "../src/engine/world/assetSources";
import { normalizeWorldScene } from "../src/engine/world/sceneDefinition";
import { WorldPreviewSession } from "../src/engine/world/worldPreviewSession";

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(800, 600);
document.body.appendChild(renderer.domElement);
const world = new THREE.Scene();
world.background = new THREE.Color("#99bfe1");
world.add(new THREE.HemisphereLight(0xffffff, 0x304050, 2));
const camera = new THREE.PerspectiveCamera(50, 800 / 600, 0.1, 1000);
camera.position.set(0, 45, 80); camera.lookAt(0, 15, 0);
const layer = new THREE.Group(); world.add(layer);
const manager = new AssetInstanceManager(createAssetResolver({}));
const scope = { cityId: "city-test", editorSessionId: "edit-test", viewRole: "candidate" as const, previewId: "preview-test" };
const preview = new WorldPreviewSession({ root: layer, scope, assets: manager });
const factory = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
const definition = (color = "#c8452c"): SceneDraftV2 => ({ schemaVersion: 2, paths: [], objects: [0, 1, 2].map(index => ({
  id: `plane-${index}`, kind: "model" as const,
  asset: { kind: "factory" as const, id: factory.id, version: factory.version, digest: factory.digest,
    params: { color: index === 1 ? color : "#c8452c", radiusMeters: 2 } },
  transform: { positionMeters: { x: 0, y: 30, z: 0 }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  components: { motion: { kind: "orbit" as const, centerMeters: { x: (index - 1) * 22, y: 30, z: 0 }, radiusMeters: 8,
    speedMetersPerSecond: 5 + index, phaseRadians: 0, orientToPath: true },
    animation: { id: "propeller", version: "1", enabled: true } },
})) });
let raf = 0;
let last = performance.now();
const tick = (now: number) => {
  const delta = Math.max(0, Math.min((now - last) / 1000, 0.1)); last = now;
  preview.renderFrame(delta, () => renderer.render(world, camera));
  raf = requestAnimationFrame(tick);
};
raf = requestAnimationFrame(tick);
const api = {
  async apply(color: string, revision: string) {
    const scene = definition(color);
    return preview.reconcile({ scope, baseRevision: "base", candidateRevision: revision,
      sceneDigest: normalizeWorldScene(scene).sceneDigest, definition: scene });
  },
  inspect() {
    return { children: layer.children.map(child => {
      const textures = new Set<string>();
      child.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) if (material instanceof THREE.MeshStandardMaterial && material.map) textures.add(material.map.uuid);
      });
      return { id: child.name, uuid: child.uuid, textures: [...textures].sort(),
        position: child.children[0]!.getWorldPosition(new THREE.Vector3()).toArray() };
    }),
      calls: renderer.info.render.calls, geometries: renderer.info.memory.geometries,
      camera: camera.position.toArray(), stats: preview.stats() };
  },
  dispose() { cancelAnimationFrame(raf); preview.dispose(); renderer.render(world, camera);
    const stats = preview.stats(); const geometries = renderer.info.memory.geometries;
    renderer.dispose(); return { stats, geometries, children: layer.children.length }; },
};
Object.assign(window, { worldPreviewTest: api });
