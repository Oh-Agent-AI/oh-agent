import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const tsc = path.join(packageRoot, "node_modules", "typescript", "bin", "tsc");
const declarations = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
  cwd: packageRoot,
  stdio: "inherit",
});
if (declarations.status !== 0) process.exit(declarations.status ?? 1);

// three 与 @oh-agent/city-sdk 必须保持 external：three 在每个宿主应用里是单例
// （多副本 = instanceof 失败），city-sdk 由宿主与其它包共享同一份。这与
// city-sdk 构建脚本唯一的差别就在 packages 一项——city-sdk 无依赖所以可以 bundle。
await build({
  absWorkingDir: packageRoot,
  entryPoints: { index: "src/index.ts" },
  outdir: "dist",
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: ["es2022"],
  sourcemap: false,
  packages: "external",
  logLevel: "info",
});
