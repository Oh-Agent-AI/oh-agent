import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { admitEntryCredential, ENTRY_CREDENTIAL_SCHEMA_VERSION } from "../src/api/entry";
import type { EntryCredentialV1 } from "../src/api/entry";

/**
 * RUN-03 W3-H (SPEC §6.1 / C3-16): the generic entry-credential contract.
 *
 * The contract is what a second game reuses: the shape of an authorised
 * entry and the generic admission rules. Two things are pinned here — the
 * judgement never crashes and never accepts a stale or mismatched
 * credential, and the SDK carries no City product rule (the road audit
 * chain, the released open graph and the spawn derivation stay in the
 * City product layer).
 */

const NOW = 1_800_000_000_000;

type Evidence = Readonly<{ sourceUnitId: string; collider: Readonly<{ halfLength: number }> }>;

const credential = (overrides: Partial<EntryCredentialV1<Evidence>> = {}): EntryCredentialV1<Evidence> => Object.freeze({
  schemaVersion: ENTRY_CREDENTIAL_SCHEMA_VERSION,
  entryId: "spawn:unit-1",
  pose: Object.freeze({ x: 12, z: -4, heading: 0.5, layerId: "ground" }),
  worldRevision: "world-rev-1",
  subjectHash: "vehicle-hash-1",
  evidence: Object.freeze({ sourceUnitId: "unit-1", collider: Object.freeze({ halfLength: 1.4 }) }),
  issuedAtMs: NOW - 1_000,
  expiresAtMs: null,
  isFresh: () => true,
  ...overrides,
} as EntryCredentialV1<Evidence>);

const expectation = { worldRevision: "world-rev-1", subjectHash: "vehicle-hash-1", nowMs: NOW };

test("a fresh credential for the expected world and subject is admitted, and the same object comes back", () => {
  const issued = credential();
  const verdict = admitEntryCredential<Evidence>(issued, expectation);
  assert.equal(verdict.ok, true);
  if (!verdict.ok) return;
  assert.equal(verdict.credential, issued, "the admission never copies or rewrites the credential");
  assert.equal(verdict.credential.entryId, "spawn:unit-1");
  assert.equal(verdict.credential.pose.x, 12);
  assert.equal(verdict.credential.subjectHash, "vehicle-hash-1");
});

test("the evidence bag is the issuer's: a consumer that knows no City rule still admits it", () => {
  const foreign = credential({ evidence: Object.freeze({ hullLength: 3, tag: "boat" }) } as unknown as Partial<EntryCredentialV1<Evidence>>);
  const verdict = admitEntryCredential(foreign, expectation);
  assert.equal(verdict.ok, true);
});

test("a credential for another world revision is refused", () => {
  const verdict = admitEntryCredential(credential({ worldRevision: "world-rev-2" }), expectation);
  assert.deepEqual(verdict, { ok: false, reason: "entry-world-revision-mismatch" });
});

test("a credential for another subject is refused", () => {
  const verdict = admitEntryCredential(credential({ subjectHash: "vehicle-hash-2" }), expectation);
  assert.deepEqual(verdict, { ok: false, reason: "entry-subject-mismatch" });
});

test("an expired credential is refused, and one that is not valid yet is refused too", () => {
  const expired = admitEntryCredential(credential({ expiresAtMs: NOW - 1 }), expectation);
  assert.deepEqual(expired, { ok: false, reason: "entry-expired" });
  const early = admitEntryCredential(credential({ issuedAtMs: NOW + 1 }), expectation);
  assert.deepEqual(early, { ok: false, reason: "entry-not-yet-valid" });
});

test("a stale credential is refused, and a freshness check that throws is a refusal, not a crash", () => {
  const stale = admitEntryCredential(credential({ isFresh: () => false }), expectation);
  assert.deepEqual(stale, { ok: false, reason: "entry-stale" });
  const throwing = admitEntryCredential(credential({ isFresh: () => { throw new Error("lease gone"); } }), expectation);
  assert.deepEqual(throwing, { ok: false, reason: "entry-stale" });
});

test("a malformed credential is refused before any fact is compared", () => {
  const cases: readonly unknown[] = [
    null,
    undefined,
    "spawn:unit-1",
    42,
    credential({ pose: Object.freeze({ x: Number.NaN, z: 0, heading: 0, layerId: "ground" }) }),
    credential({ pose: Object.freeze({ x: 0, z: 0, heading: 0, layerId: "" }) }),
    credential({ entryId: "" }),
    credential({ worldRevision: "" }),
    credential({ subjectHash: "" }),
    credential({ issuedAtMs: Number.NaN }),
    credential({ expiresAtMs: Number.NaN }),
    credential({ isFresh: undefined as unknown as () => boolean }),
  ];
  for (const candidate of cases) {
    const verdict = admitEntryCredential(candidate, expectation);
    assert.equal(verdict.ok, false, "a malformed credential is never admitted");
    if (!verdict.ok) assert.equal(verdict.reason, "entry-malformed");
  }
});

test("another schema version is refused with its own reason, not as malformed", () => {
  const verdict = admitEntryCredential(credential({ schemaVersion: 2 as 1 }), expectation);
  assert.deepEqual(verdict, { ok: false, reason: "entry-schema-version" });
});

test("the SDK carries no City product rule: no audit chain, no released graph, no spawn derivation", () => {
  const forbidden = [
    "ReleasedDrivingGraph",
    "ReleasedUnitBoundaryEvidence",
    "releaseBoundaryHash",
    "deriveSpawnCandidates",
    "validateSpawnSpec",
    "validateSpawnPoint",
    "SpawnRejection",
    "DrivingSpawnSpecV1",
    "SpawnConfirmationStore",
    "resolveFormalSpawn",
    "CITY_CAR_COLLIDER",
  ];
  const root = fileURLToPath(new URL("../src", import.meta.url));
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.name.endsWith(".ts")) files.push(full);
    }
  };
  walk(root);
  assert.ok(files.length > 0, "the SDK source tree is readable");
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const name of forbidden) {
      assert.equal(source.includes(name), false, "the SDK must not carry the City product symbol " + name);
    }
  }
});
