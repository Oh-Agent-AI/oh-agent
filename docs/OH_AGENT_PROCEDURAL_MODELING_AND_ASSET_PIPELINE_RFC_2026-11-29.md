# Oh Agent 函数建模与程序化资产架构 RFC

> 版本：v1.0 / Proposed / Implementation Guide  
> 日期：2026-11-29  
> 范围：Procedural Modeling、Asset SDK / Registry、Asset Stage、Creator MCP、Living World Engine W05/W08、City / Game / Story 资产引用  
> 读者：Oh Agent 产品、SDK、Engine、Studio、Desktop Host、Agent 与测试开发人员  
> 文档性质：架构建议，不是已合并 API 说明。本轮依据已有 Living World Engine v1.1、Asset Stage 和 Studio Agent MCP RFC 的源码审查记录及仓库文档；**未实现本 RFC、未在本轮运行新代码测试或 GPU 真机测试**。

## 0. 决策摘要

**将函数建模（Procedural / Parametric Modeling）确立为 Oh Agent 的第一等资产来源，而不是 Three.js 的零散几何辅助函数。**

用户面对的是自然语言：“创建一艘豪华邮轮”、“把甲板改成八层”、“生成一只 10 KB 代码描述的抽象几何生命体”。Agent 决定是否复用模板、修改参数、修改生成函数、调用第三方 3D 生成服务或导入 Blender 资产。所有路径最终产出同一套**可验证、可版本化、可引用、可复用**的模型资产，用户无需理解建模方法。

建议的原则：

1. **模型 = 源配方（Source / Recipe） + 确定性构建结果（Build）**。保留参数、函数源码、种子、部件身份以及构建产物；GLB 不应成为所有资产唯一的“源文件”。
2. **先参数后代码**。能通过官方 Factory 参数修改的，不触发任意函数编译；没有能力时，Agent 才在受限工作区创建/迭代生成器。
3. **建模与运行解耦**。函数建模在隔离构建层生成网格；City/Game 正式运行时只加载验证产物与已授权的行为，绝不把未受信的 Agent 脚本丢进渲染主线程每帧执行。
4. **保留语义部件**。邮轮的 `hull`、`deck-01`、`windows-port`、`helipad` 有稳定部件键，支持 Agent 的局部修改、差异检视、材质替换和增量构建。
5. **复用现有主干**。继续使用 City SDK / Host Candidate / Asset Stage / WorldSceneReconciler；不新建第二套世界数据库、第二个 3D 引擎或与 Creator MCP 平行的新协议。
6. **W08 是新增模型生产链，W05 是模型被引用后的运行时更新链**。二者要集成，但不能互相代替。

### 0.1 为什么是产品差异化

Oh Agent 不应竞争“单张图片生成一个静态网格”的单点模型能力。更有价值的是：**用户可以持续对同一个 3D 对象提要求，而 Agent 能根据结构化模型语义实施局部、可解释、可撤销的修改。**

产品体验：

- “创建邮轮” → Agent 组合船体函数、甲板生成器、舷窗阵列及已有装饰资产。
- “把船头变尖” → 更改 `bowSharpness`，重建船体相关几何，不移动整个城市。
- “把救生艇变成橘色” → Appearance 更新，无需重建船体网格。
- “让邮轮在河道中行驶” → **另行**绑定 Motion/Behavior，函数资产不自行获得世界写入权限。
- “再创建 20 艘长度不同的邮轮” → 复用版本固定的生成器和参数，实例共享可共享的结果。

## 1. 已有能力、缺口与不变项

| 模块 | 已有基础（以关联文档审查为准） | 本 RFC 的增量 |
| --- | --- | --- |
| Three.js Engine | 现有 Mesh、Factory、资产实例与资源释放能力；W05 Scene Diff / lease / frame-boundary swap 内核 | 几何生成器编译结果接入资产租约，部件级 identity 与按依赖重建 |
| Official Factory | 飞机、车辆、Mecha 等程序化造型存在于具体游戏或内部工厂 | 注册成资产生成器目录，声明参数 schema、输出部件及依赖 |
| Asset Stage（W02-B） | `/asset-stage.html`，`list / inspect / preview / validate / screenshot / unload`；受信 Factory 或授权 GLB；可检查尺寸、三角面、资源指标 | 新增受限生成器 Candidate、预览对比、构建诊断、多视角几何审查 |
| Creator Host / MCP | 有 Task、Candidate、预览审查和版本控制基础；Studio ACP 当前仍有 Proposal-only 限制 | Agent 可工具驱动创建模型、反复构建、观察并提出审核候选 |
| W03 Scene V2 | City Scene 候选/资产引用/Host CAS 与 Renderer Receipt 合同逐步集成 | 允许新模型**经资产注册及 grant**成为 Scene V2 的精确引用 |
| W05 Reconciler | Entity ID、Scene Diff、GLB 共享池、Material COW、Swap/Receipt 内核；生产接线仍需门禁 | 以已构建资产为输入做 geometry/appearance/transform 精细更新 |
| Game / Story | 可从运行环境引用模型资产与世界实体 | 与 City 共享资产身份；Game 负责临时实例，Story 负责叙事引用 |

