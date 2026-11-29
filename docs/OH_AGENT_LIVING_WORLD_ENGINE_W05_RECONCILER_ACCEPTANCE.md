# Living World Engine W05 实施记录 — Scene Reconciler（W05.1 / W05.2 / W05.3 内核）

基线：`feat/living-world-engine@d7b7aae3`（含 W00 记录、W01 Scene V2、W02 Asset Factory）。
分支：`feat/living-world-scene-reconciler`。
日期：2026-11-29。

## 结论先行

| 交付 | 状态 | 说明 |
| --- | --- | --- |
| W05.1 Definition normalization + Snapshot Diff + Entity identity | **已完成** | 纯函数模块，不依赖 WebGL / React；1000 实体单改色的局部性由测试钉住。 |
| W05.2 AssetInstanceLease / GLB 共享池 / Stage-Swap / 实例材质 COW | **已完成（核心）** | 工厂与 GLB 两种来源；100 次替换回基线、共享 GLB 材质隔离、失败保留旧实例均有测试。 |
| W05.3 WorldSceneReconciler 事务内核（generation / frame boundary / receipt） | **已完成（内核）** | 尚未接 `CityEngine`、`CityViewport`、W04 Behavior Runtime。 |
| W05.3 CityEngine / CityParts 零 remount 接线 | **未实施** | 依赖 W03 Candidate 持久化与 W04 实际 Engine 接口。 |
| W05.4 Studio 稳定 Viewport key、Receipt 上报、Desktop E2E | **未实施** | 依赖 W00 真机门禁与 W03 Host 数据面。 |

本批次**没有**修改 Scene V2 / Host schema，**没有**新建 ECS 或 React 渲染树，**没有**触碰
Code Preview 隔离窗口，也**没有**把静态校验宣称为真机渲染验收。

## 代码落点

新增：

| 文件 | 职责 |
| --- | --- |
| `apps/agent-city/ui/src/engine/world/sceneDefinition.ts` | 把已验证 Scene V2 折成按 `entityId` 索引的定义快照；组件签名 `asset / transform / appearance / behavior / dependencies`；factory 默认参数在签名前解析。 |
| `apps/agent-city/ui/src/engine/world/sceneDiff.ts` | 纯 Snapshot Diff；输出按 `remove → add/replace → transform/appearance/behavior` 排序的 `ReconcilePlan` 与 `+N ~N -N` 摘要。 |
| `apps/agent-city/ui/src/engine/world/assetInstanceManager.ts` | 实例 lease 账本：幂等 release、失败计数、Scope dispose；计数用于证明回基线。 |
| `apps/agent-city/ui/src/engine/world/gltfAssetPool.ts` | 内容寻址 GLB 池：同一 digest 只 parse 一次；每实例 clone 材质、共享 geometry/texture；引用计数归零才 dispose。 |
| `apps/agent-city/ui/src/engine/world/assetSources.ts` | 把 W02 `createSceneFactoryModel` 与 GLB 池接成统一 `AssetInstance` resolver；不复制 FlightVisuals。 |
| `apps/agent-city/ui/src/engine/world/worldSceneReconciler.ts` | 单 Candidate Scope 的 Reconciler：Snapshot Diff → stage → 帧边界同步 swap → 真实帧观察后发 receipt；generation 防旧回包覆盖。 |

修改（W02 的向后兼容扩展）：

| 文件 | 变更 |
| --- | --- |
| `apps/agent-city/ui/src/engine/assets/sceneAssetFactories.ts` | `SceneFactoryModel` 增加可选 `canApplyParameters` / `applyParameters`；缺省仍走换实例。 |
| `apps/agent-city/ui/src/engine/assets/biplaneSceneFactory.ts` | 颜色可原位换涂装纹理；半径属于构造参数，明确拒绝原位更新。 |
| `apps/agent-city/ui/src/engine/assets/createAircraftModel.ts` | `setColor()` 只重建机身贴图，复用几何与其余部件；`dispose()` 释放当前贴图且幂等。 |
| `apps/agent-city/ui/src/game/activity/creatorSceneModels.ts` | V1 世界包 loader 改走同一个 `GltfAssetPool`，保留 `loadWorldSceneModels/Preview` 公开 API 与预算校验；V1/V2 不再有两套字节校验/GLB parse。 |

## 合同语义（实现，不是新 SDK schema）

### 1. 定义与签名

`normalizeWorldScene` 只读 authored 字段：

- `asset`：精确资产身份（GLB 的 package/assetId/digest，或 factory id/version/digest），**不含 factory params**；
- `appearance`：factory 默认值补齐后的实例参数（颜色、半径等），GLB 为空签名；
- `transform`：authored position/rotation/scale；
- `behavior`：placement / motion / animation；
- `dependencies`：该实体引用的路径签名（点集 + 插值 + 闭合）。

运行时 pose、动画相位、物理速度不进入任何签名。`renderSignature` 与 `objects[]` 排列顺序无关；
`sceneDigest` 仍是 Host 的 `computeSceneDigestV2` 结果，Reconciler 只校验、不生成权威摘要。

