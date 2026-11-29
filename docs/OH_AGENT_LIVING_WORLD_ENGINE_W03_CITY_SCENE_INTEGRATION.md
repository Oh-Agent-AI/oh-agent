# Living World Engine W03 — City Scene 写入面集成记录

基线：`origin/feat/living-world-city-overlay`（PR #60，`12f26e94`）。
分支：`feat/living-world-w03-integration`。
日期：2026-11-29。

## 结论先行

| W03 交付 | 状态 | 说明 |
| --- | --- | --- |
| SDK 候选合同 + City overlay 校验 | 已有（PR #60） | `citySceneCandidate.ts` / `citySceneOverlay.ts`，本批未改 Schema。 |
| Host 候选 preview / commit / discard / read 路由 | **已完成** | 新增 `creator.city.scene.*` 四个方法，注册进 Host 表、Studio localCalls、MCP 工具表。 |
| 候选生命周期（owner/instance/city scope、revision、TTL） | **已完成** | 内存候选，300s TTL，最多 64 个；跨 City/owner/instance 拒绝。 |
| Renderer Receipt 绑定 | **已完成 Host 合同** | commit 必须带与 candidate/revision/digest/previewId/frame 绑定的 receipt；Host 复核后事务写入。真实 receipt 由 W05/W05.4 提供。 |
| World package 资产 grant | **已完成（City 固定世界包）** | factory 由内嵌 SDK 校验；GLB 必须命中 City 所 pin 的已安装 world package 的 `assets/catalog.json`，且 assetId/digest/byteLength 一致。 |
| 原子提交 / CAS / 幂等 / 回滚 | **已完成** | overlay + City revision + revision history + operation receipt 同一事务；失败不写；重放同一 operationId 返回同一结果。 |
| 拒绝不动基线 | **已完成** | discard 只清内存候选；commit 失败不改 City revision。 |
| 重启恢复已提交 overlay | **已完成读取面** | `creator.city.scene.read` 按 revision 返回 overlay；未提交候选过期，不自动提交。 |
| Studio UI 实时视口展示 + 真实帧 receipt | **未完成** | 需要 W05.3/W05.4 把 WorldSceneReconciler 接到 CityViewport；本批不伪造 receipt。 |
| Desktop E2E / W00 共享链路 | **未完成** | 仍受 W00 门禁；MCP 的 commit 还需要真实 Studio 渲染回执。 |

W03 的 **Host 单一写面与完整 descriptor 已接通**；仍不能宣称“用户在 Studio 里改场景 → 看渲染 → 确认保存”的产品闭环完成，因为真实 renderer receipt 还没接。

## 新增的 Host API

| 方法 | 必填 | 可选 | 语义 |
| --- | --- | --- | --- |
| `creator.city.scene.preview` | `cityId`, `baseRevision`, `operations` | `candidateId`, `candidateRevision` | 以 City 已提交 overlay（或空 Scene V2）为基线，内嵌 SDK `scene.v2.apply` 原子应用一批 Scene V2 操作，校验资产 grant，返回短生命周期候选。 |
| `creator.city.scene.commit` | `cityId`, `candidateId`, `candidateRevision`, `sceneDigest`, `previewId`, `expectedRevision`, `operationId`, `confirmed`, `receipt` | — | 校验候选、receipt、资产 grant 与 City revision CAS，单事务写 overlay/revision/回执。 |
| `creator.city.scene.discard` | `cityId`, `candidateId` | — | 丢弃内存候选；可重试，`discarded=false` 表示已过期/已处理。 |
| `creator.city.scene.read` | `cityId` | `revision` | 只读返回某 revision 的 `sceneOverlay`（无 overlay 为 null）。 |

`operations` 仅接受 Scene V2 的 `scene.object.upsert/remove` 与 `scene.path.upsert/remove`；最多 256 条、规范化后 ≤256 KiB。Host 不信任调用方给的候选 scene/digest，全部用内嵌 city-sdk 重新 apply/validate。

### 候选身份与生命周期

