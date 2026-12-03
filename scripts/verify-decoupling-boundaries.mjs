#!/usr/bin/env node
// City/Game 解耦边界守卫（docs/CITY_GAME_DECOUPLING_PHASE1_AUDIT_2026-12-03.md 任务 05）。
//
// 目的：解耦期间**禁止新增**跨边界 import。已知历史越界记入 baseline
// （scripts/decoupling-boundaries.baseline.json）——baseline 只许随解耦 PR 减少，
// 不许增加；出现任何不在 baseline 里的新边直接红。它不是迁移工具，是防倒退的栅栏。
//
// 规则（import 级；Rust↔TS 双实现契约不在扫描范围，见审计文档）：
//   app->app                  跨应用源码引用（历史主体：creator-studio → agent-city）
//   app->package-internal     应用经相对路径钻进包 src/，或绕过 exports 的深子路径
//   app->package-undeclared   应用 import 包但 package.json 未声明依赖
//   package->package-*        包对包同上（internal / undeclared）
//   game->package-*           games/ 内容对包同上
//   package->app / game->app  反向依赖：硬红线，baseline 不允许有条目（--update 拒绝写入）
//   app->game / package->game 应用或包反向消费 games/ 内容：硬红线
// 公开入口定义：bare specifier 恰为包名，或子路径命中该包 package.json "exports" 的键。
// scripts/ 顶层验证脚本属工具层，只统计不拦截（已知债，见审计文档）。
// src-tauri/code-game/ 下是宿主内嵌拷贝（vendored），非 import 边，不扫。
//
// 用法：
//   node scripts/verify-decoupling-boundaries.mjs            # 守卫（CI：city_guards）
//   node scripts/verify-decoupling-boundaries.mjs --update   # 重生成 baseline（应只减不增）
//   node scripts/verify-decoupling-boundaries.mjs --json     # 机器可读

import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from "node:fs";
import { join, relative, resolve, dirname, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const BASELINE = join(HERE, "decoupling-boundaries.baseline.json");
const HARD_RULES = new Set(["package->app", "game->app", "app->game", "package->game"]);
const SCAN_EXT = new Set([".ts", ".tsx", ".mts", ".cts", ".mjs", ".cjs", ".js", ".jsx"]);
const SKIP_DIR = new Set(["node_modules", "dist", "target", "pkg", ".git", ".pnpm-store", "coverage"]);
const SKIP_SUFFIX = [".iife.js", ".min.js"];

const units = [];
for (const kind of ["apps", "packages", "games"]) {
  const base = join(ROOT, kind);
  if (!existsSync(base)) continue;
  for (const name of readdirSync(base)) {
    if (name === "agent-vitals-python") continue; // Python 包，无 TS import 面
    const dir = `${kind}/${name}`;
    const kindOf = kind === "apps" ? "app" : existsSync(join(ROOT, dir, "package.json")) ? "package" : "game";
    const roots = kindOf === "app"
      ? { "apps/agent-city": ["ui/src", "ui/tests", "ui/scripts", "mcp"],
          "apps/creator-studio": ["ui/src", "ui/tests"],
          "apps/desktop": ["ui-dev/src", "ui-dev/tests", "src-tauri/tests", "src-tauri/embedded_city_sdk"],
          "apps/cli": [] }[dir] ?? ["src"]
      : ["src", "tests"];
    units.push({ dir, kind: kindOf, roots: roots.filter(r => existsSync(join(ROOT, dir, r))) });
  }
}
const unitOf = abs => units.find(u => abs.startsWith(join(ROOT, u.dir) + sep));

const registry = new Map(); // npm name -> { dir, exports: string[] }
for (const u of units.filter(u => u.kind === "package")) {
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, u.dir, "package.json"), "utf8"));
    registry.set(pkg.name, { dir: u.dir, exports: Object.keys(pkg.exports ?? {}) });
  } catch { /* 包损坏时按未注册处理 */ }
}

function* walkFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIR.has(entry.name)) continue;
      yield* walkFiles(full);
    } else if (SCAN_EXT.has(extname(entry.name)) && !SKIP_SUFFIX.some(s => entry.name.endsWith(s))) {
      yield full;
    }
  }
}

function nearestPackageJson(file) {
  let dir = dirname(file);
  while (dir.startsWith(ROOT)) {
    const candidate = join(dir, "package.json");
    if (existsSync(candidate)) {
      try {
        const pkg = JSON.parse(readFileSync(candidate, "utf8"));
        return new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies,
          ...pkg.optionalDependencies, ...pkg.peerDependencies }));
      } catch { return new Set(); }
    }
    dir = dirname(dir);
  }
  return new Set();
}

function resolveRelative(file, spec) {
  const base = resolve(dirname(file), spec);
  const candidates = extname(base) ? [base]
    : [".ts", ".tsx", ".mts", ".js", ".mjs", ".jsx", "/index.ts", "/index.tsx", "/index.js", "/index.mjs"]
        .map(ext => base + ext);
  return candidates.find(c => existsSync(c) && statSync(c).isFile());
}