### 2. Diff 与执行顺序

| 变化 | Plan op | 运行时动作 |
| --- | --- | --- |
| 新实体 | `add` | 先 stage 资产/静态占位，帧边界 attach |
| 删除实体 | `remove` | 解除 pick/behavior，再 remove root、release lease |
| 位置/旋转/缩放 | `transform` | 只改容器 authored transform，不碰 model |
| 颜色等实例参数 | `appearance` | 能原位则 `applyParameters`；否则 stage 新实例后 `replaceAsset` 语义 |
| AssetRef 身份变化 | `replaceAsset` | 旧实例保留到新实例 stage 成功；帧边界 swap 后 release 旧 lease |
| 速度/路径依赖 | `behavior` | 交给 W04 adapter；`reason=dependencies` 表示路径内容变化触发的失效 |
| 路径几何变化 | 无独立 op | 通过 `dependencies` 签名让所有引用实体产生 behavior op |

### 3. Reconciler 生命周期

- 每次 `stageAndApply` 递增 `generation`；异步 stage 回包后若 generation 已变或 scope 已 dispose，
  一律释放自己的 lease 并返回 `stale`，不写 runtime / rendered / receipt。
- Stage 阶段只 prepare，不触碰当前可见实体；任意失败释放 stage，旧场景继续显示。
- Swap 在帧边界同步执行，中间不 `await`；swap 完成后才更新 `renderedDefinition` 与 `committedGeneration`。
- Swap 后必须再观察一帧才发 `SceneRenderReceipt`；receipt 绑定
  `cityId / previewId / baseRevision / candidateRevision / sceneDigest / generation / frameId`。
  观察帧前出现新候选时，旧 receipt 作废。
- `discardCandidate("reject" | "expired")` 只取消进行中的 stage；`"close" | "switch"` 释放整个 runtime。
- `dispose()` 释放全部 lease、pick、behavior 与 root；后续请求返回 `scene_scope_disposed`。
- `stats().applied` 记录**实际执行**的动作（add / remove / transform / appearance-in-place /
  asset-replacement / behavior-update），不以 Diff 计划代替：同一个 `appearance` 计划可能因为
  factory 不能原位改参数而升级为换实例。

### 4. 资源所有权

- 实体只持有 `AssetInstanceLease`；`Scene.remove()` 不等于资源释放。
- Factory：每次 acquire 构建独立实例（W02 的 `SceneFactoryModel` 自带 dispose）。
- GLB：同 digest 共享 parse 结果；每实例 clone 材质（COW），geometry/texture 共享；最后一个 lease
  release 时统一 dispose 缓存条目。
- 材质 clone 后纹理仍共享，符合“纹理不变、材质实例可变”的边界。

## 测试与证据

运行命令（Node 22.23.1，工作树内）：

```bash
node --experimental-transform-types --import ../../../scripts/mecha-ts-register.mjs --test \
  apps/agent-city/ui/tests/world-scene-diff.test.ts \
  apps/agent-city/ui/tests/world-asset-lifecycle.test.ts \
  apps/agent-city/ui/tests/world-factory-appearance.test.ts \
  apps/agent-city/ui/tests/world-scene-reconciler.test.ts \
  apps/agent-city/ui/tests/world-scene-models.test.ts
```

结果：**33 passing / 0 failing**（9 + 6 + 2 + 13 + 3）。

类型检查：

```bash
cd apps/agent-city/ui && ./node_modules/.bin/tsc -p tsconfig.json --noEmit
```

结果：exit 0。

Flight/会话回归（改动了 `createAircraftModel` 的构造/释放路径，必须复跑）：

```bash
node scripts/verify-city-game-session.mjs
```

结果：`verify-city-game-session: ok`。该守卫仍通过 Flight 场景哈希（`cee4abf8b1628871` / `aba5fe89bf9a8fcd`、11 meshes）与 20 个资源的 double-dispose 检查。

验收映射：

| 规范条目 | 测试 |
| --- | --- |
| 1000 实体只改一架飞机颜色，计划仅一个 appearance | `a 1000-entity snapshot changes exactly one appearance...` |
| objects/paths 顺序等价、字段顺序、factory 默认值不误判 | `object and path array order is semantically equivalent...` |
| authored transform 变化不重载资产/不重置行为 | `authored transform changes produce a transform op...` |
| 路径变化失效所有依赖实体 | `a path geometry edit invalidates every dependent entity...` |
| 新增/删除/替换/变换的稳定执行顺序 | `add / remove / replace asset / transform are ordered...` |
| 随机重排得到相同计划 | `shuffled but semantically identical scenes produce byte-identical plans` |
| 100 次替换/删除回 lease 基线 | `100 add/remove/replace cycles return the lease ledger to baseline` |
| 共享 GLB 材质隔离、geometry/texture 共享 | `two entities sharing one GLB get isolated materials...` |
| 失败替换保留旧实例 | `a failed structural replacement keeps the old instance visible...` |
| Asset 替换与 transform 同批变化仍应用新 authored transform | `replacing an asset and moving the entity in the same revision...` |
| 坏 GLB 在入缓存前被拒绝 | `a corrupt GLB is rejected before any cache entry exists` |
| 颜色原位更新不重建 Mesh | `the biplane factory recolours its existing texture...` |
| A/B/C 逆序只有 C 生效 | `A/B/C submitted before staging completes...` |
| 旧候选不能在观察帧前拿到 receipt | `an older generation cannot emit a receipt after a newer candidate starts` |
| 同定义重放不重置运行时 pose | `reconciling the same definition does not reset runtime pose...` |
| Base/Candidate 实例隔离 | `Base and Candidate reconcilers own separate roots...` |
| 无帧 / scope 错 / digest 错不伪造成功 | `a frame that never presents...` / `scope and digest mismatches...` |

