/**
 * Mecha storage ports (migration SPEC §6.3). The rules kernel never touches the
 * host: checkpoint and write-ahead persistence are expressed as injected stores.
 * `SequentialDurableStore` (the CAS write-ahead port) lives with the turn machine
 * in `./sequentialDurable`; this module owns the checkpoint port and the
 * serialized checkpoint schema both sides must agree on.
 *
 * The host adapters (`plugin.state.read/write` calls, IndexedDB, legacy
 * `mecha-replays:v1` reads) stay in apps/agent-city until the `storage.game`
 * host implementation lands; on failure they surface
 * `game_storage_unavailable` semantics (`checkpoint_unavailable`), never a
 * silent fallback.
 */

/** One checkpoint slot: CAS revision plus the verified replay envelope (or a cleared slot). */
export type Checkpoint = { revision: number; raw: string | null };
/** Injected by the host adapter; every write is verified by read-back (CAS). */
export type CheckpointBackend = { read(): Promise<Checkpoint>; write(revision: number, raw: string | null): Promise<number> };

/** Current plugin state key; the legacy `mecha-replays:v1` slot is read-only compat. */
export const CHECKPOINT_KEY = "mecha-checkpoint:v1";
export type StoredCheckpoint = { schemaVersion: 1; revision: number; raw: string | null };

export function validRevision(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
export function validRaw(raw: unknown): raw is string {
  if (typeof raw !== "string" || new TextEncoder().encode(raw).length > 41_024) return false;
  try {
    const v = JSON.parse(raw);
    return !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 3 && v.schema === "mecha-sequential-replay-entry:v1" &&
      typeof v.savedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v.savedAt) &&
      typeof v.archive === "string" && new TextEncoder().encode(v.archive).length <= 40_000;
  } catch { return false; }
}
/** Re-validated checkpoint slot; malformed data fails closed. */
export function parseCheckpoint(value: unknown): Checkpoint {
  const fail = (): never => { throw new Error("checkpoint_unavailable"); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  const v = value as Record<string, unknown>;
  if (!validRevision(v.revision) || !(v.raw === null || validRaw(v.raw))) return fail();
  return { revision: v.revision, raw: v.raw } as Checkpoint;
}
export function parseStoredCheckpoint(value: unknown): StoredCheckpoint | null {
  if (value === null || value === undefined) return null;
  const fail = (): never => { throw new Error("checkpoint_unavailable"); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  const state = value as Record<string, unknown>;
  if (Object.keys(state).length !== 3 || state.schemaVersion !== 1 || !validRevision(state.revision)
      || !(state.raw === null || validRaw(state.raw))) return fail();
  return { schemaVersion: 1, revision: state.revision, raw: state.raw };
}