const edges = []; // { rule, from, to }
for (const u of units) {
  for (const root of u.roots) {
    for (const file of walkFiles(join(ROOT, u.dir, root))) {
      const relFile = relative(ROOT, file).split(sep).join("/");
      const declared = u.kind === "app" ? null : nearestPackageJson(file); // 应用按「应用根 package.json」判声明
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g)) {
        const spec = match[1];
        let target; // { key, rule }
        if (spec.startsWith(".") || spec.startsWith("/")) {
          const resolved = resolveRelative(file, spec);
          if (!resolved) continue;
          const tu = unitOf(resolved);
          if (!tu || tu.dir === u.dir) continue;
          target = { key: `${tu.dir}/${relative(join(ROOT, tu.dir), resolved).split(sep).join("/")}` };
          if (u.kind === "app" && tu.kind === "app") target.rule = "app->app";
          else if (u.kind === "app" && tu.kind === "package") target.rule = "app->package-internal";
          else if (u.kind === "app" && tu.kind === "game") target.rule = "app->game";
          else if (u.kind === "game" && tu.kind === "app") target.rule = "game->app";
          else if (u.kind === "game" && tu.kind === "package") target.rule = "game->package-internal";
          else if (u.kind === "package" && tu.kind === "app") target.rule = "package->app";
          else if (u.kind === "package" && tu.kind === "package") target.rule = "package->package-internal";
          else if (u.kind === "package" && tu.kind === "game") target.rule = "package->game";
        } else {
          const hit = [...registry.entries()].find(([name]) => spec === name || spec.startsWith(name + "/"));
          if (!hit) continue;
          const [name, pkg] = hit;
          // 子路径规范化：bare specifier 的子路径形如 "/host"，而 exports 键是 "./host"，
          // 不归一就会把公开子路径误判成 internal（2026-12-03 首版实锤）。
          const raw = spec.slice(name.length);
          const subpath = raw === "" ? "" : "./" + raw.replace(/^\//, "");
          const isPublic = subpath === "" || pkg.exports.includes(subpath);
          const isDeclared = (u.kind === "app"
            ? nearestPackageJson(file)
            : declared ?? nearestPackageJson(file)).has(name);
          if (isPublic && isDeclared) continue;
          target = { key: spec };
          const pair = `${u.kind}->package-${isPublic ? "undeclared" : "internal"}`;
          target.rule = pair;
        }
        if (target?.rule) edges.push({ rule: target.rule, from: relFile, to: target.key });
      }
    }
  }
}

const grouped = {};
for (const e of edges) (grouped[e.rule] ??= new Map()).set(`${e.from} -> ${e.to}`, e);

const update = process.argv.includes("--update");
const jsonOut = process.argv.includes("--json");

const hard = edges.filter(e => HARD_RULES.has(e.rule));
if (hard.length) {
  console.error(`硬红线被触碰（不允许 baseline，必须修复）：`);
  for (const e of hard) console.error(`  [${e.rule}] ${e.from} -> ${e.to}`);
  if (update) console.error("--update 拒绝写入：硬红线不能进 baseline。");
  process.exit(2);
}

if (update) {
  const baseline = { updatedAt: new Date().toISOString(), head: execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim(),
    edges: Object.fromEntries([...Object.entries(grouped)].map(([rule, map]) => [rule, [...map.keys()].sort()])) };
  writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`baseline 已重生成：${Object.entries(baseline.edges).map(([r, list]) => `${r}=${list.length}`).join(" ") || "空"}`);
  process.exit(0);
}

let baselineEdges = {};
try { baselineEdges = JSON.parse(readFileSync(BASELINE, "utf8")).edges ?? {}; }
catch { console.error(`缺少 ${relative(ROOT, BASELINE)}——先跑 --update 生成（注意 --update 前应先修复硬红线）。`); process.exit(2); }

const known = new Set(Object.values(baselineEdges).flat());
const current = new Set(edges.map(e => `${e.from} -> ${e.to}`));
const stale = [...known].filter(key => !current.has(key));
const fresh = edges.filter(e => !known.has(`${e.from} -> ${e.to}`));

if (jsonOut) {
  console.log(JSON.stringify({ totals: Object.fromEntries([...Object.entries(grouped)].map(([r, m]) => [r, m.size])),
    newViolations: fresh.map(e => `${e.from} -> ${e.to}`), staleBaseline: stale }, null, 2));
} else {
  console.log(`边界扫描完成：${edges.length} 条越界边（${Object.entries(grouped).map(([r, m]) => `${r}:${m.size}`).join(", ") || "无"}），baseline ${known.size} 条。`);
  if (stale.length) console.log(`baseline 中 ${stale.length} 条已消失（解耦生效）——跑 --update 收缩 baseline：\n  ` + stale.join("\n  "));
}

if (fresh.length) {
  console.error(`\n发现 ${fresh.length} 条新增越界 import（不在 baseline 中，解耦期间禁止新增）：`);
  for (const e of fresh) console.error(`  [${e.rule}] ${e.from} -> ${e.to}`);
  process.exit(1);
}
console.log("无新增越界。");
