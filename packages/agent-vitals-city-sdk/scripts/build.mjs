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

await build({
  absWorkingDir: packageRoot,
  entryPoints: {
    index: "src/index.ts", runtime: "src/runtime.ts", contracts: "src/contracts.ts",
    authoring: "src/authoring.ts", validate: "src/validateEntry.ts", testing: "src/testing.ts",
    gate: "src/gate.ts", embeddedGate: "src/embeddedGate.ts", sceneRuntime: "src/sceneRuntime.ts",
    layoutAdapter: "src/layoutAdapter.ts", scale: "src/scale.ts", generatorVersion: "src/generatorVersion.ts",
    detMath: "src/detMath.ts",
    planPatch: "src/planPatch.ts", viewportEngine: "src/viewportEngine.ts",
    committedScene: "src/committedScene.ts",
    assetRecipe: "src/assetRecipe.ts",
  },
  outdir: "dist",
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: ["es2022"],
  sourcemap: false,
  packages: "bundle",
  logLevel: "info",
});
