import * as THREE from "three";
import type { EntitySnapshotV1 } from "@oh-agent/city-game-sdk";
import type { CameraPortV1, RenderPortV1 } from "@oh-agent/city-game-sdk/host";
import { m } from "@oh-agent/city-sdk/scale";
import type { CodeGameAssetV1 } from "@oh-agent/city-game-sdk/protocol";
import { GameSdkError } from "@oh-agent/city-game-sdk/protocol";
import type {
  CodeGameRenderV1,
  CodeGameSceneLeaseV1,
} from "./codeGameSession";

/**
 * P0 visual ownership for code games. One group is attached to the City scene
 * through the scene lease; every run-owned entity becomes an object inside it.
 *
 * Assets are preloaded once, before the run starts: `spawn()` is synchronous by
 * contract, so a GLB fetch inside it would either block a frame or force the
 * host to expose an async entity API. The loader is injectable so the unit test
 * does not need a browser fetch and the City can later reuse an asset cache.
 *
 * Clones share the template's geometry/material. Disposing per clone would
 * corrupt every other entity built from the same GLB; resources are released
 * once, when the whole render is disposed.
 */

export type CodeGameAssetLoaderV1 = (url: string) => Promise<THREE.Object3D>;

export type ThreeCodeGameRenderOptionsV1 = Readonly<{
  assets: readonly CodeGameAssetV1[];
  /** Absolute base URL; manifest asset paths are workspace-relative. */
  assetBaseUrl: string;
  /** Sealed in-memory bytes keyed by manifest asset id; when supplied, no URL fallback is allowed. */
  assetBytes?: Readonly<Record<string, Uint8Array>>;
  /** Test seam. Defaults to GLTFLoader over `assetBaseUrl`. */
  loadModel?: CodeGameAssetLoaderV1;
}>;