- 首次 preview 不带 `candidateId`，Host 生成 `city-scene-candidate-*`，`candidateRevision=1`。
- 后续编辑必须同时带 `candidateId` + `candidateRevision`；不匹配返回 `city_scene_candidate_stale`。
- 候选绑定 `owner + Studio instance + cityId + baseRevision`；跨 City 返回 `city_scene_candidate_scope_mismatch`，跨 owner/instance 返回 `permission_denied`。
- TTL 300s，最多 64 个候选；每次 preview/commit/discard 清理过期项。
- 内存候选不跨进程重启；已提交 overlay 由 City revision 持久化，重启后用 `creator.city.scene.read` 恢复。未提交候选过期即丢弃，**不会自动提交**。

### Renderer Receipt 合同

Host 接受的最小 receipt：

```json
{
  "cityId": "city-…",
  "previewId": "city-scene-preview-…",
  "candidateId": "city-scene-candidate-…",
  "baseRevision": 0,
  "candidateRevision": 1,
  "sceneDigest": "sha256:…",
  "generation": 4,
  "frameId": 120,
  "status": "rendered",
  "renderedEntityIds": ["plane-1"],
  "errors": []
}
```

要求：

- `status === "rendered"`，`generation > 0`，`frameId > 0`；
- `cityId` / `previewId` / `candidateRevision` / `sceneDigest` 必须与候选完全一致；可选 `candidateId`/`baseRevision` 若出现也必须一致；
- `errors` 必须为空；
- receipt 只是“候选已进入真实渲染路径”的证据，**不等于**用户意图、镜头内可见、无碰撞或 Host 已授权保存；`confirmed=true` 由 Studio 用户确认路径设置，MCP 面还要求 `--allow-local-writes`。

`SceneRenderReceipt` 的真实来源是 W05 `WorldSceneReconciler`；本批在 Host 侧固定了绑定规则，但还没有在 CityViewport 里生成真实 receipt。

### 资产 grant

- `factory`：内嵌 SDK 校验官方目录的 id/version/digest/animation pin；不读本地路径。
- `model`：必须引用 City 已 pin 的已安装 world package：
  - `ref.package.kind === "city-world"`；
  - `ref.package.id/version` 与 `creator_city_world_packages` 一致；
  - `assetId` + `sha256` 命中该 package 的 `assets/catalog.json`；
  - 文件存在且 `byteLength` 一致。
- 没有 world package 的 City 只能提交 official factory 资产；项目 GLB grant（Project scope）仍不在 W03，留给 W06/W03.2。

### Base / overlay 边界

W03 MVP 的 overlay 是 **City 自有、加在生成城市之上的 Scene V2 实体层**：

- preview 的基线是当前已提交 overlay（不是世界包里的 base scene），所以 `scene.object.remove` 只能删除 overlay 中的实体；基础世界包对象不是可编辑身份。
- 基础世界包升级、基础对象 override/delete、ID 冲突 rebase 未实现；需要单独合同，不能把 overlay 的完整 Scene 当作 base 的替换。
- overlay 只存小型 Scene V2 JSON（≤1 MiB），不存 GLB 字节；资产仍由 world package/目录引用。

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `apps/desktop/src-tauri/src/creator_city_scene_overlay.rs` | 候选 store、preview/commit/discard/read、diff、asset grant、receipt 校验；commit 证据并入幂等键与回执。 |
| `apps/desktop/src-tauri/src/creator_projects.rs` | 四个 Host 路由 handler + `DISPATCH_ROWS` 注册。 |
| `apps/desktop/plugins.json` | Studio `localCalls` 增加四个 scene 方法。 |
| `crates/agent-vitals-mcp/src/mcp/creator_studio.rs` | 四个 MCP tool spec、参数校验、dispatch、错误码映射。 |
| `crates/agent-vitals-mcp/src/mcp/mod.rs` | 工具路由与城市工具门禁注册。 |
| `apps/creator-studio/ui/src/app/useCreatorHostBridge.ts` | Studio bridge 方法表增加四个方法，MCP/Agent 的 Studio-present 路由可透传到 Host。 |
| `apps/creator-studio/ui/src/features/city/citySceneContracts.ts` | 候选/预览/receipt/commit 的 Studio 侧 wire 类型与 receipt 断言（纯函数）。 |
| `apps/creator-studio/ui/src/features/city/citySceneHost.ts` | typed preview/commit/discard/read 客户端。 |
| `apps/creator-studio/ui/tests/city-scene-contracts.test.ts` | receipt 绑定/失败形状测试。 |

