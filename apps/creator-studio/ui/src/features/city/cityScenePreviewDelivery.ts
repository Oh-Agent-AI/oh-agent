import type { CityScenePreviewResultV1 } from "./citySceneContracts";

/** Reconstruct before responding; preserve Host identity even when Studio fails. */
export async function deliverCityScenePreview(
  preview: CityScenePreviewResultV1,
  operations: readonly Readonly<Record<string, unknown>>[],
  prepare: (preview: CityScenePreviewResultV1, operations: readonly Readonly<Record<string, unknown>>[]) => Promise<void>,
): Promise<CityScenePreviewResultV1 & { studioPreview: { status: "prepared" } | { status: "failed"; code: string } }> {
  try {
    await prepare(preview, operations);
    return { ...preview, studioPreview: { status: "prepared" } };
  } catch (error) {
    const code = error instanceof Error && /^city_scene_[a-z0-9_]+$/.test(error.message)
      ? error.message : "city_scene_preview_failed";
    return { ...preview, studioPreview: { status: "failed", code } };
  }
}
