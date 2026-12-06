// Browser interaction regression using a synthetic host; no user City data.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "../apps/desktop/ui-dev/node_modules/playwright/index.mjs";

const generatorSource = readFileSync(new URL("../packages/agent-vitals-city-sdk/src/generatorVersion.ts", import.meta.url), "utf8");
const generatorVersion = Number(generatorSource.match(/export const CITY_GENERATOR_VERSION = (\d+);/)?.[1]);
if (!Number.isSafeInteger(generatorVersion)) throw new Error("Current City generator version could not be read");

const port = await new Promise((resolve, reject) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const value = server.address().port;
    server.close(() => resolve(value));
  });
  server.on("error", reject);
});
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  cwd: new URL("../apps/creator-studio/ui/", import.meta.url), stdio: "ignore",
});
let browser, page;
try {
  const url = `http://127.0.0.1:${port}/`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error("Studio test server exited");
    try { if ((await fetch(url)).ok) { ready = true; break; } } catch { /* wait for Vite */ }
    await delay(100);
  }
  if (!ready) throw new Error("Studio test server did not start");
  browser = await chromium.launch({ headless: true, ...(process.env.CREATOR_TEST_CHROME ? { executablePath: process.env.CREATOR_TEST_CHROME } : {}), args: ["--use-gl=angle", "--use-angle=swiftshader"] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15_000);
  page.on("pageerror", error => console.error("Studio browser error:", error.message));
  await page.addInitScript(() => {
    window.__CITY_ISOLATION_FIXTURE__ = true;
    const city = { schemaVersion: 1, cityId: "city-test", revision: 0, name: "测试沙漠", seed: 42,
      profile: { schemaVersion: 1, id: "arid-dunes", version: 1, biome: "arid", geography: { generator: "arid-dunes-v1", parameters: { dunes: { duneScale: 190, duneAmplitude: 11, orientationDeg: 18 } } }, visuals: { themeId: "desert" } } };
    const project = { projectId: "project-test", revision: 0, title: "测试项目", kind: "city-minigame-project", game: {}, mounts: [], scene: { schemaVersion: 1, objects: [] } };
    const otherProject = { projectId: "project-other", revision: 0, title: "另一个项目", kind: "city-minigame-project", game: {}, mounts: [], scene: { schemaVersion: 1, objects: [] } };
    window.__testProject = project;
    let latestOperations = [];
    window.__testResponses = []; window.__testCommits = 0;
    window.__testTask = null;
    window.__testPublication = false;
    const sessionId = "session-test";
    window.__bindTestCity = revision => { project.cityId = city.cityId; project.cityRevision = city.revision; project.cityLayout = { seed: city.seed, worldRevision: revision, layout: { schemaVersion: 1, id: "synthetic-layout", coordinateSystem: "city-local-m-v1", anchors: [], links: [] } }; window.dispatchEvent(new Event("__CREATOR_PROJECT_CHANGED__")); };
    window.__AV_PLUGIN_INSTANCE__ = "studio-test";
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command !== "plugin_request") return {};
      const request = args.request;
      if (request.method === "plugin.call.respond") { window.__testResponses.push(request.payload); return { version: 1, requestId: request.requestId, ok: true, result: {} }; }
      if (request.method === "creator.scene.preview") latestOperations = structuredClone(request.payload.operations);
      if (request.method === "creator.project.commit") {
        window.__testCommits++; project.revision++;
        for (const operation of latestOperations) if (operation.op === "city.patch.upsert") project.cityPatch = structuredClone(operation.patch);
      }
      const results = { "creator.city.list": { cities: [{ cityId: city.cityId, revision: 0, name: city.name }], nextCursor: null },
        "creator.city.read": city, "creator.city.world_package.read": { worldPackage: null }, "creator.city.diagnostic.record": {}, "creator.project.list": { projects: [{ projectId: project.projectId, revision: project.revision, title: project.title }, { projectId: otherProject.projectId, revision: otherProject.revision, title: otherProject.title }] }, "creator.project.read": structuredClone(request.payload?.projectId === otherProject.projectId ? otherProject : project), "creator.layout.list": { layouts: [] },
        "creator.project.publication": { projectId: request.payload?.projectId, revision: request.payload?.revision, status: window.__testPublication ? "published" : "unpublished", releaseId: window.__testPublication ? "release-test" : null },
        "creator.scene.preview": { previewId: "preview-test", projectId: project.projectId, baseRevision: request.payload.baseRevision, expiresInMs: 600000, changedObjects: [{ id: "skinId", action: "updated" }] },
        "creator.session.list": { sessions: [{ sessionId, label: "回归会话", state: "open", createdAtMs: 1, updatedAtMs: 1, latestTask: null }] },
        "creator.session.open": { sessionId, jobs: window.__testTask ? [window.__testTask] : [] },
        "creator.session.status": { jobs: window.__testTask ? [window.__testTask] : [] },
        "creator.connection.status": { connections: [] },
        "creator.capabilities.status": { studioOnline: true, connections: [], capabilities: [] },
        "creator.task.status": window.__testTask,
        "creator.events.subscribe": { events: [], nextAfterEventId: 0, hasMore: false, waitTimedOut: true },
        "creator.city.source.export": { directoryName: "city-source-1234", cityRevision: 0, assetCount: 0 } };
      if (request.method === "creator.events.subscribe") await new Promise(resolve => setTimeout(resolve, 250));
      return { version: 1, requestId: request.requestId, ok: true, result: results[request.method] ?? {} };
    } } };
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByRole("navigation", { name: "项目与实例" }).getByRole("button", { name: /City 实例/ }).click();
  await page.getByRole("button", { name: /测试沙漠/ }).click();
  await page.getByRole("button", { name: "打开只读预览", exact: true }).click();
  const back = page.getByRole("button", { name: "返回项目视图" });
  await back.waitFor();
  await page.waitForFunction(() => window.__CITY_VIEWPORT_PROBE__?.().worldRevision, null, { timeout: 60000 });
  const worldRevision = await page.evaluate(() => window.__CITY_VIEWPORT_PROBE__().worldRevision);
  const road = await page.evaluate(() => window.__CITY_VIEWPORT_PROBE__().roadCandidate);
  if (!road) throw new Error("Synthetic City has no editable road for preview test");
  await page.getByRole("button", { name: "导出城市源码…" }).click();
  await page.getByText(/城市源码已导出/).waitFor();
  await back.click();
  if (await back.count()) throw new Error("City preview did not close");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("__AV_PLUGIN_COMMAND__", {
    detail: { version: 1, instanceId: "studio-test", requestId: "test-projects", commandId: "creator.project.back" },
  })));
  await page.getByRole("button", { name: "继续编辑 测试项目" }).click();
  // A host-side publish can bypass the Studio bridge event entirely. The open
  // project must observe the authoritative record and enable release actions.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("__AV_PLUGIN_COMMAND__", {
    detail: { version: 1, instanceId: "studio-test", requestId: "test-release-panel", commandId: "creator.workspace.release" },
  })));
  const releaseButton = page.locator(".candidate-panel button").filter({ hasText: "试玩正式版" });
  await releaseButton.waitFor({ state: "attached" });
  await page.waitForFunction(() => [...document.querySelectorAll(".candidate-panel button")].some(button => button.textContent === "试玩正式版" && button.disabled));
  await page.evaluate(() => { window.__testPublication = true; });
  await page.waitForFunction(() => [...document.querySelectorAll(".candidate-panel button")].some(button => button.textContent === "试玩正式版" && !button.disabled), null, { timeout: 12_000 });
  await page.evaluate(() => { window.__testPublication = false; });
  await page.waitForFunction(() => [...document.querySelectorAll(".candidate-panel button")].some(button => button.textContent === "试玩正式版" && button.disabled), null, { timeout: 12_000 });
  await page.getByRole("tab", { name: "城市", exact: true }).click();
  const sendCall = async (id, method, payload) => page.evaluate(({ id, method, payload }) => {
    window.dispatchEvent(new CustomEvent("__AV_PLUGIN_EVENT__", { detail: { version: 1, source: "host", payload: { kind: "plugin.call.request", call: { callId: `pc_${id.repeat(32)}`, method, payload } } } }));
  }, { id, method, payload });
  await sendCall("a", "creator.scene.preview", { projectId: "project-test", baseRevision: 0, operations: [{ op: "skin.select", skinId: "miami-vice" }] });
  await page.waitForFunction(() => window.__testResponses.some(item => item.callId === `pc_${"a".repeat(32)}`));
  await sendCall("b", "creator.project.commit", { projectId: "project-test", previewId: "preview-test", expectedRevision: 0, operationId: "op-test" });
  await page.getByRole("region", { name: "确认外部 Agent 修改" }).waitFor();
  await page.waitForFunction(() => window.__testResponses.some(item => item.callId === `pc_${"b".repeat(32)}` && item.response.error?.code === "creator_confirmation_required"));
  await sendCall("e", "creator.operation.status", { projectId: "project-test", operationId: "op-test" });
  await page.waitForFunction(() => window.__testResponses.some(item => item.callId === `pc_${"e".repeat(32)}` && item.response.result?.status === "awaiting_confirmation"));
  if (await page.evaluate(() => window.__testCommits) !== 0) throw new Error("Agent commit ran without confirmation");
  await page.getByRole("button", { name: "确认保存" }).click();
  await page.getByText(/Agent 修改已确认并保存/).waitFor();
  if (await page.evaluate(() => window.__testCommits) !== 1) throw new Error("User approval did not commit exactly once");
  await sendCall("c", "creator.scene.preview", { projectId: "project-test", baseRevision: 1, operations: [{ op: "skin.select", skinId: "miami-vice" }] });
  await page.waitForFunction(() => window.__testResponses.some(item => item.callId === `pc_${"c".repeat(32)}`));
  await sendCall("d", "creator.project.commit", { projectId: "project-test", previewId: "preview-test", expectedRevision: 1, operationId: "op-cancel" });
  const approval = page.getByRole("region", { name: "确认外部 Agent 修改" });
  await approval.getByRole("button", { name: "取消" }).click();
  if (await page.evaluate(() => window.__testCommits) !== 1) throw new Error("Cancelled edit changed the project");
  const patch = { version: 1, seed: 42, scaleTier: 1, updatedAt: 0, roadOps: [], siteOps: [], buildingMoves: { building: "parcel" }, suppressedContext: [] };
  await sendCall("f", "creator.scene.preview", { projectId: "project-test", baseRevision: 1, operations: [{ op: "city.patch.upsert", patch }] });
  await page.waitForFunction(() => window.__testResponses.some(item => item.callId === `pc_${"f".repeat(32)}`));
  await sendCall("9", "creator.project.commit", { projectId: "project-test", previewId: "preview-test", expectedRevision: 1, operationId: "op-no-viewport" });
  const unavailable = page.getByRole("region", { name: "确认外部 Agent 修改" });
  await unavailable.waitFor();
  if (!await unavailable.getByRole("button", { name: "确认保存" }).isDisabled()) throw new Error("City patch approval was enabled without a 3D preview");
  await unavailable.getByRole("button", { name: "取消" }).click();
  await page.evaluate(revision => window.__bindTestCity(revision), worldRevision);
  await page.waitForFunction(() => window.__CITY_VIEWPORT_PROBE__?.().worldRevision, null, { timeout: 60000 });
  await sendCall("1", "creator.scene.preview", { projectId: "project-test", baseRevision: 1, operations: [{ op: "city.patch.upsert", patch: { ...patch, buildingMoves: {}, generatorVersion } }] });
  await page.waitForFunction(() => window.__testResponses.some(item => item.callId === `pc_${"1".repeat(32)}`));
  await sendCall("2", "creator.project.commit", { projectId: "project-test", previewId: "preview-test", expectedRevision: 1, operationId: "op-city-preview" });
  const cityApproval = page.getByRole("region", { name: "确认外部 Agent 修改" });
  await cityApproval.getByText(/三维临时预览已显示/).waitFor({ timeout: 60000 });
  if (await page.evaluate(() => window.__testCommits) !== 1) throw new Error("3D preview persisted without approval");
  await cityApproval.getByRole("button", { name: "取消" }).click();
  if (await page.evaluate(() => window.__testCommits) !== 1) throw new Error("Cancelling the 3D preview persisted changes");
  await sendCall("3", "creator.scene.preview", { projectId: "project-test", baseRevision: 1, operations: [{ op: "city.patch.upsert", patch: { ...patch, buildingMoves: {}, generatorVersion, siteOps: [{ t: "remove", id: "missing-site" }] } }] });
  await page.waitForFunction(() => window.__testResponses.some(item => item.callId === `pc_${"3".repeat(32)}`));
  await sendCall("4", "creator.project.commit", { projectId: "project-test", previewId: "preview-test", expectedRevision: 1, operationId: "op-stale-preview" });
  const stale = page.getByRole("region", { name: "确认外部 Agent 修改" });
  await stale.getByText(/预览失败或包含失效项/).waitFor({ timeout: 60000 });
  if (!await stale.getByRole("button", { name: "确认保存" }).isDisabled()) throw new Error("Stale City patch was enabled for approval");
  await stale.getByRole("button", { name: "取消" }).click();
  if (await page.evaluate(() => window.__testCommits) !== 1) throw new Error("Stale preview persisted changes");
  const roadPatch = { ...patch, buildingMoves: {}, generatorVersion, roadOps: [{ t: "restyle", edge: road.id, width: road.width === 5 ? 8 : 5 }] };
  await sendCall("5", "creator.scene.preview", { projectId: "project-test", baseRevision: 1, operations: [{ op: "city.patch.upsert", patch: roadPatch }] });
  await page.waitForFunction(() => window.__testResponses.some(item => item.callId === `pc_${"5".repeat(32)}`));
  await sendCall("6", "creator.project.commit", { projectId: "project-test", previewId: "preview-test", expectedRevision: 1, operationId: "op-road-preview" });
  const roadApproval = page.getByRole("region", { name: "确认外部 Agent 修改" });
  await roadApproval.getByText(/基准路网已匹配，三维临时预览已显示/).waitFor({ timeout: 60000 });
  if (await roadApproval.getByRole("button", { name: "确认保存" }).isDisabled()) throw new Error("Valid road change was not available for confirmation");
  if (await page.evaluate(() => window.__testCommits) !== 1) throw new Error("Road preview persisted changes");
  await roadApproval.getByRole("button", { name: "确认保存" }).click();
  await page.getByText(/Agent 修改已确认并保存/).waitFor();
  if (await page.evaluate(() => window.__testCommits) !== 2) throw new Error("Confirmed road edit did not commit exactly once");
  const savedRoad = await page.evaluate(() => window.__testProject.cityPatch?.roadOps?.[0]);
  if (savedRoad?.edge !== road.id || savedRoad?.width !== roadPatch.roadOps[0].width) throw new Error("Confirmed road edit did not survive project reload");
  console.log("Creator Studio synthetic browser: City navigation and patch confirmation passed.");

  const tabs = page.getByRole("tablist", { name: "作品工作区" });
  // 模型视图（08edadef）加入后工作区是五页签：城市/模型/玩法/剧情/测试。按名字断言，
  // 再混入或重复页签时给出可见差异，而不是只对数量猜。
  const tabLabels = await tabs.getByRole("tab").allTextContents();
  if (tabLabels.join("|") !== "城市|模型|玩法|剧情|测试") throw new Error(`Expected one five-tab workspace navigation, got: ${tabLabels.join("|")}`);
  await tabs.getByRole("tab", { name: "剧情", exact: true }).click();
  await page.getByRole("region", { name: "作品内容" }).getByRole("button", { name: "关闭内容" }).waitFor();
  if (await page.getByRole("navigation", { name: "编辑工具" }).count()) throw new Error("Content drawer repeats workspace tabs");
  await tabs.getByRole("tab", { name: "测试", exact: true }).click();
  await tabs.getByRole("tab", { name: "测试", exact: true, selected: true }).waitFor();
  await tabs.getByRole("tab", { name: "模型", exact: true }).click();
  await page.getByRole("region", { name: "模型视图" }).waitFor();
  await tabs.getByRole("tab", { name: "城市", exact: true }).click();
  await page.getByRole("button", { name: "关闭内容" }).click();
  console.log("Creator Studio synthetic browser: workspace tab navigation passed.");

  await page.evaluate(() => {
    const project = window.__testProject;
    delete project.cityId;
    delete project.cityRevision;
    delete project.cityPatch;
    project.cityLayout.worldRevision = "city-road-v2:42:old-saved-layout";
    window.dispatchEvent(new Event("__CREATOR_PROJECT_CHANGED__"));
  });
  await page.waitForFunction(() => {
    const probe = window.__CITY_VIEWPORT_PROBE__?.();
    return probe?.firstModelFrame && probe?.editable && probe?.worldRevision !== "city-road-v2:42:old-saved-layout";
  }, null, { timeout: 60000 });
  const collider = { id: "review-box", kind: "collider", shape: "box", sizeMeters: { x: 4, y: 2, z: 3 },
    transform: { positionMeters: { x: 0, y: 1, z: 0 }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } } };
  await sendCall("7", "creator.scene.preview", { projectId: "project-test", baseRevision: 2, operations: [{ op: "scene.object.upsert", object: collider }] });
  await page.waitForFunction(() => window.__testResponses.some(item => item.callId === `pc_${"7".repeat(32)}` && item.response.ok));
  await page.evaluate(() => {
    window.__testTask = {
      kind: "studio-task", taskId: "task-test", sessionId: "session-test", goalId: "goal-test",
      goalRevision: 1, humanRequest: "创建一个 Box", planRevision: 1, phase: "awaiting-review", proposedChangeSetId: "preview-test",
      artifact: { kind: "creator-project", projectId: "project-test", expectedRevision: 2 },
      evidence: [{ evidenceId: "evidence-test", planRevision: 1, criterionId: "agent-preview", kind: "preview",
        trustLevel: "host-observed", summary: "新增 1 项", createdAtMs: 1,
        data: { previewId: "preview-test", changedObjects: [{ id: "review-box", kind: "sceneObject" }] } }],
    };
  });
  await page.getByText("完整场景预览已显示 · 等待确认").waitFor({ timeout: 60000 });
  await page.getByText(/使用当前城市视图，项目绑定布局较旧/).waitFor();
  await page.waitForFunction(() => {
    const base = window.__CITY_VIEWPORT_PROBE__?.();
    const preview = window.__CITY_AGENT_PREVIEW_PROBE__?.();
    const target = preview?.scene?.camera?.target;
    return preview?.worldRevision === base?.worldRevision && Array.isArray(target)
      && Math.hypot(target[0], target[1] - 0.5, target[2]) < 0.1;
  });
  await page.getByRole("button", { name: "查看修改前", exact: true }).click();
  await page.getByRole("button", { name: "查看改动", exact: true }).click();
  await page.getByRole("button", { name: "查看修改前", exact: true }).waitFor();
  if (await page.evaluate(() => window.__testCommits) !== 2) throw new Error("Scene preview persisted before confirmation");
  console.log("Creator Studio synthetic browser: one tab row, isolated preview and camera framing passed.");

  // 草稿门：改玩法 JSON 制造草稿，切到另一个项目；取消保留草稿，再丢弃才切换。
  await page.getByRole("tab", { name: "玩法", exact: true }).click();
  await page.waitForTimeout(300);
  const gameSummary = page.getByText("高级：编辑玩法规则 JSON");
  if (!(await page.getByLabel("Mini-game JSON").isVisible())) await gameSummary.click();
  await page.getByLabel("Mini-game JSON").fill('{"draft":true}');
  const backToProjects = requestId => page.evaluate(id => window.dispatchEvent(new CustomEvent("__AV_PLUGIN_COMMAND__", {
    detail: { version: 1, instanceId: "studio-test", requestId: id, commandId: "creator.project.back" },
  })), requestId);
  await backToProjects("draft-back-1");
  await page.getByRole("button", { name: "继续编辑 另一个项目" }).click();
  const draftDialog = page.getByRole("dialog", { name: "有未提交的草稿" });
  await draftDialog.waitFor();
  await draftDialog.getByRole("button", { name: "取消，留在当前作品" }).click();
  await draftDialog.waitFor({ state: "detached" });
  // 回到原项目会重新装配 City 引擎，主线程可能忙十几秒；这里放宽单步超时，
  // 否则点击本身会在页面忙碌时被判超时（不是按钮不可点）。
  await page.getByRole("button", { name: "继续编辑 测试项目" }).click({ timeout: 60000 });
  await page.getByRole("tab", { name: "玩法", exact: true }).click({ timeout: 60000 });
  await page.waitForTimeout(600);
  if (!(await page.getByLabel("Mini-game JSON").isVisible())) await gameSummary.click();
  if (await page.getByLabel("Mini-game JSON").inputValue() !== '{"draft":true}') throw new Error("Cancelling the draft dialog discarded the draft");
  await backToProjects("draft-back-2");
  await page.getByRole("button", { name: "继续编辑 另一个项目" }).click();
  await draftDialog.waitFor();
  await draftDialog.getByRole("button", { name: "丢弃草稿并继续" }).click();
  await page.getByText("另一个项目", { exact: true }).first().waitFor();
  console.log("Creator Studio synthetic browser: draft discard dialog and project switch passed.");
} catch (error) {
  if (page) console.error(await page.getByRole("status").allTextContents().catch(() => []));
  throw error;
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
