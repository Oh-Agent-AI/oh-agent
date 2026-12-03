import { validateSceneDraft, type SceneDraftV1 } from "@oh-agent/city-sdk";

const object = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : null;

type SceneBaselineEngine<Model, Layout extends Readonly<{ seed: number }>, Backdrop> = Readonly<{
  currentSeed: number | null;
  currentModel: Model | null;
  currentLayout: Layout | null;
  currentBackdrop: Backdrop;
  getCitySdkLayoutView(): Readonly<{ worldRevision: string }> | null;
}>;

export function readScenePreviewBaseline<Model, Layout extends Readonly<{ seed: number }>, Backdrop>(engine: SceneBaselineEngine<Model, Layout, Backdrop> | null, seed: number, pinnedRevision: string, independent: boolean) {
  if (!engine || engine.currentSeed !== seed || engine.currentLayout?.seed !== seed || !engine.currentModel) return null;
  const worldRevision = engine.getCitySdkLayoutView()?.worldRevision;
  if (!worldRevision || (independent && worldRevision !== pinnedRevision)) return null;
  // A legacy layout snapshot only records road facts. Scene object coordinates can
  // be reviewed against the current same-seed view, whose exact layout we reuse.
  return { worldRevision, layoutDrift: worldRevision !== pinnedRevision, preparedBase: {
    model: engine.currentModel, layout: engine.currentLayout, backdrop: engine.currentBackdrop,
  } };
}

export function scenePreviewEntityIds(operations: readonly Record<string, unknown>[]): string[] {
  const ids = new Set<string>();
  for (const operation of operations) {
    const id = object(operation.object)?.id ?? operation.objectId;
    if (typeof id !== "string") continue;
    if (operation.op === "scene.object.remove" || operation.op === "anchor.remove") ids.delete(id);
    else ids.add(id);
  }
  return [...ids];
}

export function isSceneObjectPreviewOperations(operations: unknown): boolean {
  return Array.isArray(operations) && operations.length > 0 && operations.length <= 128 && operations.every(operation => {
    const row = object(operation);
    if (!row) return false;
    if (row.op === "scene.object.upsert" || row.op === "anchor.upsert") {
      return Object.keys(row).length === 2 && object(row.object) !== null;
    }
    if (row.op === "scene.object.remove" || row.op === "anchor.remove") {
      return Object.keys(row).length === 2 && typeof row.objectId === "string";
    }
    return false;
  });
}

export function buildScenePreviewDraft(baseScene: unknown, operations: unknown): SceneDraftV1 | null {
  const base = validateSceneDraft(baseScene);
  if (!base.ok || !isSceneObjectPreviewOperations(operations)) return null;
  const objects = [...base.value.objects];
  for (const operation of operations as Record<string, unknown>[]) {
    if (operation.op === "scene.object.upsert" || operation.op === "anchor.upsert") {
      const candidate = validateSceneDraft({ schemaVersion: 1, objects: [operation.object] });
      if (!candidate.ok) return null;
      const next = candidate.value.objects[0];
      const index = objects.findIndex(item => item.id === next.id);
      if (index < 0) objects.push(next); else objects[index] = next;
    } else {
      const index = objects.findIndex(item => item.id === operation.objectId);
      if (index < 0) return null;
      objects.splice(index, 1);
    }
  }
  const checked = validateSceneDraft({ schemaVersion: 1, objects });
  return checked.ok ? checked.value : null;
}