**现状边界**：现有 Asset Stage 可检视授权 Factory/GLB，并不等同于已经能接收 Agent 任意建模代码；现有 W05 Diff 也不等同于已经具备函数依赖级重编译。W03 的项目新资产授权与 City 持久化应以实际集成分支合同复核后再接线。

不变项：Three.js 继续承担 3D 实时渲染；Host 继续掌握作用域、权限、候选版本和正式保存；用户继续使用 Sessions / Chat / Live Preview 的 Studio 主布局。

## 2. 建模范式与路由策略

### 2.1 五类生成策略

| 策略 | 样例 | 修改方式 | 推荐场景 |
| --- | --- | --- | --- |
| 直接实例化 | 已有飞机、船、树的版本化 AssetRef | Transform / Appearance / Motion | 最快交付、正式游戏场景 |
| 参数化工厂 | `createShip({ length, decks })` | 修改验证过的参数 | 建筑、船舶、载具、道路、重复构件 |
| 程序化代码 | TS/JS 函数生成顶点、曲线、扫掠体、CSG | 改生成器源码、参数、节点依赖 | 新造型、变种家族、复杂机械、数学生命体 |
| 外部网格资产 | GLB / 经 Blender 导出的模型 | 组件替换、贴图 / 材质调整；精修回 DCC | 角色、美术雕刻、精细硬表面 |
| AI 3D 模型 | 文本/图像 → 网格、纹理或场景 | 再加工、拆分、重拓扑，或作为冻结模型 | 有机造型、纹理丰富且公式难表达的模型 |

这五种是**内部资产生成策略**，不是 Studio 必须暴露的五个创建类别。用户只看到“创建 / 修改 / 查看 / 使用模型”。

### 2.2 函数建模内核的几何能力

建议按价值顺序建设：

1. **Primitives & Transform**：盒、球、圆柱、锥、圆环、平面及矩阵变换；提供语义材质槽。
2. **Arrays / Instancing / Symmetry**：沿线重复、极坐标阵列、镜像、随机散布；用于窗户、护栏、城市设施、机甲装甲片。
3. **Sweep / Lathe / Loft / Extrusion**：曲线扫掠、旋转体、分段截面放样、路径挤出；用于船体、道路、管线和流线外壳。
4. **Parametric Surfaces**：`P(u,v)`、超二次曲面、波纹和扭曲；可配置网格采样精度。
5. **CSG / Solid Operations**：并、交、差；必须有可处理拓扑失败的可靠实现，不假定任意三角网格都能稳健布尔运算。
6. **SDF / Implicit Surfaces**：有符号距离场、soft union、metaball、Marching Cubes / Dual Contouring 等网格化策略；适合抽象有机几何。
7. **Fractals / L-systems / Rule Grammar**：IFS、Julia/Mandelbulb 类分形和语法生长；必须绑定 LOD、迭代次数及最终面数上限。