## 未完成与阻塞（不得当作 W05 完成）

1. **W03 未集成**：Host/Studio 仍以 Scene V1 预览（`useAgentScenePreview.ts` / `projectSceneView.ts`），
   没有向 UI 提供带 `candidateRevision` 与权威 `sceneDigest` 的 Scene V2 Candidate。因此本批 Reconciler
   尚无生产调用方；W05.3 的“同一 Candidate 连续预览”无法做真机验收。
2. **W04 未合并**：`feat/living-world-motion` 的 `WorldBehaviorRuntime` / `sampleMotion` 尚未进入
   `feat/living-world-engine`。本批只定义了 `BehaviorAdapter` seam，`attach/update/detach` 未接真实
   Motion；相位保持没有端到端证据。
3. **W00 真机门禁**：Desktop Task → Preview → Host Confirm → Persist 共用链路未跑通，W05.4 不能开始。
4. **CityEngine 接线未做**：还没有把 Reconciler 的 `root` 作为稳定 overlay layer 挂到 `CityEngine`，
   也没有用 Engine 帧循环驱动 swap/observation。W05.3 的 `city_parts_mount_count`、`canvas_remount_count`
   仍无真实计数。
5. **Studio 稳定 key 未改**：`CityViewportPanel` 的 `key={agentPreviewId}` 仍是候选级 remount；
   改成 `cityId + editorSessionId + viewRole` 需要 W03 的 session 身份，不能靠猜。
6. **Receipt 未上报 Host**：`SceneRenderReceipt` 字段已就位，但 O-04 要求的 Host 校验/持久化证据协议
   属于 W03/W05.4。
7. **没有真实 GPU/浏览器证据**：本批是纯逻辑 + Three.js Object3D 图 + 合成帧测试。100 次替换的
   GPU 资源计数、真实帧 p95、真机截图/Desktop E2E 均未测。

## 下一步（W05.3 / W05.4 的最小路径）

1. W03 合并后，给 `CityViewport` 增加一个稳定 `WorldSceneRuntimePort`：`CityEngine.addOverlay` 一个
   生命周期与 `cityId + editorSessionId + viewRole` 绑定的 layer；Reconciler 的 `root` 就是该 layer。
2. 用 `CityEngine.acquireModeLease` 的 `setFrameHook`（或等价的帧观察口）实现 `requestFrame`：
   swap 帧和 observation 帧都必须来自真实 Draft Renderer。
3. 接 W04：实现 `BehaviorAdapter.attach/update/detach`，`update` 保留 phase；`content` 是 motion 采样层，
   `container` 是 authored transform 层，二者不能互换。
4. 给 `PreviewEntityRegistry` 增加实体级 register/unregister（避免每次重扫整棵 root），由
   `PickAdapter` 调用；删除/替换后不得残留悬空 entity id。
5. Studio 的 `CityViewportPanel` 改为稳定 key；`useAgentScenePreview` 消费 Host 的 Scene V2 candidate
   digest/revision，并把 receipt 原样回传 Host，不在 UI 里新建持久化真相。
6. 按 W05-E01..E10 做 Desktop 验收，特别记录 `city_parts_mount_count`、`planner_invocation_count`、
   `canvas_remount_count`、live geometry/material/texture 计数与失败/拒绝路径。

## 与 ADR 的对照

| ADR 决定 | 本批实现 |
| --- | --- |
| Entity Map 与 Scene Graph 分离 | `Map<string, RuntimeEntity>` + 独立 `THREE.Group` 容器；内部 Mesh 不进入持久 schema。 |
| Operation First / Snapshot Diff 作为正确性基线 | 只实现 Snapshot Diff；Typed Ops 的 dirty hint 留作后续加速，不替代 digest 校验。 |
| 属性级更新与资源替换分离 | `appearance` 优先 `applyParameters`；构造参数/Asset 身份变化才 Stage/Swap。 |
| Base / Candidate 隔离 | 两个 Reconciler 各自持有 root/manager/pick；测试钉住互不影响。 |
| 不引入 ECS / R3F / 网络复制 | 未引入。 |
| Host CAS 是最终持久化边界 | Reconciler 只发 Renderer Receipt，不宣称保存成功；Host 校验未实现（W03/W05.4）。 |
