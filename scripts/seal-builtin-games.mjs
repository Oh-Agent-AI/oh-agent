#!/usr/bin/env node
// builtin-games sealed build 流水线（迁移 SPEC §8.2/§8.3，PR-08 主体第一刀）。
//
// 逐包调用 city-game-sdk/scripts/buildGame.ts（与各包 `npm run build` 同一命令，
// 外加仓库统一的 TS resolve 钩子）→ 产物 + manifest 进注册表 → digest 锁定
// （字节级复核 buildId/manifestDigest/bundleDigest/contentDigest）→ 清掉同一包
// dist/ 下陈旧 build → 输出校验报告并写注册表文件。
//
// 幂等：确定性构建（无时间戳）让重跑得到同一 buildId 与同一注册表字节；
// 已存在的 sealed 目录按字节复核而不是重建。
//
// 用法：node scripts/seal-builtin-games.mjs [--skip-build]
//   --skip-build  不重新构建，只复核既有 sealed 目录并写注册表。

import { join, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";
import {
  SDK_BUILD_GAME,
  TS_RESOLVE_REGISTER,
  ROOT,
  buildRegistryEntries,
  discoverGamePackages,
  findVerifiedSealedBuild,
  pruneStaleBuilds,
  verifySealedBuild,
  writeRegistryFiles,
} from "./builtin-games-lib.mjs";

const skipBuild = process.argv.includes("--skip-build");
const packages = discoverGamePackages();
const games = [];
const failures = [];

for (const pkg of packages) {
  const label = `${pkg.packageDir} (${pkg.gameId})`;
  let buildId = null;
  if (!skipBuild) {
    process.stdout.write(`seal: building ${label}\n`);
    // 与各包 package.json 的 build 脚本同一命令：--experimental-transform-types
    // + 仓库 resolve 钩子（SDK 源内扩展名 import 需要它），stdout 只有结果 JSON。
    // Windows: Node 的 ESM 入口不接受裸绝对路径（ERR_UNSUPPORTED_ESM_URL_SCHEME，
    // 绝对路径被当成 'c:' 协议），也不接受 file:// URL（会被当成相对路径拼成
    // C:\...\file:\...）。cwd 固定是仓库根，所以入口与 resolve 钩子都用相对 POSIX 路径。
    // "./" 前缀不能省：Node 把不带 "./" 的 specifier 当**包名**解析
    // （ERR_MODULE_NOT_FOUND: Cannot find package 'scripts'）。
    const buildGameEntry = `./${relative(ROOT, SDK_BUILD_GAME).split(sep).join("/")}`;
    const resolveHook = `./${relative(ROOT, TS_RESOLVE_REGISTER).split(sep).join("/")}`;
    const spawned = spawnSync(process.execPath, [
      "--experimental-transform-types",
      "--import", resolveHook,
      buildGameEntry,
      "--workspace", pkg.dir,
      "--out", pkg.distDir,
    ], { cwd: ROOT, encoding: "utf8" });
    let buildResult = null;
    try {
      buildResult = JSON.parse(spawned.stdout ?? "");
    } catch {
      buildResult = null;
    }
    if (spawned.status !== 0 || !buildResult || buildResult.ok !== true) {
      failures.push({
        packageDir: pkg.packageDir,
        gameId: pkg.gameId,
        stage: "build",
        diagnostics: buildResult?.diagnostics ?? [spawned.stderr?.trim() || `build exited with status ${spawned.status}`],
      });
      continue;
    }
    buildId = buildResult.buildId;
  }

  const verified = skipBuild
    ? findVerifiedSealedBuild(pkg)
    : verifySealedBuild(join(pkg.distDir, buildId));
  const verifiedResult = verified.ok ? (verified.verified ?? verified) : verified;
  if (!verifiedResult.ok) {
    failures.push({ packageDir: pkg.packageDir, gameId: pkg.gameId, stage: "verify", diagnostics: verifiedResult.diagnostics });
    continue;
  }
  const prunedStaleBuilds = skipBuild ? 0 : pruneStaleBuilds(pkg, verifiedResult.record.buildId);
  games.push({
    packageDir: pkg.packageDir,
    gameId: pkg.gameId,
    buildId: verifiedResult.record.buildId,
    bundleDigest: verifiedResult.record.bundleDigest,
    contentDigest: verifiedResult.record.contentDigest,
    byteLength: verifiedResult.record.byteLength,
    sealed: true,
    built: !skipBuild,
    prunedStaleBuilds,
  });
}

if (failures.length > 0) {
  process.stdout.write(`${JSON.stringify({ ok: false, script: "scripts/seal-builtin-games.mjs", failures, games }, null, 2)}\n`);
  process.exitCode = 1;
} else {
  const assembled = buildRegistryEntries(packages);
  if (!assembled.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, script: "scripts/seal-builtin-games.mjs", failures: [{ stage: "registry", diagnostics: assembled.diagnostics }], games }, null, 2)}\n`);
    process.exitCode = 1;
  } else {
    const written = writeRegistryFiles(assembled.registry);
    process.stdout.write(`${JSON.stringify({
      ok: true,
      script: "scripts/seal-builtin-games.mjs",
      registry: { ...written, registryDigest: assembled.registry.registryDigest, entries: assembled.registry.entries.length },
      games,
    }, null, 2)}\n`);
  }
}
