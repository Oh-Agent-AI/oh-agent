/**
 * The generic entry-admission credential (RUN-03 W3-H, SPEC §6.1 / C3-16).
 *
 * The contract is deliberately thin. It carries the facts a host and a game
 * need to agree on "this entry is authorised, for this subject, in this
 * frozen world" — and nothing about how a City derives, audits or publishes
 * its roads. Road audit chains, released open graphs and spawn derivation
 * stay in the City product layer; a second game reuses the credential
 * contract, not the city's rules.
 *
 * Authenticity is the issuer's business, not this module's. The SDK judges
 * the *facts* of a credential it is handed; an issuer that needs
 * unforgeability keeps its own trust root next to the contract (the City
 * product layer does exactly that). A credential is never trusted here
 * because it looks right — only because its issuer vouched for it.
 *
 * Units (SPEC C3-01, §5.5): `x` / `z` are **metres**, `heading` is
 * **radians**, and every length is metres — the same convention as the
 * public world faces. A host whose entry space is layout units converts at
 * its own unit boundary, never inside the contract.
 */

/** The credential schema version this build speaks. */
export const ENTRY_CREDENTIAL_SCHEMA_VERSION = 1;

/**
 * The pose one entry credential authorises.
 *
 * `heading` is 0 along +X and grows counter-clockwise in the XZ plane, the
 * same convention as the driving kernel's own heading.
 */
export type EntryPoseV1 = Readonly<{
  /** Planar position, metres. */
  x: number;
  /** Planar position, metres. */
  z: number;
  /** Heading, radians. */
  heading: number;
  /** The layer the entry belongs to ("ground", a deck id, …). */
  layerId: string;
}>;

/**
 * One authorised entry into a frozen world.
 *
 * `evidence` is the issuer's own bag of facts (the City puts its road unit,
 * support region, released-graph boundary hash and validated collider
 * there). The contract never interprets the bag: it only carries it, so a
 * second game can read the generic fields without knowing the city's rules.
 */
export type EntryCredentialV1<Evidence = Readonly<Record<string, unknown>>> = Readonly<{
  schemaVersion: 1;
  /** The entry's identity inside the issuer's world. */
  entryId: string;
  pose: EntryPoseV1;
  /** The frozen world revision this entry was authorised against. */
  worldRevision: string;
  /** The subject the entry authorises (a vehicle / configuration hash). */
  subjectHash: string;
  /** Issuer-specific facts. Never interpreted by the contract. */
  evidence: Evidence;
  /** When the issuer minted it, in epoch milliseconds. */
  issuedAtMs: number;
  /** When it stops being valid, in epoch milliseconds; null means "no expiry". */
  expiresAtMs: number | null;
  /** Re-checked at consumption: the lease behind the credential may be gone. */
  isFresh(): boolean;
}>;

/** Why an entry credential was refused. */
export type EntryAdmissionRejectionV1 =
  | "entry-malformed"
  | "entry-schema-version"
  | "entry-world-revision-mismatch"
  | "entry-subject-mismatch"
  | "entry-not-yet-valid"
  | "entry-expired"
  | "entry-stale";

/** The admission verdict. */
export type EntryAdmissionV1<Evidence = Readonly<Record<string, unknown>>> =
  | Readonly<{ ok: true; credential: EntryCredentialV1<Evidence> }>
  | Readonly<{ ok: false; reason: EntryAdmissionRejectionV1 }>;

/** What the consumer expects the credential to match. */
export type EntryAdmissionExpectationV1 = Readonly<{
  worldRevision: string;
  subjectHash: string;
  /** The consumer's current time, in epoch milliseconds. */
  nowMs: number;
}>;

/**
 * Judge an entry credential against what the consumer expects.
 *
 * Pure: it reads the credential and the expectation, and returns a verdict.
 * It never mints, never mutates and never throws — a credential that lies
 * about its own shape is "entry-malformed", not a crash.
 *
 * The judgement covers the generic rules only (shape, revision, subject,
 * validity window, freshness). Whether the credential is *authentic* stays
 * with the issuer's trust root; run that check first, then this one.
 */
export function admitEntryCredential<Evidence = Readonly<Record<string, unknown>>>(
  credential: unknown,
  expectation: EntryAdmissionExpectationV1,
): EntryAdmissionV1<Evidence> {
  const reject = (reason: EntryAdmissionRejectionV1): EntryAdmissionV1<Evidence> => Object.freeze({ ok: false, reason });
  if (typeof credential !== "object" || credential === null) return reject("entry-malformed");
  const value = credential as Partial<EntryCredentialV1<Evidence>>;
  if (typeof value.entryId !== "string" || !value.entryId.trim()) return reject("entry-malformed");
  const pose = value.pose;
  if (typeof pose !== "object" || pose === null || typeof pose.layerId !== "string" || !pose.layerId.trim() ||
    !Number.isFinite(pose.x) || !Number.isFinite(pose.z) || !Number.isFinite(pose.heading)) return reject("entry-malformed");
  if (typeof value.worldRevision !== "string" || !value.worldRevision.trim()) return reject("entry-malformed");
  if (typeof value.subjectHash !== "string" || !value.subjectHash.trim()) return reject("entry-malformed");
  if (typeof value.evidence !== "object" || value.evidence === null) return reject("entry-malformed");
  if (typeof value.issuedAtMs !== "number" || !Number.isFinite(value.issuedAtMs)) return reject("entry-malformed");
  if (value.expiresAtMs !== null && (typeof value.expiresAtMs !== "number" || !Number.isFinite(value.expiresAtMs))) {
    return reject("entry-malformed");
  }
  if (typeof value.isFresh !== "function") return reject("entry-malformed");
  if (value.schemaVersion !== ENTRY_CREDENTIAL_SCHEMA_VERSION) return reject("entry-schema-version");
  if (value.worldRevision !== expectation.worldRevision) return reject("entry-world-revision-mismatch");
  if (value.subjectHash !== expectation.subjectHash) return reject("entry-subject-mismatch");
  if (value.issuedAtMs > expectation.nowMs) return reject("entry-not-yet-valid");
  if (value.expiresAtMs !== null && expectation.nowMs >= value.expiresAtMs) return reject("entry-expired");
  let fresh = false;
  try {
    fresh = value.isFresh() === true;
  } catch {
    fresh = false;
  }
  if (!fresh) return reject("entry-stale");
  return Object.freeze({ ok: true, credential: value as EntryCredentialV1<Evidence> });
}
