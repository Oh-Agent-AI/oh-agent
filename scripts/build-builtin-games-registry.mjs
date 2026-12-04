#!/usr/bin/env node
// builtin-games 注册表生成（迁移 SPEC §8.2/§8.3，PR-08 主体第一刀）。
//
// 输入：games/*/dist/<buildId>/ 下各包已产出的 sealed build（六包 `npm run build`
// 产物）。输出：apps/agent-city/ui/src/game/runtime/builtin-games.json（聚合注册表：
// manifest 字段 + sealed build digest + bundle 路径 + sealed 标记 + 活动绑定）及其
// 类型孪生模块 builtinGamesRegistry.generated.ts。
//
// 不执行 build；某包没有恰好一个可校验的 sealed build 时显式失败并指向
// scripts/seal-builtin-games.mjs。digest 用 city-game-sdk 的 canonical sha256
// 惯例（见 scripts/builtin-games-lib.mjs）。可重复执行：同样产物 → 同样字节，
// 重跑 diff 为空。
//
// 用法：node scripts/build-builtin-games-registry.mjs

import { buildRegistryEntries, discoverGamePackages, writeRegistryFiles } from "./builtin-games-lib.mjs";

const result = buildRegistryEntries(discoverGamePackages());
if (!result.ok) {
  for (const line of result.diagnostics) process.stderr.write(`error: ${line}\n`);
  process.exitCode = 1;
} else {
  const written = writeRegistryFiles(result.registry);
  process.stdout.write(`${JSON.stringify({
    ok: true,
    script: "scripts/build-builtin-games-registry.mjs",
    registry: { ...written, registryDigest: result.registry.registryDigest, entries: result.registry.entries.length },
    games: result.games,
  }, null, 2)}\n`);
}
