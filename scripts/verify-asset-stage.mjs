#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "../apps/desktop/ui-dev/node_modules/playwright/index.mjs";

function triangleGlb() {
  const document = Buffer.from(JSON.stringify({
    asset: { version: "2.0" }, buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
  }));
  const padded = Buffer.alloc(Math.ceil(document.length / 4) * 4, 0x20);
  document.copy(padded);
  const bytes = Buffer.alloc(28 + padded.length + 36);
  bytes.writeUInt32LE(0x46546c67, 0); bytes.writeUInt32LE(2, 4); bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(padded.length, 12); bytes.writeUInt32LE(0x4e4f534a, 16); padded.copy(bytes, 20);
  bytes.writeUInt32LE(36, 20 + padded.length); bytes.writeUInt32LE(0x004e4942, 24 + padded.length);
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  positions.forEach((value, index) => bytes.writeFloatLE(value, 28 + padded.length + index * 4));
  return bytes;
}

const port = await new Promise(resolve => {
  const socket = createServer().listen(0, "127.0.0.1", () => {
    const { port } = socket.address();
    socket.close(() => resolve(port));
  });
});
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  cwd: new URL("../apps/agent-city/ui/", import.meta.url), stdio: "ignore",
});
const origin = `http://127.0.0.1:${port}`;
let browser;
try {
  for (let attempt = 0; ; attempt++) {
    if (attempt >= 100 || server.exitCode !== null) throw new Error("Asset Stage development server did not start.");
    if (await fetch(origin).then(response => response.ok, () => false)) break;
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, ...(process.env.CREATOR_TEST_CHROME ? { executablePath: process.env.CREATOR_TEST_CHROME } : {}),
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1180, height: 760 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/asset-stage.html");
  await page.waitForFunction(() => window.assetStage?.validate().ready);
  const result = await page.evaluate(async () => {
    const stage = window.assetStage;
    const initial = stage.validate();
    const ref = initial.ref;
    const image = async () => [...new Uint8Array(await (await stage.screenshot()).arrayBuffer())];
    const frames = {};
    for (const view of ["front", "side", "rear", "top", "hero"]) {
      stage.setView(view);
      const bytes = await image();
      frames[view] = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes));
    }
    const baseline = await image();
    const evidence = await stage.screenshotEvidence();
    const evidenceBytes = [...new Uint8Array(await evidence.image.arrayBuffer())];
    await stage.seek(0.1);
    const seekFirst = await image();
    await stage.seek(0);
    const reset = await image();
    await stage.seek(0.1);
    const seekSecond = await image();
    await stage.seek(0);
    const pendingEvidence = stage.screenshotEvidence();
    await stage.preview({ ...ref, params: { ...ref.params, color: "#115ad9" } });
    const previousEvidence = await pendingEvidence;
    const previousBytes = [...new Uint8Array(await previousEvidence.image.arrayBuffer())];
    const blue = await image();
    const failure = await stage.preview({ ...ref, digest: "sha256:" + "0".repeat(64) });
    const afterFailure = await image();
    await stage.seek(59.99);
    stage.setPlayback(true, 4);
    await new Promise(resolve => setTimeout(resolve, 120));
    const ended = stage.validate();
    stage.unload();
    stage.setPlayback(true);
    const cleared = stage.validate();
    for (let i = 0; i < 100; i++) {
      await stage.preview(ref);
      stage.validate();
      stage.unload();
    }
    return {
      initial, ended, cleared, final: stage.validate(), firstPng: baseline,
      evidenceMatches: String(baseline) === String(evidenceBytes), evidence: evidence.inspection,
      evidenceSurvivedReplacement: String(previousBytes) === String(baseline) && previousEvidence.inspection.ref.params.color === ref.params.color,
      seekChanged: String(baseline) !== String(seekFirst),
      repeatable: String(seekFirst) === String(seekSecond) && String(baseline) === String(reset),
      colorChanged: String(baseline) !== String(blue), failedPreserved: !failure && String(blue) === String(afterFailure),
      viewHashes: Object.values(frames).map(hash => String(new Uint8Array(hash))),
    };
  });
  assert.equal(result.initial.ref.id, "official.aircraft.biplane");
  assert.ok(result.initial.modelTriangles > 0);
  assert.ok(result.evidenceMatches);
  assert.ok(result.evidenceSurvivedReplacement);
  assert.deepEqual(result.evidence.ref, result.initial.ref);
  assert.equal(result.evidence.view, "hero");
  assert.equal(result.evidence.time, 0);
  assert.equal(result.evidence.camera.position.length, 3);
  assert.ok(result.evidence.viewportPixels.width > 0 && result.evidence.viewportPixels.height > 0);
  assert.equal(new Set(result.viewHashes).size, 5);
  assert.ok(result.seekChanged && result.repeatable && result.colorChanged && result.failedPreserved);
  assert.equal(result.ended.time, 60);
  assert.equal(result.ended.playing, false);
  assert.equal(result.cleared.playing, false);
  assert.ok(result.cleared.gpuGeometries < result.initial.gpuGeometries);
  assert.ok(result.cleared.gpuTextures < result.initial.gpuTextures);
  assert.deepEqual(result.final, result.cleared);
  if (process.env.CREATOR_ASSET_STAGE_CAPTURE) {
    await writeFile(process.env.CREATOR_ASSET_STAGE_CAPTURE, Uint8Array.from(result.firstPng));
  }
  const triangle = triangleGlb();
  const glb = await page.evaluate(async ({ bytes, digest }) => {
    const { AssetStage } = await import("/node_modules/@oh-agent/asset-runtime/dist/index.js");
    const container = document.createElement("div");
    container.style.cssText = "position:absolute;left:0;top:0;width:360px;height:300px";
    document.body.append(container);
    const ref = { assetId: "triangle", digest, package: { kind: "city-world", id: "fixture", version: "1", digest } };
    let release;
    let delayed = false;
    let tamper = false;
    const reader = async () => {
      if (delayed) await new Promise(resolve => { release = resolve; });
      const resolved = Uint8Array.from(bytes);
      if (tamper) resolved[resolved.length - 1] ^= 1;
      return { ref, bytes: resolved };
    };
    const stage = new AssetStage(container, reader);
    const asset = { kind: "model", ref };
    try {
      const absence = await window.assetStage.inspect(asset);
      const inspection = await stage.inspect(asset);
      const loaded = await stage.preview(asset);
      const original = stage.validate();
      tamper = true;
      const acceptedTamper = await stage.preview(asset);
      const diagnostic = stage.validate().diagnostic;
      tamper = false;
      delayed = true;
      const obsolete = stage.preview(asset);
      stage.unload();
      release();
      const acceptedObsolete = await obsolete;
      return { absence: absence.diagnostic, inspectionOk: inspection.ok, loaded, triangles: original.modelTriangles,
        acceptedTamper, diagnostic, acceptedObsolete, readyAfterUnload: stage.validate().ready };
    } finally { stage.dispose(); container.remove(); }
  }, { bytes: [...triangle], digest: "sha256:" + createHash("sha256").update(triangle).digest("hex") });
  assert.deepEqual(glb, { absence: "asset_stage_glb_not_authorized", inspectionOk: true, loaded: true, triangles: 1,
    acceptedTamper: false, diagnostic: "asset_stage_glb_digest_mismatch", acceptedObsolete: false, readyAfterUnload: false });
  const resizedFraming = await page.evaluate(async () => {
    const { AssetStage } = await import("/node_modules/@oh-agent/asset-runtime/dist/index.js");
    const container = document.createElement("div");
    container.style.cssText = "position:absolute;left:0;top:0;width:1px;height:300px";
    document.body.append(container);
    const stage = new AssetStage(container);
    try {
      const factory = stage.list().find(item => item.id === "official.aircraft.biplane");
      if (!factory) throw new Error("biplane fixture missing");
      await stage.preview({ kind: "factory", id: factory.id, version: factory.version, digest: factory.digest, params: {} });
      container.style.width = "360px";
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const resized = stage.validate();
      stage.setView("hero");
      const fitted = stage.validate();
      return { resized: resized.camera.position, fitted: fitted.camera.position, size: resized.viewportPixels };
    } finally { stage.dispose(); container.remove(); }
  });
  assert.equal(resizedFraming.size.width, 360);
  assert.ok(Math.hypot(...resizedFraming.resized.map((value, i) => value - resizedFraming.fitted[i])) < 0.01,
    "a model loaded in a narrow stage stays framed when the stage expands");
  for (const path of ["/car-model.html", "/mecha-model.html"]) {
    await page.goto(origin + path);
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#stage canvas");
      return canvas?.width > 32 && canvas.height > 32;
    });
  }
  assert.deepEqual(errors, []);
  console.log("Asset Stage: five views, deterministic PNG and seek, color isolation, rejected pin, GPU resource counts, authenticated GLB input, stale loads, and legacy pages passed.");
} finally {
  await browser?.close();
  server.kill();
}
