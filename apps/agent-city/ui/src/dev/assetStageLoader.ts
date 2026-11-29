import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { inspectGlbBytes, sha256Bytes, type ModelAssetRefV1, type SceneAssetRefV2 } from "@oh-agent/city-sdk";
import { createSceneFactoryModel } from "../engine/assets/sceneAssetFactories";

export interface AuthorizedStageGlb {
  readonly ref: ModelAssetRefV1;
  readonly bytes: Uint8Array;
}

export type ReadAuthorizedStageGlb = (ref: ModelAssetRefV1) => Promise<AuthorizedStageGlb | undefined>;

function identicalRef(expected: ModelAssetRefV1, resolved: ModelAssetRefV1): boolean {
  const { package: pkg } = resolved;
  return expected.assetId === resolved.assetId && expected.digest === resolved.digest
    && expected.package.id === pkg.id && expected.package.kind === pkg.kind
    && expected.package.version === pkg.version && expected.package.digest === pkg.digest;
}

function disposeGlb(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const bitmaps = new Set<ImageBitmap>();
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    geometries.add(node.geometry);
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    }
  });
  for (const texture of textures) {
    if (typeof ImageBitmap !== "undefined" && texture.image instanceof ImageBitmap) bitmaps.add(texture.image);
    texture.dispose();
  }
  for (const bitmap of bitmaps) bitmap.close();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
}

/** The injected reader belongs to the existing authorized asset import surface. References never become URLs. */
export async function loadStageAsset(asset: SceneAssetRefV2, readAuthorizedGlb?: ReadAuthorizedStageGlb) {
  if (asset.kind === "factory") {
    const model = createSceneFactoryModel(asset);
    if (!model.ok) throw new Error(model.diagnostics[0]?.code ?? "scene_v2_factory_unavailable");
    return model.value;
  }
  const { bytes } = await inspectStageGlb(asset.ref, readAuthorizedGlb);
  const model = await new GLTFLoader().parseAsync(bytes.buffer, "");
  let disposed = false;
  return { root: model.scene, animations: new Map<string, (deltaSeconds: number) => void>(), dispose() {
    if (disposed) return;
    disposed = true;
    model.scene.removeFromParent();
    disposeGlb(model.scene);
  } };
}

export async function inspectStageGlb(ref: ModelAssetRefV1, readAuthorizedGlb?: ReadAuthorizedStageGlb) {
  const authorized = await readAuthorizedGlb?.(structuredClone(ref));
  if (!authorized || !identicalRef(ref, authorized.ref)) throw new Error("asset_stage_glb_not_authorized");
  if (authorized.bytes.byteLength > 64 * 1024 * 1024) throw new Error("asset_stage_glb_size_invalid");
  const bytes = Uint8Array.from(authorized.bytes);
  const inspected = inspectGlbBytes(bytes);
  if (!inspected.ok) throw new Error(inspected.diagnostics[0]?.code ?? "asset_stage_glb_invalid");
  const digest = Array.from(sha256Bytes(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
  if (ref.digest !== `sha256:${digest}`) throw new Error("asset_stage_glb_digest_mismatch");
  return { bytes, inspection: inspected.value };
}
