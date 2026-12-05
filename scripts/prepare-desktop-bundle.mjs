#!/usr/bin/env node
import { runNpm } from "./run-npm.mjs";

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { buildOfficialPlugins } from "./official-plugins.mjs";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "..");
const authoritySource = readFileSync(path.join(repo, "crates/agent-vitals-data/src/authority.rs"), "utf8");
const expectedSchema = authoritySource.match(/pub const SCHEMA_VERSION: i64 = (\d+);/)?.[1];
if (!expectedSchema) throw new Error("Cannot read authority schema version from source");

runNpm(["--prefix", "apps/desktop/ui-dev", "run", "build:react"], {
  cwd: repo,
  stdio: "inherit",
});

// 官方插件（creator-studio）依赖 workspace 包 `@oh-agent/city-sdk`，它的
// `main` 指向 `dist/index.js`；不先构建会得到 Vite 的 "Failed to resolve entry
// for package @oh-agent/city-sdk"（Windows CI 实测）。这里在任何插件构建
// 之前把 SDK 装好并构建，保证本地与 CI 同一条路径。
{
  const citySdk = path.join(repo, "packages/agent-vitals-city-sdk");
  if (existsSync(path.join(citySdk, "package.json"))) {
    runNpm(["ci"], { cwd: citySdk, stdio: "inherit" });
    runNpm(["run", "build"], { cwd: citySdk, stdio: "inherit" });
  }
}

// creator-studio 直接引用 agent-city 的视口源码，Rollup 会从源文件目录
// （apps/agent-city/ui）向上解析依赖。CI 的 fresh checkout 里那里没有
// node_modules，于是 three / mp4-muxer 等逐个解析失败。先把 city 的依赖装好，
// 后续插件构建共享这棵树；buildOfficialPlugins 仍会各自 npm ci。
{
  const cityUi = path.join(repo, "apps/agent-city/ui");
  if (existsSync(path.join(cityUi, "package.json"))) {
    runNpm(["ci"], { cwd: cityUi, stdio: "inherit" });
  }
}

// PR-4 解耦后 agent-city 经公开入口消费 city-game-sdk 的 dist（不再把它的源码
// 编进 Vite），dist 必须在插件构建前存在。Node 从该包向上解析 @oh-agent/city-sdk，
// 不会进入 apps/agent-city/ui/node_modules；lockfile 把 file: 依赖装成符号链接，
// 所以 city-sdk 必须已经构建。3fc7e243 的 CI Linux/Windows 包在身份检查
// 通过后死在这里；同一 SHA 的本地正式包是因为打包前额外执行了
// `npm ci --prefix packages/city-game-sdk` 才过的。
{
  const gameSdk = path.join(repo, "packages/city-game-sdk");
  if (existsSync(path.join(gameSdk, "package.json"))) {
    runNpm(["ci"], { cwd: gameSdk, stdio: "inherit" });
    runNpm(["run", "build"], { cwd: gameSdk, stdio: "inherit" });
  }
}

// The views also import trusted game and camera source through workspace links.
for (const directory of [
  "packages/agent-vitals-camera-runtime",
  "packages/agent-vitals-city-game-runtime",
  "games/miami-driving",
  "games/miami-flight",
  "games/miami-mecha",
]) {
  runNpm(["ci"], { cwd: path.join(repo, directory), stdio: "inherit" });
}

// City and Studio import the asset runtime's public dist entry.
{
  const assetRuntime = path.join(repo, "packages/agent-vitals-asset-runtime");
  runNpm(["ci"], { cwd: assetRuntime, stdio: "inherit" });
  runNpm(["run", "build"], { cwd: assetRuntime, stdio: "inherit" });
}

{
  const probe = process.env.AGENT_VITALS_PLUGIN_ISOLATION_PROBE === "1";
  buildOfficialPlugins({ install: true, probe });
}

await import("./prepare-code-game-builder.mjs");

// The packager consumes exactly the selected sealed builds and a matching Host catalog.
execFileSync(process.execPath, [path.join(repo, "scripts/prepare-builtin-game-resources.mjs")], { cwd: repo, stdio: "inherit" });

execFileSync("cargo", ["build", "--release", "-p", "agent-vitals"], {
  cwd: repo,
  stdio: "inherit",
});

const binary = path.join(repo, "target/release", process.platform === "win32" ? "agent-vitals.exe" : "agent-vitals");
const info = JSON.parse(execFileSync(binary, ["--build-info"], { encoding: "utf8" }));
if (String(info.authority_schema) !== expectedSchema) {
  throw new Error(`Bundled CLI schema v${info.authority_schema ?? "unknown"} differs from source v${expectedSchema}`);
}
console.log(`Bundled CLI ready: authority schema v${expectedSchema}`);
