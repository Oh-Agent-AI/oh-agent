import * as THREE from "three";
import {
  OFFICIAL_ASSET_FACTORIES_V1, resolveSceneAssetFactoryV1, type SceneAssetRefV2,
} from "@oh-agent/city-sdk";
import { inspectStageGlb, loadStageAsset, type ReadAuthorizedStageGlb } from "./assetStageLoader";
import { createModelStageView } from "./modelStageView";

export type AssetStageView = "front" | "side" | "rear" | "top" | "hero";
type Model = Awaited<ReturnType<typeof loadStageAsset>>;

export class AssetStage {
  private readonly viewport;
  private readonly grid = new THREE.GridHelper(12, 12, "#748493", "#cbd3db");
  private readonly axes = new THREE.AxesHelper(2);
  private readonly bounds = new THREE.Box3();
  private readonly outline = new THREE.Box3Helper(this.bounds, "#276eeb");
  private readonly resizeObserver: ResizeObserver;
  private model?: Model;
  private ref?: SceneAssetRefV2;
  private selectedView: AssetStageView = "hero";
  private animation?: string;
  private generation = 0;
  private frame = 0;
  private previousFrame?: number;
  private disposed = false;
  private elapsed = 0;
  private speed = 1;
  private playing = false;
  private diagnostic?: string;
  private guides = true;

  constructor(private readonly container: HTMLElement, private readonly readAuthorizedGlb?: ReadAuthorizedStageGlb) {
    this.viewport = createModelStageView(container, 35, 0.01, 200);
    const { renderer, scene, controls } = this.viewport;
    renderer.shadowMap.enabled = false;
    scene.background = new THREE.Color("#e9edf1");
    scene.add(new THREE.HemisphereLight("#fff8ee", "#8493a5", 2.3));
    const key = new THREE.DirectionalLight("#fff8e6", 2.6);
    key.position.set(4, 7, 5);
    scene.add(key, this.grid, this.axes, this.outline);
    this.outline.visible = false;
    controls.enableDamping = true;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.setView("hero");
    this.frame = requestAnimationFrame(this.tick);
  }

  list() { return structuredClone(OFFICIAL_ASSET_FACTORIES_V1); }

  async inspect(ref: SceneAssetRefV2) {
    if (ref.kind === "factory") return structuredClone(resolveSceneAssetFactoryV1(ref));
    try {
      const { inspection } = await inspectStageGlb(structuredClone(ref.ref), this.readAuthorizedGlb);
      return { ok: true as const, value: inspection };
    } catch (error) {
      return { ok: false as const, diagnostic: error instanceof Error ? error.message : "asset_stage_load_failed" };
    }
  }

  async preview(ref: SceneAssetRefV2): Promise<boolean> {
    this.playing = false;
    return this.replace(ref, 0, undefined, true);
  }

  private async replace(ref: SceneAssetRefV2, time: number, animation: string | undefined, fit: boolean): Promise<boolean> {
    if (this.disposed) return false;
    const generation = ++this.generation;
    let model: Model | undefined;
    try {
      const scopedRef = structuredClone(ref);
      model = await loadStageAsset(scopedRef, this.readAuthorizedGlb);
      if (this.disposed || generation !== this.generation) { model.dispose(); return false; }
      const motion = animation ?? model.animations.keys().next().value;
      if (motion && time > 0) model.animations.get(motion)?.(time);
      const bounds = new THREE.Box3().setFromObject(model.root, true);
      if (bounds.isEmpty() || ![...bounds.min, ...bounds.max].every(Number.isFinite)) throw new Error("asset_stage_bounds_invalid");
      this.releaseModel();
      this.model = model;
      this.ref = scopedRef;
      this.animation = motion;
      this.elapsed = time;
      this.diagnostic = undefined;
      this.bounds.copy(bounds);
      this.viewport.scene.add(model.root);
      this.outline.visible = this.guides;
      this.grid.position.y = Math.min(0, bounds.min.y);
      this.grid.scale.setScalar(Math.max(1, bounds.getSize(new THREE.Vector3()).length() / 8));
      if (fit) this.setView(this.selectedView);
      return true;
    } catch (error) {
      model?.dispose();
      if (generation === this.generation && !this.disposed) {
        this.diagnostic = error instanceof Error ? error.message : "asset_stage_load_failed";
      }
      return false;
    }
  }