不需要第一版自己写完一套 CAD 引擎。优先复用 Three.js 内置几何与经审查的几何库；例如 [Manifold](https://github.com/elalish/manifold) 可以作为 CSG 内核评估候选。不要把“能绘制表面”误认为“得到封闭、可碰撞、可导出、拓扑正确的实体”。

### 2.3 函数建模不是每帧执行函数

明确区分三个周期：

- **Build time**：运行生成函数，计算顶点、法线、UV、索引、碰撞代理和部件边界；适合较贵计算。
- **Scene edit time**：参数改变时，根据依赖图重建受影响部件并预览，然后进行 Engine Swap。
- **Frame time**：只做成熟的动画/材质变形/运动采样；不默认在每帧重新网格化整艘船。

动态生命体可以另外声明**受限变形参数**（如脉冲强度、触手摆幅）并交给可信的 Animation/Material/Behavior Runtime。不能让任意资产源码取得 Host、文件系统或 City 世界写权限。

## 3. 数据模型：Asset Recipe + Immutable Build

建议以现有 AssetRef 和世界包约束为基础扩展，不改变既有 Scene V2 形状及授权语义。以下均是**建议数据形状，不是当前正式 SDK 声明**。

```ts
type ProceduralAssetRecipeV1 = {
  schemaVersion: 1;
  assetId: string;                  // 资产身份，独立于实例 entityId
  generator: {
    id: string;                     // 例如 official.ship.cruise
    version: string;                // immutable / content-addressable
    sourceDigest: string;           // 源代码或受信内核版本摘要
    apiVersion: string;
  };
  parameters: Record<string, unknown>; // 经过独立 schema 校验及规范化
  seed: number;                     // 禁止无种子的环境随机数
  units: "meters";
  coordinateSystem: "y-up";
  dependencies: string[];          // 精确引用版本/摘要，不允许漂移到 latest
};

type BuiltAssetManifestV1 = {
  recipeDigest: string;
  builderVersion: string;
  artifactDigest: string;           // 对规范化输出字节求摘要
  modelFormat: "glb" | "internal-mesh-package";
  sourcePreserved: boolean;
  parts: Array<{
    partKey: string;                // 稳定的语义部件键
    geometryDigest: string;
    materialSlot: string;
    bounds: [number, number, number, number, number, number];
    dependencyKeys: string[];
  }>;
  triangles: number;
  drawCallsEstimated: number;
  validationReportDigest: string;
};
```

### 3.1 必须区分的四种身份

| 身份 | 示例 | 生命周期 |
| --- | --- | --- |
| Generator | `official.ship.cruise@2.1.0` | 可复用建模算法的版本 |
| Recipe / Asset | `my-cruise-ship@sha256:...` | 某个参数集和完整依赖下的可复建资产 |
| Build | `sha256:mesh-output...` | 不可变的网格/GLB 产物，可去重与缓存 |
| Scene Entity | `city-01/entity-cruise-3` | 资产在 City/Game 中的实例；携带位置、材质覆写与行为绑定 |

**不得把 generator ID、asset ID、build digest 和 entity ID 合成一个字符串使用。** 一份几何 Build 可被多实体复用；对某一实例换颜色不应污染共享材质；替换 Build 不应自动重置 Entity 的运动相位。

### 3.2 规范化、缓存与确定性

- Recipe 先做 schema 校验、参数默认值填充、键排序与数值范围检查，再生成 `recipeDigest`。
- Cache key 包含 generator source digest、参数摘要、种子、builderVersion、依赖及目标构建 profile；禁止仅用外观名称。
- 随机数使用注入的 seeded PRNG；禁止依赖系统时间、网络请求、浏览器设备状态。
- 构建器采用固定精度与网格编码规范，对输出字节求 digest。不同 JS 引擎/平台的浮点运算可能有细小差异，**跨平台可复建需专门 golden 测试，不能只凭相同 seed 保证 byte-identical**。
- 生成器逻辑的语义版本与不可变源码 digest 同时保存；发布后的源不可被就地覆盖。
- 支持保留 `source + recipe + build`。如果只导出 GLB，用户仍能查看，但不应谎称可做完全参数化逆向修改。

### 3.3 参数与语义约束

参数 schema 不仅要定义类型、默认值和范围，还应定义哪些部件依赖该参数：

```json
{
  "length": { "type": "number", "unit": "m", "min": 20, "max": 400, "affects": ["hull", "decks", "windows"] },
  "decks": { "type": "integer", "min": 1, "max": 12, "affects": ["decks", "windows", "railings"] },
  "hullColor": { "type": "color", "affects": ["appearance:hull"] }
}
```

`affects` 是生成器声明的优化线索，不能被不受信代码用来跳过正确性验证；构建管线仍需从真实输入/输出计算部件签名。

## 4. 开发者 API：参数化优先，代码可扩展

以下为**提案级伪代码**，请不要直接按已导出函数引入。

```ts
export default defineProceduralAsset({
  id: "user.cruise-ship",
  apiVersion: "1",
  parameters: {
    length: numberParam({ min: 20, max: 400, default: 180 }),
    decks: integerParam({ min: 1, max: 12, default: 6 }),
    bowSharpness: numberParam({ min: 0, max: 1, default: 0.6 }),
    helipad: booleanParam({ default: false }),
  },
  build(ctx, p) {
    const hull = ctx.geometry.loft(hullProfiles(p.length, p.bowSharpness));
    const decks = ctx.repeat(p.decks, (i) =>
      ctx.geometry.box(deckDimensions(p, i)));
    return ctx.assembly([
      ctx.part("hull", hull, { materialSlot: "hullPaint" }),
      ctx.part("decks", decks, { materialSlot: "deckWhite" }),
      ...(p.helipad ? [ctx.part("helipad", makeHelipad(p),
        { materialSlot: "helipadPaint" })] : []),
    ]);
  },
});
```

API 设计约束：

1. `ctx` 只暴露纯几何和有限资源 API，不暴露原生 Three.js Renderer、`window`、文件系统、Shell、进程、网络或 Host。公开 TypeScript 只是作者体验，可信执行靠实际隔离环境。
2. `ctx.part(key, ...)` 支持稳定部件命名、层级变换及包围盒检查；不能由数组位置充当身份。
3. 允许构建时生成 geometry/material/metadata，但不允许执行持久世界 mutation；City 实体创建另用 Scene V2 Host API。
4. 官方 Factory 走同一输出规范，供社区生成器、预览与游戏复用。
5. 程序化模型可包含引用已授权 GLB 的子部件；依赖必须 pin 精确版本和 digest。

### 4.1 标准几何构件接口

第一期建议暴露极小集合：`box/sphere/cylinder/plane/lathe/extrude/sweep/merge/transform/instance/computeNormals`，以及安全的随机和曲线采样。第二期再开放 `loft/CSG/SDF`。对高难公式，可先用预定义函数或离线 worker 原型验证，再纳入稳定 SDK。

### 4.2 Model SDK 与 City/Game SDK 的边界

- `Model / Asset SDK`：生成与校验独立模型工件，不依赖 City 或 Game。
- `City SDK`：引用模型版本、定义实体/碰撞/放置和持久世界差异，不直接执行生成器。
- `Game SDK`：创建有游戏 Run 所有权的实例并驱动玩法；可引用相同 AssetRef。
- `Story`：在剧情、角色道具或场景中引用模型，不拥有第二份网格格式。

最终可考虑将纯合同/生成接口形成独立包，但初期应基于实际模块依赖决定目录；**不为了架构图先建空包**。

## 5. Agent / MCP：将建模变成真实工具操作

创作任务不应以 Agent 返回一串 JSON 文本为完成标准。结合《Studio ACP / MCP Agent 创作执行 RFC》，建议新增以下**逻辑能力**（名称尚未冻结）：

| 工具或操作 | 输入 | Host 可验证输出 |
| --- | --- | --- |
| `creator_asset_catalog_search` | 类型、关键词、标签、范围 | 已授权 Generator / AssetRef 与参数 schema |
| `creator_asset_candidate_create` | project scope、base revision、来源资产 | candidateId、candidateRevision、workspace grant |
| `creator_asset_recipe_patch` | candidateId、参数补丁、base digest、operationId | 新 recipeDigest / revision、受影响部件摘要 |
| `creator_asset_source_write` | 受限源码文件、exact revision、operationId | 候选源码 digest；仅写隔离 Candidate |
| `creator_asset_build` | candidateId、profile、budget | buildId、immutable artifact digest、diagnostics |
| `creator_asset_stage_preview` | buildId、固定视角、渲染参数 | stage previewId、viewport/capture refs、检查指标 |
| `creator_asset_validate` | buildId、验证 profile | bounds、triangle/draw call、拓扑/资源/授权报告 |
| `creator_asset_candidate_commit` | 候选身份、构建摘要、可信 review intent | 新版本化 assetRef、Host commit receipt |

**安全决策**：建模中的 `write` 权限只允许改 Candidate，**不能**写正式世界。Agent 不能凭自己传入 `confirmed:true` 或在聊天中说“用户确认了”来提交。Host 应验证与 Studio 人工交互绑定的 review token/intent、scope、base revision、candidate digest，完成 CAS 后产生正式 AssetRef。

### 5.1 完整闭环（邮轮示例）

```mermaid
flowchart TD
  U["用户：创建邮轮"] --> A["Agent 查找模板/生成器"]
  A --> B["Candidate：参数或源码修改"]
  B --> C["隔离构建与验证"]
  C --> D["Asset Stage 多视角预览"]
  D --> E{"效果符合目标？"}
  E -- "否：可复用反馈" --> B
  E -- "是" --> F["用户审核 + Host CAS 注册"]
  F --> G["City / Game 引用已授权资产"]
```

Agent 可以读取 `build diagnostics`、检查选中部件、请求固定镜头截图、查看模型统计、按目标修复有限轮次。Agent 的文本消息只是解释过程；完成与否以 Host build / validation / review / registration 事实为准。

### 5.2 `viewport_pick` 对应的 Oh Agent 设计

借鉴 Blender MCP 的“观察与定位”理念，但不直接给予 `bpy` / 全权限 Python 执行：

- `stage.capture` 返回带 captureId、assetDigest、camera、frameId 的图像证据。
- `stage.pick({ captureId, x, y })` 返回 `partKey`、命中世界坐标、法线和可用语义属性；坐标必须绑定原 capture，避免 A/B/C 候选串帧。
- Agent 可据此理解“把这里的甲板延长”，转成参数或源码局部修改。
- 实测拾取结果须由 Stage/Engine 生成，不能让 Agent 凭图像编造对象 ID。

## 6. Asset Stage：对话式建模工作台

不再要求用户进入一个完整 Blender 类界面。继续使用 Studio 的 Sessions / Chat / Preview 三栏；右侧 Preview 的上下文允许切换“世界 / 剧情 / 游戏 / 模型”。

模型预览视图的默认 UI 最少包含：

1. 主 3D Stage（旋转、缩放、平移、选中部件）。
2. 顶栏：版本 / 候选状态、`查看修改前`、`验证`、`确认使用`。
3. 按需展开：模型参数、部件树、性能与构建诊断；默认隐藏完整代码编辑器。
4. Agent 对话里展示清晰进度：“生成船体 → 构建 → 检查 → 修改船首 → 待确认”，而不是原始 JSON。

可在高级模式打开源码、参数 schema、构建日志和多视角对比。即使是复杂邮轮，也保留“用户提要求、看模型、批准”这一主交互。

### 6.1 必须具备的 Stage 证据

- 固定相机多视角（前、后、左、右、俯视，必要时加透视）。
- 检查模型尺寸、轴向、比例、部件数量、三角面、材质槽、法线与透明度。
- 针对实体模型检查封闭性/非流形；**开放表面装饰可以被允许，但须区分于实体碰撞要求**。
- 预估 draw calls、GPU/CPU 内存与构建时长；正式阈值依平台 profile 设置。
- `validate` 的可信结构化报告与 `capture` 的图像证据分离：漂亮截图不能证明可碰撞、可存储或可发布。
- 模型版本与截图强绑定，异步旧构建不得覆盖新候选。

## 7. W05 几何热更新：分四个变化等级

| 更新类型 | 例子 | 执行策略 | W05 关系 |
| --- | --- | --- | --- |
| Transform only | 邮轮移动 5 米 | Object3D 原位更新 | 复用现有 transform Diff |
| Appearance only | 船壳由白色改蓝色 | Material COW / 色值更新 | 复用现有 appearance、材质隔离 |
| Geometry / Parameter | 船头变尖、甲板增层 | 生成器重建受影响部件，建立新 mesh lease | **新增 build 依赖 Diff + 交给 W05 Swap** |
| Topology / Composition | 增加停机坪、删除烟囱 | 更新部件装配与依赖，校验碰撞/锚点后更新 | 新增部件 identity / revalidation，复用 Scene Entity 身份 |

重要不变量：

- `Entity ID` 保持不变，`Asset Build` 可更换；不因 Mesh 重建而自动重置 Motion phase 或 Game 运行状态。
- 未改变的部件共享 geometry build；修改一艘船的颜色不能通过共享材质影响其他船。
- 同一场景中 Candidate/Base 实例隔离；失败构建不能影响已展示的正式资产。
- 候选 A/B/C 逆序完成时，只让当前 generation 生效；帧观察 receipt 必须对应精确 candidate / build digest。
- 几何被替换后，支持面/碰撞/锚点依赖需要重新验证；“几何看起来正常”不等于“载具仍可驾驶”。
- 资源租约不再被引用后及时释放，100 次更新不得产生持续单调增长的 GPU 资源泄漏。

建议新增 `GeometryBuildCoordinator`（逻辑角色，不必独立模块）：接受 canonical recipe 与 changed parameters，计算依赖部件的构建计划，将新几何 Build 提交现有 `WorldSceneReconciler` 的 Stage/Swap，不绕过现有帧边界和 receipt。

**性能原则**：复杂 SDF/CSG 网格化在 worker / 隔离进程完成；运行帧循环不执行昂贵建模计算。对于连续形变，优先选择预编译 shader deform、骨架或参数驱动动画，而非每帧 CPU 重建。

## 8. 极小代码体积数学生命体：一等场景

来自 Oh Agent 既有创作方向：用 10 KB 以内的公式/代码表达抽象机甲生命体，低等生命接近四肢实体，高等生命更抽象，中心包含发光球、能量脉冲、分形和场函数。

建议定义特定的 `procedural-organism` 模板族：

```json
{
  "generator": "official.procedural-organism",
  "parameters": {
    "evolutionLevel": 0.85,
    "symmetry": 5,
    "bodyModel": "sdf-soft-union",
    "surfaceNoise": 0.22,
    "coreGlow": 1.5,
    "appendageCount": 0,
    "seed": 314159
  }
}
```

设计重点：

- **源代码大小和运行资产大小是两回事。** “10 KB”建议定义为生成器源码 + 参数配方（是否压缩要另行标注），不包含 Three.js、Geometry Kernel、贴图/Shader 库及运行时缓存；GPU 上网格可能远大于 10 KB。
- 高等生命体使用 SDF、超二次、分形或隐式曲面形成非机械对称结构，低等生命体可通过骨架与模块化实体生成。
- 中央光球、Bloom、脉冲是 Material/Animation 配置；需要分别评估高低端显卡性能，Bloom 是后处理开销，不应无条件开启。
- 允许用户从 `seed` 生成变体，Agent 能持续修改“触手数”“抽象程度”“发光频率”，同时保留可追踪的部件身份。
- 为视觉效果定义多档质量 profile，控制曲面采样/迭代/LOD；不要让分形递归无限增长。

### 8.1 推荐 MVP 示例集

1. `cruise-ship`：证明参数化硬表面、多部件身份、数组、可复用资产与 City 引用。
2. `living-organism`：证明 SDF/超二次/Seed、10 KB 配方和材质动态。
3. `city-bridge`：证明 Loft/Sweep、Scene support 依赖、桥面贴地与碰撞重新验证。
4. `mecha-unit`：证明对称部件、战棋模型换装、Game 多实例共享及材质 COW。

**优先把邮轮做成端到端产品验收，再同时维护 1 个极小数学生命体作为几何能力回归样本。** 其他案例随后纳入回归，不把 MVP 扩成四个独立游戏。

## 9. 构建隔离与资产安全

**不接受**：在 City WebView 主线程 `eval` Agent 源码、对用户项目目录任意 `node`/Python 执行、允许生成器 `fetch` 网络数据、允许任意 DCC 脚本直接写正式世界、将 JS 静态 AST 检查视为完整沙箱。

推荐隔离策略：

1. Host 创建有作用域的 Candidate Workspace；源文件写入有路径与大小限制，依赖只允许受控白名单及精确摘要。
2. 在独立受限执行进程 / OS 级沙箱运行生成器，禁用网络与普通文件访问；配置 CPU、内存、墙钟、构建次数和输出字节预算。
3. 公开的几何操作采用能力受限的 API；即使源码经过静态检查，仍执行超时/内存/产物验证。
4. 出口序列化为规范化 Mesh/GLB Build；Host 再独立验证顶点、索引范围、NaN/Infinity、UV/法线、资源大小、恶意 URI、外部资源、可接受扩展及权限。
5. 若使用 Blender Headless 或第三方 AI 3D 服务，也只能作为**离线受限适配器**。其输出仍走统一 Build 验证和 Asset Stage，不能绕过 Host。
6. 构建与渲染服务可以分别可信隔离；渲染 receipt 不能证明构建代码本身无害，代码运行安全由 sandbox 策略保证。

### 9.1 初始预算建议（需实测校准）

| Profile | 目标 | 建议起始软预算 | 说明 |
| --- | --- | --- | --- |
| `fast-preview` | 快速对话修改 | ≤ 50k triangles、≤ 100 parts、≤ 5 s 构建 | 硬限制另设 CPU/内存/文件大小；先对中等机器量测 |
| `standard` | 一般 City/Game 资产 | ≤ 150k triangles、≤ 250 parts、≤ 15 s 构建 | 不是所有设备默认可用；需 LOD |
| `high-quality` | 离线高精度 | 按任务明确申请更高预算 | 不得直接作为低端设备实时显示默认值 |
| `tiny-code` | 数学生命体 | recipe/source ≤ 10 KiB **目标** | 不代表生成网格或 GPU 内存小于 10 KiB |

这些数值仅是**产品实验起点，不是现有系统事实或正式 SLO**。提交前按 Mac Intel/Apple Silicon、Windows、软件渲染和典型移动 GPU 跑基准，最终由平台配置确定硬预算与默认 LOD。

## 10. Template / Remix 与版权、来源和资产目录

建议重用已确定的 Template / Remix 模型：

- **Template**：发行官方版本化 Generator + Recipe + 预览构建。
- **Remix（参数）**：新 Recipe 继承来源，仅改参数；保持原 Generator 版本引用。
- **Remix（代码）**：创建新 Generator 派生版本与源码摘要，记录上游 parent、变更许可及构建依赖。
- **Import**：导入 GLB/Blender/AI 3D 产物；若没有生成源码，仅开放网格层面的编辑能力。
- **Publish**：经性能、安全、授权和用户确认后产生不可变社区 AssetRef；City/Game 安装时 pin 精确版本，不依赖服务器 `latest`。

每个资产至少保留 `creator/owner`、`license`、`sourceType`、`parentAssetRef`、`generatorDigest`、`buildDigest`、`dependencies`、`createdAt`（元数据中的时间不参加确定性几何哈希）和 `capabilities`。社区模型应明确“可参数编辑 / 可代码 Remix / 仅可实例化”的区别。

## 11. 开发分期与 PR 拆分

与前述 [Studio Agent MCP 执行 RFC](https://chatgpt.com/library?file_id=libfile_3d8642990a5c81919eb4864de1c4bb50&account_id=personal) 的 `COMM-06` 和 Living World RFC 的 `W08` 对齐；并行开发可以先做纯合同与 Stage 集成，但生产 City 绑定依赖 W00/W03/W05 的门禁。

| 阶段 / 建议 PR | 主要工作 | 完成标准 | 依赖 |
| --- | --- | --- | --- |
| **PROC-01 合同与目录** | Recipe/Build/Part schema、参数校验、Generator Registry、AssetRef 兼容适配 | 官方最小 Factory 可注册、参数无效时受控拒绝、digest 稳定 | 可先独立实现 |
| **PROC-02 内核 MVP** | Primitives、Transform、Array、Sweep/Loft（可先受限）与确定性 Build | 邮轮船壳/甲板/窗户有稳定 partKey；golden 与几何合法性通过 | PROC-01 |
| **PROC-03 Sandbox / Build** | 隔离代码候选、构建预算、缓存、diagnostics、不可变输出与验证 | 无限循环/越界/恶意依赖/巨大网格被拒绝；旧资源释放 | PROC-01/02，Host 安全审查 |
| **PROC-04 Asset Stage** | 新建候选预览、参数编辑、部件 pick、截图多视角、比较、验证反馈 | 可在单舞台连续改邮轮并得到绑定 buildId 的截图 | PROC-02/03、现有 W02-B |
| **PROC-05 Agent MCP Loop** | catalog/create/patch/source-write/build/observe/validate/commit；Task 事件 | ACP Agent 真调用工具，非仅输出 JSON；多轮修复、可取消/恢复 | PROC-03/04、Studio Tool-driven Executor |
| **PROC-06 W05 集成** | geometry build → stable asset lease、局部 swap、generation 和 receipt；City grant | City 更新参数后不全量重建，运行 pose 保留；失败回滚 | PROC-05、W03/W05.4 实际合并与 W00 |
| **PROC-07 社区 Remix / 输出** | 资产源谱系、版本发布、Game/Story 使用、GLB export | 发布、安装、离线重开、二次 Remix 成功；授权完整 | PROC-06 |
| **PROC-08 高级建模** | SDF/CSG、材质动画、LOD、多平台性能 | 10 KB 数学生命体与复杂有机造型进入回归集 | PROC-02/03 后可试验，不阻塞首个闭环 |

**切分约束**：先做一个“用户创建邮轮 → Agent 参数/源码编辑 → Asset Stage 观察 → Host 注册 → 城市实例化 → 再修改 → 重载”纵向切片；不要先建设大型节点编辑器、通用 CAD 全能力或独立第二版 Studio。

### 11.1 代码责任边界（建议落点，待目标分支核实）

| 责任 | 候选落点 | 约束 |
| --- | --- | --- |
| 数据合同和纯校验 | 现有 City SDK / 共享 SDK 类型区 | 不 import Three.js / Studio / 文件系统 |
| Geometry build / Factory | `apps/agent-city/ui/src/engine/assets/` 或后续共享模块 | 与 City/Game 业务配置解耦；纯函数可测 |
| Model Stage | 现有 Asset Stage 调试器及 Studio Preview adapter | 复用 Three.js 舞台、截屏/inspect/validate |
| Source workspace / 审查 | Host 的 Creator Candidate / Task 路由 | Host 掌权，不让 WebView 自管正式提交 |
| MCP tools | 现有 Creator MCP 注册与 scope / grant 层 | 小批高价值工具；符合已有 operationId/CAS 惯例 |
| Live update | 现有 `WorldSceneReconciler` / asset lease | 单一 Engine 渲染主路径；不复制 renderer |

PR 应携带变更前后的实际调用图和受影响 Scene V2/World Package 兼容矩阵，不能仅凭此表硬定新包名或目录。

## 12. 验收矩阵

| ID | 用例 | 必须观察的证据 |
| --- | --- | --- |
| **PROC-E01** | `cruise-ship` 同参数/seed/build 版本重复构建 | 稳定部件数与输出哈希；跨环境误差有明确限制 |
| **PROC-E02** | six decks → eight decks | `decks/windows/railings` 等依赖重建，`hull` 如无依赖则缓存命中 |
| **PROC-E03** | 仅改 hullColor | Geometry digest 不变、材质实例独立、不串色 |
| **PROC-E04** | 旧构建 A 晚于 B、C 返回 | C 的候选和画面生效；A/B receipt 不可提交 |
| **PROC-E05** | 100 次参数修改/预览/卸载 | 网格/材质/纹理资源租约回基线，无线性泄漏 |
| **PROC-E06** | 无限循环、大数组、NaN、越界索引、恶意 URI | 构建超时/预算拒绝或校验拒绝，不污染 Stage/City |
| **PROC-E07** | Agent 创建 → 截屏 → pick → 修改 → 再截屏 | `captureId`/`partKey`/buildDigest 严格绑定 |
| **PROC-E08** | Agent 自称已保存但缺 Host receipt | 系统不标记为完成或发布 |
| **PROC-E09** | City 中已使用的模型更新几何 | 相同 Entity ID；Motion phase 保持；支撑/碰撞依赖重验 |
| **PROC-E10** | 资产改坏或 Host commit CAS 冲突 | 正式旧 Build 可继续渲染，无半提交；错误可恢复 |
| **PROC-E11** | 保存、关闭重开、离线加载 | 精确资源 pin、版本、source/build 可追溯；显示与碰撞正确 |
| **PROC-E12** | Game Run 引用同一邮轮 | 游戏临时实体和 City 持久实体分离；卸载游戏不删城市模型 |
| **PROC-E13** | `tiny-code` 抽象生命体 | 可验证源配方 ≤ 10 KiB，构建/LOD/动画受控；不以 GPU 体积冒充源码体积 |
| **PROC-E14** | 真机 Studio 完整操作 | 真实 UI 点击、真实 GPU/窗口、Host 资产落盘、W05 receipt 与关闭重开证据 |

将每个验收对应到 `candidateId/buildId/assetRef/sceneDigest/commitReceipt`。纯 Node 单测、Chromium 软件 WebGL 测试和真实 macOS/Windows GPU E2E 分层记录，不相互冒充。对于 W00 未关闭的门禁，发布条件仍以现有 W00 体系为准。

## 13. 决策及风险登记

| 决策 | 推荐 | 理由 |
| --- | --- | --- |
| 是否替换 Three.js？ | 否 | Function Build 与 Renderer 解耦，复用现有 W05 投入 |
| 是否必须上 Blender？ | 否，作为可选离线适配器 | 参数化资产 90% 的交互不必要求启动 Blender；精细专业建模保留其价值 |
| 是否采用纯 OpenSCAD/Blender Geometry Nodes DSL？ | 借鉴“函数+参数+节点依赖”，不照搬 | 需要游戏运行时身份、Host 权限、资产授权、GPU 预算和跨场景复用 |
| 是否允许 Agent 写几何代码？ | 是，但仅 Candidate 沙箱 | 是真正开放创作能力的关键，同时是高风险边界 |
| 是否每改参数都重建全部 City？ | 否 | Asset Build 与 Scene Entity 独立；增量差异由 Reconciler 处理 |
| 是否只保存 GLB？ | 否 | 会丢失持续 Remix 和 Agent 语义修改能力 |
| 是否创建独立的 Studio Model 类别？ | 不必 | 模型是创作/预览上下文，不应增加用户信息架构负担 |

核心风险：

1. **代码安全**：静态检查不等于沙箱；必须做 OS/process 隔离与资源预算。
2. **函数依赖错误**：`affects` 漏标导致局部更新错位；以实际部件签名/依赖测试兜底。
3. **Geometry vs Render 混淆**：生成成功不代表真实 GPU 能运行；Stage 和 City 真机门禁独立。
4. **跨版本可复建性**：底层函数、浮点、编码、LOD profile 变动导致构建漂移；采用不可变依赖与 golden。
5. **高级造型性能**：SDF/CSG/分形可能让 Agent 意外生成百万面模型；预算和降级 LOD 是首发要求。
6. **资产知识产权与供应链**：第三方 AI 3D/Blender 导入的贴图、许可和来源必须跟随 AssetRef。
7. **权威确认缺口**：MCP 工具能操作候选，不等于 Agent 能代表用户提交正式资产或 City。

## 14. 建议立即开始的三件事

1. **确定 Asset Recipe V1 合同**：`generatorVersion + sourceDigest + params + seed + partKeys + buildDigest`；与现有 Factory/GLB 的兼容映射一起评审。
2. **制作邮轮纵向 Demo**：先不允许任意代码，复用受信 Factory 实现 `length/decks/bowSharpness/colors` 的修改、Stage 截图与 asset build 复用，证明最终用户交互。
3. **在 Host Candidate 上打开“受限几何函数”试验**：跑独立编译/校验/异常预算，接入 Agent Tool-driven 工作流；通过后再扩展到数学生命体和社区 Remix。

**最终目标**：Oh Agent 的资产不只是被创建一次的 3D 文件，而是 Agent 能长期理解和持续演化的**可执行设计配方**。函数建模是这一目标的源代码层，Asset Stage 是可见的验证层，Host/Candidate 是可信的修改层，Living World Engine 是实时使用层。

## 15. 关联文档与主要参考

### Oh Agent 内部关联

- [Living World Engine 架构重构 RFC v1.1](https://github.com/Oh-Agent-AI/oh-agent/blob/integration/living-world-baseline/docs/OH_AGENT_LIVING_WORLD_ENGINE_REFACTOR_RFC_V1.1_2026-11-28.md)：W00/W03/W05/W08 的职责与门禁。
- [W02-B Asset Stage](https://github.com/Oh-Agent-AI/oh-agent/blob/integration/living-world-baseline/docs/LIVING_WORLD_ASSET_STAGE.md)：已有 `inspect/preview/validate/screenshot/unload`、工厂和 GLB 约束。
- [Studio Agent MCP 执行 RFC（2026-11-29）](https://chatgpt.com/library?file_id=libfile_3d8642990a5c81919eb4864de1c4bb50&account_id=personal)：Tool-driven Agent、Host Candidate、可信回执和 `COMM-06`。
- [City Scene W03 集成记录](https://github.com/Oh-Agent-AI/oh-agent/blob/integration/living-world-baseline/docs/OH_AGENT_LIVING_WORLD_ENGINE_W03_CITY_SCENE_INTEGRATION.md)：City Scene grant / candidate / receipt 约束。

### 外部一手技术资料

- [OpenSCAD — About](https://openscad.org/about.html)：以程序描述实体模型的成熟范式。
- [Blender Manual — Node Groups](https://docs.blender.org/manual/en/3.5/interface/controls/nodes/groups.html)：可复用、可参数化的程序节点组。
- [Three.js Manual — Custom BufferGeometry](https://threejs.org/manual/pages/custom-buffergeometry.html)：自定义顶点和网格生成。
- [Three.js Manual — How to Update Things](https://threejs.org/manual/pages/how-to-update-things.html)：更新几何缓冲的运行时约束。
- [Manifold — Geometry Library](https://github.com/elalish/manifold)：网格布尔运算和拓扑稳健性研究及实现。

