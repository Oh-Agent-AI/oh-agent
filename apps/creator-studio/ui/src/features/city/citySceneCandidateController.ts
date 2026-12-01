/**
 * W05.4 — stateful bridge between W03's Host candidate and the City viewport.
 *
 * It reconstructs the first definition from the committed overlay and applies
 * later operation batches to the previous validated candidate,
 * keeps the Host previewId separate from the stable candidate scope, and stores
 * the receipt emitted by the real renderer. It does not commit; W03's Host commit
 * still requires the receipt and an explicit user confirmation.
 */
import type { CityProjectAssetCatalogV1 } from "@oh-agent/city-sdk";
import type { CreatorRequest } from "../../adapters/creatorHost";
import type { SceneRenderReceipt } from "../../../../../agent-city/ui/src/engine/world/worldSceneReconciler";
import type { WorldSceneCandidateProps } from "../../../../../agent-city/ui/src/viewport/worldSceneCandidateLayer";
import { buildCitySceneCandidateBundle } from "./citySceneCandidate";
import type { CityScenePreviewResultV1, CitySceneReadResultV1, CitySceneRenderReceiptV1 } from "./citySceneContracts";

export type CitySceneCandidateControllerOptions = Readonly<{
  request: CreatorRequest;
  editorSessionId: string;
  assets?: CityProjectAssetCatalogV1;
  files?: ReadonlyMap<string, Uint8Array>;
  assetSource?: (cityId: string, revision: number) => Readonly<{ assets: CityProjectAssetCatalogV1; files: ReadonlyMap<string, Uint8Array> }> | null;
  onChange?: (candidate: WorldSceneCandidateProps | null) => void;
  onReceipt?: (receipt: CitySceneRenderReceiptV1 | null) => void;
  onStatus?: (status: Parameters<NonNullable<WorldSceneCandidateProps["onStatus"]>>[0]) => void;
}>;

const emptyCatalog: CityProjectAssetCatalogV1 = { schemaVersion: 1, entries: [] };

/** Do not resolve assets from a different open City or an obsolete revision. */
export function scopedCitySceneAssetSource<T>(source: { cityId: string; revision: number; world: T } | null,
  cityId: string, revision: number): T | null {
  return source?.cityId === cityId && source.revision === revision ? source.world : null;
}

export class CitySceneCandidateController {
  private readonly request: CreatorRequest;
  private readonly editorSessionId: string;
  private readonly assets: CityProjectAssetCatalogV1;
  private readonly files: ReadonlyMap<string, Uint8Array>;
  private readonly assetSource: CitySceneCandidateControllerOptions["assetSource"];
  private readonly onChange: ((candidate: WorldSceneCandidateProps | null) => void) | undefined;
  private readonly onReceipt: ((receipt: CitySceneRenderReceiptV1 | null) => void) | undefined;
  private readonly onStatus: CitySceneCandidateControllerOptions["onStatus"];
  private current: WorldSceneCandidateProps | null = null;
  private latestPreviewId = "";
  private latestReceipt: CitySceneRenderReceiptV1 | null = null;
  private sequence = 0;

  constructor(options: CitySceneCandidateControllerOptions) {
    this.request = options.request;
    this.editorSessionId = options.editorSessionId;
    this.assets = options.assets ?? emptyCatalog;
    this.files = options.files ?? new Map();
    this.assetSource = options.assetSource;
    this.onChange = options.onChange;
    this.onReceipt = options.onReceipt;
    this.onStatus = options.onStatus;
  }

  get candidate(): WorldSceneCandidateProps | null { return this.current; }
  get receipt(): CitySceneRenderReceiptV1 | null { return this.latestReceipt; }

