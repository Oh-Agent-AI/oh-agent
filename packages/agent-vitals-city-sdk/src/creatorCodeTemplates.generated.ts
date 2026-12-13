// 由 scripts/generate-creator-capabilities.mjs 生成（PR12 统一创作模板目录）。
// 数据源：games/<id>/template.json（人工维护碎片）+ game.manifest.json 的 world
// 兼容性。不要手改本文件——改碎片后重新生成；Rust 消费同一份数据
// （assets/creator/code-templates-index.json，include_str!）。
export type CreatorCodeTemplateV1 = Readonly<{
  templateId: string;
  version: string;
  name: string;
  description: string;
  runtime: "code";
  genre: string;
  tags: readonly string[];
  source: Readonly<{ digest: string; entry: string }>;
  compatibility: Readonly<{ requiredCapabilities: readonly string[] }>;
  license: string;
  tests: readonly string[];
}>;

export const CREATOR_CODE_TEMPLATES_V1: readonly CreatorCodeTemplateV1[] = [
  {
    "templateId": "hello-city",
    "version": "0.1.0",
    "name": "Hello City",
    "description": "起步样例：一个自属实体沿 City 可信路线行进，并经 HUD 报告进度。",
    "runtime": "code",
    "genre": "starter",
    "tags": [
      "route",
      "hud"
    ],
    "source": {
      "digest": "sha256:5b651644e2190589c3dd6882327814e7fb52c2463a517097bd60dd835a7e275e",
      "entry": "games/hello-city"
    },
    "compatibility": {
      "requiredCapabilities": [
        "world.read",
        "roads.read"
      ]
    },
    "license": "MIT",
    "tests": [
      "games/hello-city/tests/hello-city.test.ts"
    ]
  },
  {
    "templateId": "miami-cinema",
    "version": "0.1.0",
    "name": "Miami Cinema",
    "description": "航拍玩法内容包：切镜节奏、昼夜区间与字卡文案（HUD 通道第一刀）。",
    "runtime": "code",
    "genre": "cinema",
    "tags": [
      "cinema",
      "hud"
    ],
    "source": {
      "digest": "sha256:1e9d7f73e4b2f139692d1683aa0cfcd8a83ea4f4eb763c302585cec788b10769",
      "entry": "games/miami-cinema"
    },
    "compatibility": {
      "requiredCapabilities": [
        "world.snapshot"
      ]
    },
    "license": "MIT",
    "tests": [
      "games/miami-cinema/tests/miami-cinema.test.ts"
    ]
  },
  {
    "templateId": "miami-driving",
    "version": "0.1.0",
    "name": "Miami Driving",
    "description": "驾车玩法内容包：确定性固定步街机物理内核、连续扫掠碰撞环境、VTOL 物理、追逐相机安全核心与 surface/固体 port 契约（SPEC PR-07）。",
    "runtime": "code",
    "genre": "driving",
    "tags": [
      "driving",
      "physics"
    ],
    "source": {
      "digest": "sha256:1e4cbf7628e82649a2c016ef9fcb69095e8251a829300fd2df18d0d236617723",
      "entry": "games/miami-driving"
    },
    "compatibility": {
      "requiredCapabilities": [
        "world.snapshot",
        "roads.graph",
        "navigation.surface"
      ]
    },
    "license": "MIT",
    "tests": [
      "games/miami-driving/tests/formal-run-entry.test.ts",
      "games/miami-driving/tests/gr04-equivalence.test.ts",
      "games/miami-driving/tests/miami-driving-manifest.test.ts",
      "games/miami-driving/tests/miami-driving-ports.test.ts",
      "games/miami-driving/tests/preview-shell-host.test.ts",
      "games/miami-driving/tests/streetlights.test.ts"
    ]
  },
  {
    "templateId": "miami-flight",
    "version": "0.1.0",
    "name": "Miami Flight",
    "description": "飞行玩法内容包：确定性固定步物理内核、穿环赛道生成与档案端口（SPEC PR-06）。",
    "runtime": "code",
    "genre": "flight",
    "tags": [
      "flight",
      "physics"
    ],
    "source": {
      "digest": "sha256:81b208b8b8294aeb5b25a0912c1adb3c5e50d2fc4e01a47a3f4f471cb8d2e9ca",
      "entry": "games/miami-flight"
    },
    "compatibility": {
      "requiredCapabilities": [
        "world.snapshot"
      ]
    },
    "license": "MIT",
    "tests": [
      "games/miami-flight/tests/course-safety.test.ts",
      "games/miami-flight/tests/flight-run-real-world.test.ts",
      "games/miami-flight/tests/flight-run.test.ts",
      "games/miami-flight/tests/flight-sealed.test.ts",
      "games/miami-flight/tests/gr04-equivalence.test.ts",
      "games/miami-flight/tests/miami-flight-manifest.test.ts",
      "games/miami-flight/tests/preview-shell-host.test.ts"
    ]
  },
  {
    "templateId": "miami-mecha",
    "version": "0.1.0",
    "name": "Miami Mecha",
    "description": "回合战棋规则包：棋盘/战斗结算/v1.5 命令流回合状态机与计划评分（可确定性重放的规则内核）。",
    "runtime": "code",
    "genre": "tactics",
    "tags": [
      "mecha",
      "tactics",
      "turn-based"
    ],
    "source": {
      "digest": "sha256:de336f5703344a940b3656943081e0fba08c270035f27b1461dad4ea247ba710",
      "entry": "games/miami-mecha"
    },
    "compatibility": {
      "requiredCapabilities": [
        "world.snapshot"
      ]
    },
    "license": "MIT",
    "tests": [
      "games/miami-mecha/tests/gr04-equivalence.test.ts",
      "games/miami-mecha/tests/mecha-sealed.test.ts",
      "games/miami-mecha/tests/miami-mecha-assets.test.ts",
      "games/miami-mecha/tests/miami-mecha-manifest.test.ts",
      "games/miami-mecha/tests/miami-mecha-storage-port.test.ts",
      "games/miami-mecha/tests/preview-shell-host.test.ts",
      "games/miami-mecha/tests/run-entry-host.test.ts",
      "games/miami-mecha/tests/run-entry.test.ts",
      "games/miami-mecha/tests/run-interactive.test.ts"
    ]
  },
  {
    "templateId": "tower-defense",
    "version": "0.1.0",
    "name": "City Tower Defense",
    "description": "塔防样例：敌人沿可信路线行进，两座塔按弧长布防，三波清空即成功、基地被毁即失败。",
    "runtime": "code",
    "genre": "strategy",
    "tags": [
      "waves",
      "towers",
      "hud"
    ],
    "source": {
      "digest": "sha256:2896302b8ae00e798bab0bebcf6197217c35a864aa7477325ad90e0e9ff30ef2",
      "entry": "games/tower-defense"
    },
    "compatibility": {
      "requiredCapabilities": [
        "world.read",
        "roads.read"
      ]
    },
    "license": "MIT",
    "tests": [
      "games/tower-defense/tests/tower-defense.test.ts"
    ]
  }
];
