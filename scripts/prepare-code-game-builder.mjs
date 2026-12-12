import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// F15（RUN-01 Linux 真机验收）：打包会把*当前*运行本脚本的 Node 复制成
// code-game/bin/node，而 creator_code_build / 预览 runner 固定以
// `--experimental-transform-types` 启动它（creator_code_workspace.rs run_node）。
// Node 20 不认这个 flag（22.7+ 才有），装好的 App 里 Studio 构建会直接失败。
// 在复制前用同一 flag 探测，打包机 Node 不满足就让打包失败，而不是发出一个
// 构建不了游戏的安装包。
export function assertTransformTypesSupported(nodePath = process.execPath) {
  const probe = spawnSync(nodePath, ["--experimental-transform-types", "-e", "0"], { encoding: "utf8" });
  if (probe.status !== 0) {
    throw new Error(`Code Game builder needs Node >= 22.7 (--experimental-transform-types); ${nodePath} is ${process.version}. `
      + "Build the desktop bundle with Node 22.");
  }
}
assertTransformTypesSupported();

const repo = path.resolve(import.meta.dirname, "..");
const target = path.join(repo, "apps/desktop/src-tauri/code-game");
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(path.join(target, "bin"), { recursive: true });
const nodeName = process.platform === "win32" ? "node.exe" : "node";
fs.copyFileSync(process.execPath, path.join(target, "bin", nodeName));
// PR12 统一创作模板目录：打包携带所有注册的 Code Game 模板（模板 allow list 的
// 数据源是生成索引 assets/creator/code-templates-index.json；索引缺失时回退
// games/hello-city，保持本脚本在极端场景下仍可独立运行）。
let codeTemplateEntries = ["games/hello-city"];
try {
  const index = JSON.parse(fs.readFileSync(path.join(repo, "assets/creator/code-templates-index.json"), "utf8"));
  const entries = index.templates.map(template => template.source?.entry).filter(Boolean);
  if (entries.length > 0) codeTemplateEntries = entries;
} catch { /* 生成器尚未运行：回退 hello-city。 */ }
// `@oh-agent/city-sdk` has no runtime dependencies: its node_modules only holds
// build-time devDependencies (typescript ~27 MB, esbuild ~10 MB). The packaged
// builder resolves both toolchains from `packages/city-game-sdk/node_modules`
// (buildGame.ts joins `packageRoot/node_modules/typescript/bin/tsc` and imports
// `esbuild`), so neither SDK copy may carry its own node_modules. Shipping them
// added two byte-identical toolchain copies (~79 MB) to the desktop bundle.
const sdkDirectoriesWithoutNodeModules = new Set(["packages/agent-vitals-city-sdk"]);
for (const directory of ["packages/city-game-sdk", "packages/agent-vitals-city-sdk", ...codeTemplateEntries, "scripts/mecha-ts-register.mjs", "scripts/mecha-ts-hook.mjs"]) {
  const source = path.join(repo, directory);
  const destination = path.join(target, directory);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const template = codeTemplateEntries.includes(directory);
  const pruneNodeModules = template || sdkDirectoriesWithoutNodeModules.has(directory);
  fs.cpSync(source, destination, {
    recursive: true,
    dereference: true,
    // The packaged runner uses its own vendor tree. Template-local npm links
    // may point back to the checkout and must never travel in the desktop bundle.
    ...(pruneNodeModules ? {
      filter: entry => {
        const name = path.basename(entry);
        if (name === "node_modules") return false;
        return !(template && name === "dist");
      },
    } : {}),
  });
}
const linkedCitySdk = path.join(target, "packages/city-game-sdk/node_modules/@oh-agent/city-sdk");
fs.rmSync(linkedCitySdk, { recursive: true, force: true });
fs.cpSync(path.join(repo, "packages/agent-vitals-city-sdk"), linkedCitySdk, {
  recursive: true,
  dereference: true,
  filter: entry => path.basename(entry) !== "node_modules",
});

// Keep the managed builder independent of the workspace and its ancestor directories.
for (const dependency of ["three", "@types/three"]) {
  const from = path.join(repo, "apps/agent-city/ui/node_modules", dependency);
  const to = path.join(target, "vendor/node_modules", dependency);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, dereference: true });
}

for (const directory of ["agent-vitals-camera-runtime", "agent-vitals-miami-content"]) {
  const source = path.join(repo, "packages", directory);
  const { name } = JSON.parse(fs.readFileSync(path.join(source, "package.json"), "utf8"));
  const destination = path.join(target, "vendor/node_modules", name);
  fs.mkdirSync(destination, { recursive: true });
  fs.copyFileSync(path.join(source, "package.json"), path.join(destination, "package.json"));
  fs.cpSync(path.join(source, "src"), path.join(destination, "src"), { recursive: true });
}

// Both SDK copies still have to expose their built entry points: the builder
// aliases `@oh-agent/city-sdk` to the package root while resolving subpaths
// against its dist/src tree.
for (const sdkRoot of ["packages/agent-vitals-city-sdk", "packages/city-game-sdk/node_modules/@oh-agent/city-sdk"]) {
  const entry = path.join(target, sdkRoot, "dist/index.js");
  if (!fs.existsSync(entry)) throw new Error(`Pruned SDK copy is missing its built entry: ${entry}`);
}

/**
 * Exactly one TypeScript and one esbuild tree may travel in the bundle. A second
 * copy does not fail the build, it only doubles the app size, so make it loud.
 */
function inspectBundledBuilder(root) {
  const counts = { typescript: 0, esbuild: 0, bytes: 0 };
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const child = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") {
          if (fs.existsSync(path.join(child, "typescript"))) counts.typescript += 1;
          if (fs.existsSync(path.join(child, "esbuild"))) counts.esbuild += 1;
        }
        pending.push(child);
      } else if (entry.isFile()) {
        counts.bytes += fs.statSync(child).size;
      }
    }
  }
  return counts;
}
const bundled = inspectBundledBuilder(target);
if (bundled.typescript !== 1 || bundled.esbuild !== 1) {
  throw new Error(
    `Code Game builder must bundle exactly one typescript and one esbuild toolchain; found typescript×${bundled.typescript}, esbuild×${bundled.esbuild} under ${target}.`,
  );
}

console.log(`Code Game builder ready: ${target} (${(bundled.bytes / 1024 / 1024).toFixed(1)} MB, typescript×1, esbuild×1)`);