  /**
   * Reconstruct the exact Host candidate for rendering. The Host preview response
   * is authoritative for revision/digest; a local apply that disagrees fails closed.
   */
  async begin(preview: CityScenePreviewResultV1, operations: readonly Readonly<Record<string, unknown>>[]): Promise<WorldSceneCandidateProps> {
    const sequence = ++this.sequence;
    // Once the Host has advanced, an earlier rendered revision can no longer
    // authorize a commit, even while reconstruction is waiting or fails.
    this.latestReceipt = null;
    this.onReceipt?.(null);
    let baseOverlay: CitySceneReadResultV1["sceneOverlay"];
    if (preview.candidateRevision === 1) {
      const base = await this.request<CitySceneReadResultV1>("creator.city.scene.read", {
        cityId: preview.cityId,
        revision: preview.baseRevision,
      });
      if (base.cityId !== preview.cityId || base.revision !== preview.baseRevision) throw new Error("city_scene_candidate_scope_mismatch");
      baseOverlay = base.sceneOverlay;
    } else {
      const previous = this.current;
      if (!previous || previous.scope.cityId !== preview.cityId || previous.scope.previewId !== preview.candidateId
        || previous.baseRevision !== preview.baseRevision || previous.candidateRevision + 1 !== preview.candidateRevision)
        throw new Error("city_scene_candidate_history_unavailable");
      baseOverlay = { schemaVersion: 1, sceneDigest: previous.sceneDigest, scene: previous.definition };
    }
    if (sequence !== this.sequence) throw new Error("city_scene_candidate_stale");
    const bundle = buildCitySceneCandidateBundle({ baseOverlay, operations, preview });
    if (sequence !== this.sequence) throw new Error("city_scene_candidate_stale");
    const previewId = preview.previewId;
    const source = this.assetSource?.(preview.cityId, preview.baseRevision);
    const candidate: WorldSceneCandidateProps = {
      scope: {
        cityId: preview.cityId,
        editorSessionId: this.editorSessionId,
        viewRole: "candidate",
        // Candidate scope is stable across revisions; the Host previewId is a
        // per-preview handle and is bound into the receipt below, not into a React key.
        previewId: preview.candidateId,
      },
      definition: bundle.scene,
      sceneDigest: preview.sceneDigest,
      baseRevision: preview.baseRevision,
      candidateRevision: preview.candidateRevision,
      hostPreviewId: previewId,
      assets: source?.assets ?? this.assets,
      files: source?.files ?? this.files,
      onReceipt: receipt => {
        if (sequence !== this.sequence || this.current !== candidate || receipt.status !== "rendered") return;
        if (receipt.cityId !== preview.cityId || receipt.sceneDigest !== preview.sceneDigest
          || String(receipt.candidateRevision) !== String(preview.candidateRevision)) return;
        // W05 receipts carry opaque wire revisions; W03 commits use numeric City
        // revisions. Bind the exact Host candidate values instead of passing the
        // renderer's string through to the Host.
        const bound: CitySceneRenderReceiptV1 = {
          cityId: preview.cityId,
          previewId,
          candidateId: preview.candidateId,
          baseRevision: preview.baseRevision,
          candidateRevision: preview.candidateRevision,
          sceneDigest: preview.sceneDigest,
          generation: receipt.generation,
          frameId: receipt.frameId,
          status: "rendered",
          ...(receipt.renderedEntityIds ? { renderedEntityIds: receipt.renderedEntityIds } : {}),
          errors: receipt.errors,
        };
        this.latestReceipt = bound;
        this.onReceipt?.(bound);
      },
      onStatus: status => {
        if (sequence !== this.sequence || this.current !== candidate) return;
        if (status === "failed") {
          this.latestReceipt = null;
          this.onReceipt?.(null);
        }
        this.onStatus?.(status);
      },
    };
    this.latestPreviewId = previewId;
    this.latestReceipt = null;
    this.current = candidate;
    this.onChange?.(candidate);
    this.onReceipt?.(null);
    return candidate;
  }

  /** Drop the current render layer candidate; does not touch the committed City. */
  clear(): void {
    this.sequence += 1;
    this.current = null;
    this.latestPreviewId = "";
    this.latestReceipt = null;
    this.onChange?.(null);
    this.onReceipt?.(null);
  }
}
