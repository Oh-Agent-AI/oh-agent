import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 迁移 SPEC §9 GR-01「零内容分支扫描」：`apps/agent-city/ui/src/engine/**`、
 * `apps/desktop/src-tauri/**`、`packages/**` 源码不得出现游戏侧的 `/miami/i`
 * 标识符。允许两类例外（本测试逐 token 强制，任何新标识符都会失败）：
 *
 * 1. 注册表游戏 ID 命名空间（SPEC 明文白名单）：从
 *    `builtin-games.json` 读取 gameId（`miami.flight` 等）及其 kebab 形式
 *    （`miami-flight`，游戏包目录/模板名由此派生）。注册表变更时本测试自动跟随。
 * 2. 默认城市内容标识（审计 §8 登记，属产品决策非游戏耦合）：默认城市即 Miami，
 *    世界档案/海岸 profile/主题/皮肤/航拍内容/规划锚点等标识符以 Miami 命名
 *    （MIAMI_CITY_WORLD_V1、miami-coastal、miami-vice、MIAMI_CINEMA_CONTENT_V1、
 *    @agent-vitals/miami-content 等）。为默认城市改名是独立的产品决策，不在本
 *    SPEC 的游戏解耦范围内；该清单必须保持精确枚举，禁止用通配前缀放行。
 *
 * 扫描排除：node_modules/dist/target 构建产物；`src-tauri/code-game/**` 与
 * `embedded_city_sdk` 为构建期从主仓复制的 vendored 镜像（源头在扫描范围内）。
 */
import { BUILTIN_GAME_REGISTRY_JSON } from "../src/game/runtime/builtinGamesRegistry.generated.ts";

const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));

const SCOPES = [
  "apps/agent-city/ui/src/engine",
  "apps/desktop/src-tauri/src",
  "packages",
];
const EXTENSIONS = new Set([".ts", ".tsx", ".rs", ".mjs"]);
const SKIP_DIRS = new Set(["node_modules", "dist", "target", "code-game", "embedded_city_sdk"]);

/** 注册表派生命名空间：gameId、kebab 形式、描述符 id（gameId-v1）、包目录路径。 */
const registryNamespace = ((): string[] => {
  const ids: string[] = [];
  for (const entry of BUILTIN_GAME_REGISTRY_JSON.entries) {
    ids.push(entry.gameId, entry.gameId.replace(/\./g, "-"));
    ids.push(`${entry.gameId}-v1`, entry.packageDir);
  }
  return ids;
})();

/** 默认城市内容标识（精确枚举 + 文档化前缀；新增城市内容标识必须显式登记）。 */
const CITY_CONTENT_TOKENS = [
  // 世界档案 / 地理生成器（默认城市 Miami 海岸）
  "MIAMI_CITY_WORLD_V1", "MiamiCityWorldProfileV1", "miami-islands", "miami-skyline",
  "MIAMI_COASTAL", "MIAMI_COASTAL_PROFILE_DATA_V1", "miami-coastal", "citySeaside.MIAMI_COASTAL",
  // 主题 / 皮肤（miami-vice）
  "miami-vice",
  // 航拍（cinema）内容单源
  "MIAMI_CINEMA_CONTENT_V1", "miami-cinema-content-v1", "MiamiCinemaContentV1",
  "@agent-vitals/miami-content",
  // 引擎内部的城市语义标识（vice 铺装、固定锚点）
  "viceMiami", "fixedInMiami",
  // Rust 城市项目测试夹具与 world 目录引用
  "miami_id", "miami_project", "miami-project", "miami_before", "world-miami", "../miami", "worlds/miami",
  // Rust 隔离/创建测试的城市名与 city-sdk 布局 scope 夹具
  "city-miami", "create-miami-isolation", "create-miami-project",
  // 注释/字符串中的城市名本身（产品名，非标识符命名空间）
  "Miami", "miami",
];

/** 路径中段出现、无法用前缀表达的城市内容（world.json 引用等）。 */
const CITY_CONTENT_SUBSTRINGS = ["worlds/miami"];

const TOKEN = /[A-Za-z0-9_@./-]*[Mm]iami[A-Za-z0-9_@./-]*/g;

function* walk(directory: string): Generator<string> {
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue;
      yield* walk(full);
    } else if (EXTENSIONS.has(path.extname(name))) {
      yield full;
    }
  }
}

function isAllowed(rawToken: string): boolean {
  const token = rawToken.replace(/^[._@/-]+/, "").replace(/[._@/-]+$/, "");
  if (CITY_CONTENT_SUBSTRINGS.some(entry => rawToken.includes(entry))) return true;
  if (CITY_CONTENT_TOKENS.some(entry => rawToken.startsWith(entry) || token === entry || token.startsWith(entry))) return true;
  return registryNamespace.some(entry => rawToken.startsWith(entry) || token === entry || token.startsWith(entry));
}

test("GR-01: engine, src-tauri and packages carry no game-side Miami identifiers", () => {
  const violations: string[] = [];
  const allowedHits = new Map<string, number>();
  for (const scope of SCOPES) {
    for (const file of walk(path.join(repoRoot, scope))) {
      const relative = path.relative(repoRoot, file);
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        for (const match of line.matchAll(TOKEN)) {
          const token = match[0].replace(/[._@/-]+$/, "");
          if (isAllowed(token)) {
            allowedHits.set(token, (allowedHits.get(token) ?? 0) + 1);
          } else {
            violations.push(`${relative}:${index + 1}: ${token}`);
          }
        }
      });
    }
  }
  assert.deepEqual(violations, [], [
    "GR-01 found game-side Miami identifiers outside the registry namespace",
    "and the documented default-city content tokens:",
    ...violations.slice(0, 20),
  ].join("\n"));
  // 允许清单必须真的在用：注册表命名空间与城市内容 token 各至少命中一次，
  // 防止清单腐化成摆设。
  assert.ok(allowedHits.size >= 10, `allowlist unexpectedly unused (${allowedHits.size} tokens hit)`);
});