  setView(view: AssetStageView): void {
    this.selectedView = view;
    const { camera, controls } = this.viewport;
    const axis = this.ref?.kind === "factory" ? OFFICIAL_ASSET_FACTORIES_V1.find(item =>
      this.ref?.kind === "factory" && item.id === this.ref.id && item.version === this.ref.version)?.forwardAxis : "-Z";
    const front = axis === "+X" ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, -1);
    const side = new THREE.Vector3(-front.z, 0, front.x);
    const offset = {
      front, side, rear: front.clone().negate(),
      top: new THREE.Vector3(0, 1, 0.001),
      hero: front.clone().add(side).add(new THREE.Vector3(0, 0.65, 0)).normalize(),
    }[view];
    const sphere = this.model ? this.bounds.getBoundingSphere(new THREE.Sphere()) : new THREE.Sphere(new THREE.Vector3(), 2);
    const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
    const limitingAngle = Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect));
    const distance = Math.max(0.05, sphere.radius) / Math.sin(limitingAngle) * 1.08;
    controls.target.copy(sphere.center);
    camera.position.copy(sphere.center).addScaledVector(offset, distance);
    camera.near = Math.max(distance / 2000, 0.001);
    camera.far = distance * 20;
    camera.updateProjectionMatrix();
    controls.update();
  }

  setGuides(visible: boolean): void {
    this.guides = visible;
    this.axes.visible = visible;
    this.grid.visible = visible;
    this.outline.visible = visible && !!this.model;
  }

  setPlayback(playing: boolean, speed = this.speed): void {
    this.playing = playing && !!this.model && !!this.animation && !this.disposed;
    if (Number.isFinite(speed)) this.speed = THREE.MathUtils.clamp(speed, 0.1, 4);
  }

  async seek(seconds: number): Promise<boolean> {
    if (!this.ref || !this.animation || !Number.isFinite(seconds)) return false;
    this.playing = false;
    // Start from a fresh animation state so seeking does not assume reversible delta callbacks.
    return this.replace(this.ref, THREE.MathUtils.clamp(seconds, 0, 60), this.animation, false);
  }

  validate() {
    this.draw();
    const info = this.viewport.renderer.info;
    const size = this.model ? this.bounds.getSize(new THREE.Vector3()).toArray() : null;
    let modelTriangles = 0;
    this.model?.root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const count = object.geometry.index?.count ?? object.geometry.getAttribute("position")?.count ?? 0;
      modelTriangles += Math.floor(count / 3) * (object instanceof THREE.InstancedMesh ? object.count : 1);
    });
    return { ready: !!this.model, diagnostic: this.diagnostic ?? null, ref: this.ref ? structuredClone(this.ref) : null, view: this.selectedView,
      time: this.elapsed, playing: this.playing, speed: this.speed, animation: this.animation ?? null, sizeMeters: size,
      camera: { position: this.viewport.camera.position.toArray(), target: this.viewport.controls.target.toArray(),
        fov: this.viewport.camera.fov, near: this.viewport.camera.near, far: this.viewport.camera.far },
      viewportPixels: { width: this.viewport.renderer.domElement.width, height: this.viewport.renderer.domElement.height },
      modelTriangles, stageDrawCalls: info.render.calls, stageTriangles: info.render.triangles,
      gpuGeometries: info.memory.geometries, gpuTextures: info.memory.textures };
  }

  async screenshot(): Promise<Blob> {
    return (await this.screenshotEvidence()).image;
  }

  /** Capture the rendered frame and its inspection state together, before any later preview can replace it. */
  async screenshotEvidence(): Promise<{ image: Blob; inspection: ReturnType<AssetStage["validate"]> }> {
    if (this.disposed || !this.model) throw new Error("asset_stage_not_ready");
    const inspection = this.validate();
    const image = await new Promise<Blob>((resolve, reject) => this.viewport.renderer.domElement.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error("asset_stage_capture_failed"));
    }, "image/png"));
    return { image, inspection };
  }

  unload(): void {
    if (this.disposed) return;
    this.generation += 1;
    this.playing = false;
    this.elapsed = 0;
    this.animation = undefined;
    this.diagnostic = undefined;
    this.releaseModel();
    this.draw();
  }

  dispose(): void {
    if (this.disposed) return;
    this.unload();
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.grid.dispose();
    this.axes.dispose();
    this.outline.dispose();
    this.viewport.dispose();
  }

  private releaseModel(): void {
    this.model?.root.removeFromParent();
    this.model?.dispose();
    this.model = undefined;
    this.ref = undefined;
    this.outline.visible = false;
  }

  private resize(): void {
    const { renderer, camera, controls } = this.viewport;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const previousAspect = camera.aspect;
    const nextAspect = width / height;
    renderer.setSize(width, height, false);
    camera.aspect = nextAspect;
    if (this.model && previousAspect > 0 && previousAspect !== nextAspect) {
      // Preserve the user's viewing direction and relative zoom while keeping
      // the same framing when a narrow or hidden panel acquires its real size.
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const limitingAngle = (aspect: number) => Math.min(halfFov, Math.atan(Math.tan(halfFov) * aspect));
      const scale = Math.sin(limitingAngle(previousAspect)) / Math.sin(limitingAngle(nextAspect));
      camera.position.sub(controls.target).multiplyScalar(scale).add(controls.target);
      camera.near = Math.max(camera.near * scale, 0.001);
      camera.far = Math.max(camera.far * scale, camera.near * 2);
    }
    camera.updateProjectionMatrix();
    this.draw();
  }

  private draw(): void {
    if (this.disposed) return;
    const { renderer, scene, camera, controls } = this.viewport;
    controls.update();
    renderer.render(scene, camera);
  }

  private readonly tick = (now: number) => {
    if (this.disposed) return;
    const dt = Math.min(0.05, (now - (this.previousFrame ?? now)) / 1000);
    this.previousFrame = now;
    if (this.playing && this.animation && this.model) {
      const advance = Math.min(dt * this.speed, 60 - this.elapsed);
      this.model.animations.get(this.animation)?.(advance);
      this.elapsed += advance;
      if (this.elapsed >= 60) {
        this.elapsed = 60;
        this.playing = false;
      }
    }
    this.draw();
    this.frame = requestAnimationFrame(this.tick);
  };
}
