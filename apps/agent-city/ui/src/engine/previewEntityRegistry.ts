import * as THREE from "three";

export type PreviewEntityObjectKind = "scene-model" | "scene-collider" | "scene-anchor";
/** Which live Scene V2 view produced a pickable entity, and which candidate revision. */
export type PreviewEntityScene = Readonly<{
  viewRole: "base" | "candidate";
  candidateId?: string;
  candidateRevision?: number;
  baseRevision?: number;
  hostPreviewId?: string;
}>;
export type PreviewEntityMetadata = Readonly<{
  entityId: string;
  label: string;
  kind: PreviewEntityObjectKind;
  /** Registry key unique to this scene view; the selected entityId stays unscoped. */
  pickId?: string;
  scene?: PreviewEntityScene;
}>;

const metadataKey = "__ohAgentPreviewEntity";

export function previewEntityMetadata(object: THREE.Object3D): PreviewEntityMetadata | undefined {
  return object.userData[metadataKey] as PreviewEntityMetadata | undefined;
}

export function markPreviewEntityObject(object: THREE.Object3D, metadata: PreviewEntityMetadata): void {
  if (!metadata.entityId || metadata.entityId.length > 256 || !metadata.label || metadata.label.length > 256
    || (metadata.pickId !== undefined && (!metadata.pickId || metadata.pickId.length > 1024))) throw new Error("preview_entity_metadata_invalid");
  const scene = metadata.scene;
  if (scene && (scene.viewRole !== "base" && scene.viewRole !== "candidate"
    || (scene.candidateId !== undefined && (!scene.candidateId || scene.candidateId.length > 128))
    || (scene.candidateRevision !== undefined && (!Number.isSafeInteger(scene.candidateRevision) || scene.candidateRevision < 0))
    || (scene.baseRevision !== undefined && (!Number.isSafeInteger(scene.baseRevision) || scene.baseRevision < 0))
    || (scene.hostPreviewId !== undefined && (!scene.hostPreviewId || scene.hostPreviewId.length > 128))
    || (scene.viewRole === "candidate" && (!scene.candidateId || scene.candidateRevision === undefined || scene.baseRevision === undefined)))) {
    throw new Error("preview_entity_metadata_invalid");
  }
  object.userData[metadataKey] = { ...metadata };
}

export class PreviewDecorRegistry {
  private readonly points = new Map<string, THREE.Vector3>();

  remember(entityId: string, point: THREE.Vector3): void {
    if (this.points.size >= 256 && !this.points.has(entityId)) this.points.delete(this.points.keys().next().value!);
    this.points.set(entityId, point.clone());
  }

  get(entityId: string): THREE.Vector3 | null {
    return this.points.get(entityId) ?? null;
  }

  clear(): void {
    this.points.clear();
  }
}

const pickKey = (metadata: PreviewEntityMetadata): string => metadata.pickId ?? metadata.entityId;

export class PreviewEntityRegistry {
  private readonly roots = new Map<THREE.Object3D, Map<string, THREE.Object3D>>();
  private readonly entities = new Map<string, THREE.Object3D>();
  /** Actual entityId -> all registered roots, base first, candidate last. */
  private readonly byEntityId = new Map<string, THREE.Object3D[]>();

  private bind(metadata: PreviewEntityMetadata, object: THREE.Object3D): void {
    const key = pickKey(metadata);
    if (this.entities.has(key)) throw new Error("preview_entity_duplicate");
    this.entities.set(key, object);
    const roots = this.byEntityId.get(metadata.entityId) ?? [];
    if (!roots.includes(object)) roots.push(object);
    this.byEntityId.set(metadata.entityId, roots);
  }

  /**
   * Register one already-marked root as a single entity. W05 candidate entities
   * are added after the owning overlay root was registered, so they cannot rely
   * on the traversal-based `register(root)` call made when that root was empty.
   * `pickId` namespaces a candidate that shares an entityId with a V1 scene.
   */
  registerEntity(entityId: string, root: THREE.Object3D): void {
    if (this.roots.has(root)) throw new Error("preview_entity_duplicate");
    const metadata = previewEntityMetadata(root);
    if (!metadata || metadata.entityId !== entityId) throw new Error("preview_entity_metadata_invalid");
    this.bind(metadata, root);
    this.roots.set(root, new Map([[pickKey(metadata), root]]));
  }

  register(root: THREE.Object3D): void {
    if (this.roots.has(root)) return;
    const entries = new Map<string, THREE.Object3D>();
    root.traverse(object => {
      const metadata = object.userData[metadataKey] as PreviewEntityMetadata | undefined;
      if (!metadata) return;
      const key = pickKey(metadata);
      if (!metadata.entityId || this.entities.has(key) || entries.has(key)) throw new Error("preview_entity_duplicate");
      entries.set(key, object);
    });
    for (const [key, object] of entries) {
      const metadata = previewEntityMetadata(object)!;
      this.bind(metadata, object);
    }
    this.roots.set(root, entries);
  }

  unregister(root: THREE.Object3D): void {
    const entries = this.roots.get(root);
    if (!entries) return;
    for (const key of entries.keys()) {
      const object = this.entities.get(key);
      if (object) {
        const metadata = previewEntityMetadata(object);
        const roots = metadata ? this.byEntityId.get(metadata.entityId) : undefined;
        if (metadata && roots) {
          const remaining = roots.filter(item => item !== object);
          if (remaining.length) this.byEntityId.set(metadata.entityId, remaining);
          else this.byEntityId.delete(metadata.entityId);
        }
      }
      this.entities.delete(key);
    }
    this.roots.delete(root);
  }

  get(entityId: string): THREE.Object3D | null {
    return this.byEntityId.get(entityId)?.at(-1) ?? null;
  }

  metadataFor(object: THREE.Object3D): PreviewEntityMetadata | null {
    const metadata = object.userData[metadataKey] as PreviewEntityMetadata | undefined;
    return metadata && this.entities.get(pickKey(metadata)) === object ? metadata : null;
  }

  entityIdFor(object: THREE.Object3D): string | null {
    return this.metadataFor(object)?.entityId ?? null;
  }

  resolve(object: THREE.Object3D): THREE.Object3D | null {
    let current: THREE.Object3D | null = object;
    while (current) {
      const metadata = current.userData[metadataKey] as PreviewEntityMetadata | undefined;
      if (metadata && this.entities.get(pickKey(metadata)) === current) return current;
      if (this.roots.has(current)) return null;
      current = current.parent;
    }
    return null;
  }

  pickableRoots(): readonly THREE.Object3D[] {
    return [...this.roots.keys()];
  }

  clear(): void {
    this.roots.clear();
    this.entities.clear();
    this.byEntityId.clear();
  }
}