无 SDK Schema 变更，无 City 表结构迁移，无新持久化表。

## 验证命令与结果

```bash
# Host：候选 + 事务 + 路由（16 项）
CARGO_TARGET_DIR=.scratch/w03-target cargo test \
  --manifest-path apps/desktop/src-tauri/Cargo.toml --lib creator_city_scene_overlay
# 16 passed

# Host 全量 lib
CARGO_TARGET_DIR=.scratch/w03-target cargo test \
  --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
# 608 passed

# MCP 全量 lib
CARGO_TARGET_DIR=.scratch/w03-target cargo test -p agent-vitals-mcp --lib
# 234 passed / 1 failed：
#   mcp::creator_code_workspace::tests::tower_defense_template_runs_the_real_build_and_test_chain
#   该失败是 code-game build runner 的环境问题（esbuild/Transform Types），与本批 W03 改动无关；
#   同 crate 的 creator_city 注册/权限测试通过。

# Studio UI
npm test --prefix apps/creator-studio/ui
# 143 passed（含 2 项 city-scene-contracts）

# City SDK
npm test --prefix packages/agent-vitals-city-sdk
# 184 passed

# Studio 类型检查
cd apps/creator-studio/ui && ./node_modules/.bin/tsc -p tsconfig.json --noEmit
# exit 0

# JSON
python3 -m json.tool apps/desktop/plugins.json
# valid
```

覆盖的 W03 验收点：

- 同批 object/path 原子 apply（内嵌 `scene.v2.apply`）；forward reference 由 SDK 拒绝。
- 跨 City / 跨 owner / 跨 Studio instance 候选拒绝。
- 并发 CAS：同一 base revision 两路 commit 只有一路成功（既有 5 项 Rust 测试）。
- commit 失败/回滚：事务失败不写 City；坏 receipt 不消费候选；失败后旧 revision 不变。
- 幂等：同一 `operationId` 重放返回同一结果；不同 operationId 的二次提交被 revision CAS 拒绝。
- 拒绝不动基线：discard 后 commit 返回 candidate_expired，City revision 仍为 0。
- 已提交 overlay 恢复：`creator.city.scene.read` 按 revision 读回。
- 资产 grant：factory 通过；无 world package 的 model 资产拒绝；catalog digest/长度不符拒绝。
- Host 单一写面 + descriptor：`dispatch_as` 四个方法均可路由；MCP 工具表与 Studio localCalls 已注册。

## 未完成 / 阻塞（不得当作 W03 产品闭环完成）

1. **真实 renderer receipt 尚未产生**：W05 `WorldSceneReconciler` 已在 integration baseline，但还没有接 CityViewport/Studio 实时视口；commit 工具现在会要求 receipt，因此真实 UI 保存路径尚未打通。
2. **Studio UI 没有实际按钮/流程**：本批只完成 bridge 方法、typed client 与类型合同；没有把「Agent 改城市景观 → 预览 → 用户确认」接到 `CityViewportPanel`。
3. **Agent Task 确认策略未绑定**：MCP `creator_city_scene_commit` 要求 `confirmed=true` + `--allow-local-writes`，但没有与 `creator.task.confirm_save` 的 Task/TargetRefs 证据链绑定；生产面仍需 W06/W00 门禁。
4. **Base world package 升级/rebase、Project GLB grant** 未实现；当前只支持 City 已 pin world package 的资产。
5. **Desktop E2E / 真实 GPU 资源计数 / 关闭重开恢复** 未跑；W00 共享链路仍未绿灯。
6. MCP 全量测试中 1 项 code-game build runner 环境失败与本次无关，但未修复。

## 下一步

1. 把 W05 `WorldSceneReconciler` 接到 CityViewport 的稳定 overlay layer，产出 `SceneRenderReceipt`（W05.3/W05.4）。
2. Studio 的 City 场景预览面板调用 `citySceneHost.ts` 的 preview/commit；只有 live renderer 回执 + 用户确认才传 `confirmed: true`。
3. 用 W00 的 Task/Confirm 链路绑定 City scene commit（或明确授权策略），再做 Desktop E2E：preview → 改色/加速 → 撤销 → 确认 → 重启恢复 → reject/CAS 失败。
4. 单独设计 base world package override/delete/rebase 与 Project GLB grant。
