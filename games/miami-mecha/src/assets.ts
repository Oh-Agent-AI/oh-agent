/**
 * GLB/model budget data for the mecha package (migration SPEC §7.1 + risk R4).
 * This module is **data only**: the enforcement mechanism (`game_preview_too_large`,
 * host `MAX_PREVIEW_TOTAL_BYTES` in apps/desktop/src-tauri/src/creator_code_game.rs)
 * stays host-side. R4 requires PR-05 to fix one of the two options; this package
 * fixes option 2 — GLBs ship as install-time on-demand assets (manifest `assets`
 * declaration + bounded runtime read), not as preview payload:
 *
 * - The seven GLB models total 6,124,829 bytes (facts below), which exceeds the
 *   host preview budget of 5,000,000 bytes; a sealed preview build that inlines
 *   them can never install.
 * - The preview entry therefore carries the rules kernel + HUD logic only; the
 *   GLBs are declared install assets at packaging time (PR-08), read through the
 *   bounded asset channel with digests pinned to this inventory.
 * - HUD portraits (apps/agent-city/ui/src/assets/mecha/portraits, ~164 KB) are
 *   UI-adjacent and stay with the app HUD until PR-08 moves the whole surface.
 */

/** Mirror of the host preview cap (creator_code_game.rs MAX_PREVIEW_TOTAL_BYTES). */
export const MIAMI_MECHA_PREVIEW_BUDGET_BYTES = 5_000_000;

export type MechaGlbAssetV1 = Readonly<{
  /** Stable manifest asset id. */
  id: string;
  /** Path relative to the package asset root once the GLBs move in (PR-08). */
  path: string;
  /** SHA-256 of the exact bytes, as shipped in apps/agent-city/ui/src/assets/mecha. */
  sha256: string;
  bytes: number;
}>;

export const MIAMI_MECHA_GLB_MANIFEST_V1: readonly MechaGlbAssetV1[] = [
  { id: "mech-assault", path: "models/assault.glb", sha256: "89efe920fd964eb4ac77c72f06439295446e16b7763f570f90ec7a724bec13fb", bytes: 1_168_016 },
  { id: "mech-gunner", path: "models/gunner.glb", sha256: "f85525ccfa9e164cca7615a49c4fda18313936e939f3b4b07202754c70833bb9", bytes: 1_161_117 },
  { id: "mech-support", path: "models/support.glb", sha256: "82304f258382c614b8ab97e4e490352ee1ffdb7ce946a347777a79fee3589fb0", bytes: 568_648 },
  { id: "mech-assault-connected-candidate", path: "models/assault-connected-candidate.glb", sha256: "3105f87c56b66360a83920bd4f2b27e91488b9fb5fb4569c11353744bd00acb8", bytes: 1_062_040 },
  { id: "mech-assault-trial", path: "models/assault-trial.glb", sha256: "bf15a24a4bf8e72162a669300fa547372434ec1c449ae93e81265e88fa61562c", bytes: 826_144 },
  { id: "mech-assault-gait-preview", path: "models/assault-gait-preview.glb", sha256: "a5db03e0508d472848f82ae5a8484b49ea5640d933951cd91a9cf34e0e83d6ef", bytes: 407_536 },
  { id: "mech-assault-lift-preview", path: "models/assault-lift-preview.glb", sha256: "a491ac0e064cd15c582c0c539fd0201fb0336e8409b465bda93f4305780122f5", bytes: 931_328 },
] as const;

export const MIAMI_MECHA_GLB_TOTAL_BYTES = MIAMI_MECHA_GLB_MANIFEST_V1.reduce((total, asset) => total + asset.bytes, 0);

/**
 * RUN-04 切片代理资产(D4-02=A′ / D4-13):`scripts/build-proxy-glb.mjs` 生成的
 * 纯色盒体,登记在切片 manifest 的 `assets[]`,由 `mecha-run` 入口当作单位实体。
 * 与上面的 R4 清单分开:它们不是按需安装的正式模型,也不参与预览预算的定案
 * (R4 的总量与结论只针对那七件正式 GLB)。正式模型迁移(W4-E)后替换退役。
 */
export const MIAMI_MECHA_PROXY_ASSETS_V1: readonly MechaGlbAssetV1[] = [
  { id: "mecha", path: "assets/mecha.glb", sha256: "0ec97e99fa137e7f196923832f977af57dfb21dddcb95f64d559e7ea5af78b95", bytes: 1_588 },
  { id: "kaiju", path: "assets/kaiju.glb", sha256: "1bdc9fc89ecb4d7b195ebdfbd14b1f6f52326c755986054455c04bc432300859", bytes: 1_580 },
] as const;

export const MIAMI_MECHA_PROXY_TOTAL_BYTES = MIAMI_MECHA_PROXY_ASSETS_V1.reduce((total, asset) => total + asset.bytes, 0);

/** R4 decision record: preview stays code-only; GLBs are install-time on-demand assets. */
export const MIAMI_MECHA_ASSET_DECISION_V1 = {
  decisionId: "miami-mecha-asset-budget:v1",
  specItem: "R4",
  choice: "on-demand-install-assets" as const,
  rejectedChoice: "raise-preview-budget",
  previewBudgetBytes: MIAMI_MECHA_PREVIEW_BUDGET_BYTES,
  glbTotalBytes: MIAMI_MECHA_GLB_TOTAL_BYTES,
  /** Remaining wiring (registered in README): manifest assets[] entries + bounded read land with PR-08 packaging. */
  wiringPending: true,
} as const;