export async function createThreeCodeGameRender(
  lease: CodeGameSceneLeaseV1<THREE.Object3D>,
  options: ThreeCodeGameRenderOptionsV1,
): Promise<CodeGameRenderV1<THREE.Object3D>> {
  const loader = options.loadModel ?? loadGlb;
  const templates = new Map<string, THREE.Object3D>();
  const models = options.assets.filter((asset) => asset.type === "model/glb");
  await Promise.all(
    models.map(async (asset) => {
      const url = new URL(asset.path, options.assetBaseUrl).href;
      try {
        const bytes = options.assetBytes?.[asset.id];
        if (options.assetBytes && !bytes) throw new Error("sealed asset bytes are missing");
        templates.set(asset.id, bytes ? await loadGlbBytes(bytes) : await loader(url));
      } catch (error) {
        throw new GameSdkError(
          "game_asset_invalid",
          `Failed to load "${asset.id}" from ${url}: ${error instanceof Error ? error.message : String(error)}`,
          "prepare",
        );
      }
    }),
  );

  const group = new THREE.Group();
  group.name = "code-game";
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0369a1,
    emissiveIntensity: 0.9,
    roughness: 0.5,
    metalness: 0.08,
  });
  const meshes = new Map<string, THREE.Object3D>();
  const snapshots = new Map<string, EntitySnapshotV1>();
  let focus: string | null = null;
  let disposed = false;

  lease.attach([group]);

  // A code game does not own the City's orbit camera. Put the camera behind
  // the first run-owned entity and keep it there while that entity moves, so a
  // preview actually shows the game instead of a distant skyline.
  //
  // This implicit follow is the **fallback**: as soon as the game takes the
  // SDK camera face (`camera.follow`), the explicit request wins and the
  // fallback stands down (RUN-02 W-D: one camera, owned by the host).
  const follow = (entity: EntitySnapshotV1): void => {
    if (!lease.setCamera) return;
    const [x, y, z] = entity.transform.position;
    lease.setCamera({
      position: [x + 10, y + 7, z + 10],
      target: [x, y, z],
      up: [0, 1, 0],
      fov: 55,
    });
  };

  // --- SDK camera face (RUN-02 W-D) ---------------------------------------
  // The game asks the camera to follow a **named** entity; the host owns the
  // chase kernel. `release()` is idempotent: the SDK calls it once more when
  // the run ends, and the City restores its own view when the scene lease is
  // released.
  type CameraControl = Readonly<{ entityId: string; distanceMeters: number; heightMeters: number }>;
  let cameraControl: CameraControl | null = null;
  let cameraReleased = false;
  let lastPose: { position: readonly [number, number, number]; fov: number } | null = null;

  const snapshotOf = (entityId: string): EntitySnapshotV1 | undefined => snapshots.get(entityId);

  const applyCamera = (entity: EntitySnapshotV1): void => {
    if (!lease.setCamera || !cameraControl) return;
    const [x, y, z] = entity.transform.position;
    // The SDK camera options are metres; the City scene is layout units.
    const distance = m(cameraControl.distanceMeters);
    const height = m(cameraControl.heightMeters);
    const position: [number, number, number] = [x + distance, y + height, z + distance];
    lastPose = { position, fov: 55 };
    lease.setCamera({ position, target: [x, y, z], up: [0, 1, 0], fov: 55 });
  };

  const camera: CameraPortV1 = Object.freeze({
    follow(entityId: string, options: Readonly<{ mode?: string; distanceMeters?: number; heightMeters?: number; damping?: number; collisionAvoidance?: boolean }>) {
      if (cameraReleased || disposed) return;
      cameraControl = {
        entityId,
        distanceMeters: options.distanceMeters ?? 20,
        heightMeters: options.heightMeters ?? 14,
      };
      const entity = snapshotOf(entityId);
      if (entity) applyCamera(entity);
    },
    release() {
      if (cameraReleased) return;
      // The game gave the camera back: the host stops driving it (the implicit
      // follow stands down as well) and restores its own view when the scene
      // lease is released.
      cameraReleased = true;
      cameraControl = null;
    },
    lookAt(target: Readonly<{ entityId?: string; offset?: readonly [number, number, number] }>) {
      if (cameraReleased || disposed || !lease.setCamera) return;
      const entity = target.entityId ? snapshotOf(target.entityId) : undefined;
      if (!entity && !target.offset) return;
      const base = entity?.transform.position;
      const point: [number, number, number] = base
        ? [
          base[0] + (target.offset?.[0] ?? 0),
          base[1] + (target.offset?.[1] ?? 0),
          base[2] + (target.offset?.[2] ?? 0),
        ]
        : [0, 0, 0];
      const position = lastPose?.position ?? point;
      lease.setCamera({ position, target: point, up: [0, 1, 0], fov: lastPose?.fov ?? 55 });
    },
  });

  const apply = (object: THREE.Object3D, entity: EntitySnapshotV1): void => {
    const { position, rotation, scale } = entity.transform;
    object.position.set(position[0], position[1], position[2]);
    if (rotation) object.rotation.set(rotation[0], rotation[1], rotation[2]);
    if (scale) object.scale.set(scale[0], scale[1], scale[2]);
    object.name = entity.id;
  };

  const port: RenderPortV1 = {
    spawn(entity) {
      if (disposed) return;
      const template = templates.get(entity.prefabId);
      const object = template ? template.clone(true) : new THREE.Mesh(geometry, material);
      apply(object, entity);
      group.add(object);
      meshes.set(entity.id, object);
      snapshots.set(entity.id, entity);
      if (focus === null) {
        focus = entity.id;
        if (!cameraControl && !cameraReleased) follow(entity);
      }
    },
    update(entity) {
      const object = meshes.get(entity.id);
      if (!object) return;
      apply(object, entity);
      snapshots.set(entity.id, entity);
      if (cameraReleased) return;
      if (cameraControl) {
        if (entity.id === cameraControl.entityId) applyCamera(entity);
        return;
      }
      if (entity.id === focus) follow(entity);
    },
    destroy(entityId) {
      const object = meshes.get(entityId);
      if (!object) return;
      group.remove(object);
      meshes.delete(entityId);
      snapshots.delete(entityId);
      if (focus === entityId) focus = null;
    },
  };

  return Object.freeze({
    port,
    camera,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const object of meshes.values()) group.remove(object);
      meshes.clear();
      lease.detach([group]);
      group.clear();
      geometry.dispose();
      material.dispose();
      for (const template of templates.values()) disposeObject(template);
      templates.clear();
    },
  });
}

async function loadGlb(url: string): Promise<THREE.Object3D> {
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const gltf = await new GLTFLoader().loadAsync(url);
  return gltf.scene;
}

async function loadGlbBytes(bytes: Uint8Array): Promise<THREE.Object3D> {
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const gltf = await new GLTFLoader().parseAsync(bytes.slice().buffer as ArrayBuffer, "");
  return gltf.scene;
}

/** Release template-owned GPU resources exactly once. Clones share them. */
function disposeObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) for (const item of material) item.dispose();
    else material?.dispose();
  });
}
