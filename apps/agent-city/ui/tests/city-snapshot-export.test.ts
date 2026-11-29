import assert from "node:assert/strict";
import test from "node:test";
import { previewSnapshotIdentity, shouldExportCitySnapshot } from "../src/game/codeGameHost/citySnapshotExport";

test("only an isolated, non-synthetic preview exports a City snapshot", () => {
  assert.equal(shouldExportCitySnapshot("preview-1", { previewId: "preview-1", source: { synthetic: false } }), true);
  assert.equal(shouldExportCitySnapshot("preview-1", { previewId: "preview-1", source: { synthetic: true } }), false);
  assert.equal(shouldExportCitySnapshot("", { source: { synthetic: false } }), false);
  assert.equal(shouldExportCitySnapshot(undefined, { source: { synthetic: false } }), false);
  assert.equal(shouldExportCitySnapshot("preview-1", undefined), false);
  assert.equal(shouldExportCitySnapshot("preview-1", { source: undefined }), false);
  // synthetic 缺省按真实来源处理（旧 boot 没有该字段），与 WebView 现状一致。
  assert.equal(shouldExportCitySnapshot("preview-1", { source: {} }), true);
});

test("snapshot identity prefers the launch request, then boot source, then fallback", () => {
  const boot = { source: { cityId: "city-boot", cityRevision: 7 } };
  assert.deepEqual(previewSnapshotIdentity({ cityId: "city-launch", cityRevision: 3 }, boot, 9), {
    cityId: "city-launch", cityRevision: 3,
  });
  assert.deepEqual(previewSnapshotIdentity({}, boot, 9), { cityId: "city-boot", cityRevision: 7 });
  assert.deepEqual(previewSnapshotIdentity({}, undefined, 9), { cityId: "city:dev", cityRevision: 9 });
  assert.deepEqual(previewSnapshotIdentity({}, { source: { cityId: "city-boot" } }, 9), {
    cityId: "city-boot", cityRevision: 9,
  });
});

test("invalid ids and revisions fall back instead of leaking NaN into the header", () => {
  assert.deepEqual(previewSnapshotIdentity({ cityId: "", cityRevision: Number.NaN }, undefined, -1), {
    cityId: "city:dev", cityRevision: 0,
  });
  assert.deepEqual(previewSnapshotIdentity({ cityRevision: 1.5 }, { source: { cityId: 42, cityRevision: -3 } }, 4), {
    cityId: "city:dev", cityRevision: 4,
  });
  assert.deepEqual(previewSnapshotIdentity({ cityId: "city-launch", cityRevision: 0 }, undefined, 9), {
    cityId: "city-launch", cityRevision: 0,
  });
});
