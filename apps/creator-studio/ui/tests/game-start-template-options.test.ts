import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

/**
 * 新建 Game 项目的模板下拉守卫（2026-12-01 缺陷）。
 *
 * 背景：`GameStartForm` 曾显式过滤 `flight-checkpoint`，于是 UI 只能看到 3 个声明式模板，
 * 而 SDK `CREATOR_TEMPLATES_V1`、host `assets/creator/templates-index.json` 和 MCP
 * `creator_capabilities_list` 都列了 4 个（含官方「飞行检查点」）。三处不一致让产品入口与
 * 能力目录互相矛盾，验收时只能改用 MCP 建好的项目试玩。
 *
 * 这个测试渲染真实组件（esbuild 转译 + react-dom/server），断言下拉包含目录里的每一个模板；
 * 它不判断「当前 City 布局是否有 fly 锚点」——那是挂载/校验链路的事，不能用隐藏入口替代。
 */
async function gameStartForm() {
  const bundle = await require("esbuild").build({
    entryPoints: [fileURLToPath(new URL("../src/features/project/GameStartForm.tsx", import.meta.url))],
    bundle: true, write: false, format: "esm", platform: "node", jsx: "automatic",
    plugins: [{ name: "game-start-form-test-imports", setup(builder: any) {
      builder.onResolve({ filter: /^react(?:\/.*)?$/ }, (args: any) => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
      builder.onLoad({ filter: /\.(css|jpg|png|svg)$/ }, () => ({ contents: 'export default "fixture"', loader: "js" }));
    } }],
  });
  return (await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`)).GameStartForm;
}

const layout = { worldRevision: "builtin-city", layoutId: "builtin", seed: 20261117, anchorCount: 64, updatedAtMs: 0 };

test("new-project template select lists every declarative template, including the official flight template", async () => {
  const GameStartForm = await gameStartForm();
  const html = renderToStaticMarkup(React.createElement(GameStartForm, {
    cities: [], layouts: [layout], template: "checkpoint-race", worldRevision: "builtin-city",
    busy: false, submitLabel: "创建项目",
    onTemplateChange: () => {}, onLayoutChange: () => {}, onSubmit: () => {},
    codeGameCreating: false, activeCodeTemplateId: null, onCreateCodeTemplate: () => {},
  }));
  const templateSelect = html.match(/<select[^>]*>([\s\S]*?)<\/select>/)![1];
  const values = [...templateSelect.matchAll(/<option value="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(values, ["checkpoint-race", "flight-checkpoint", "ornithopter-flight", "collect-one"]);
  for (const label of ["驾驶检查点竞速", "飞行检查点", "扑翼飞行检查点", "驾驶区域收集"]) {
    assert.ok(templateSelect.includes(label), `new-project select must offer ${label}`);
  }
});
