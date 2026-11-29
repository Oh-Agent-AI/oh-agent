# Living World Engine W05.4 — City 帧循环与候选 Scene 层接线

基线：`origin/integration/living-world-baseline@13250533`（#60/#61/#62/#63 已合入）。
分支：`feat/living-world-city-frame`。
日期：2026-11-29。

## 结论

| W05.4 交付 | 状态 |
| --- | --- |
| `WorldPreviewSession` 可由引擎逐帧驱动（`tick` / `presented`） | 已完成 |
| `CityEngine` 帧循环持有 World Scene 候选会话 | 已完成 |
| 渲染成功后才确认 observation 帧（draw 失败不伪造 receipt） | 已完成 |
| 同一 Candidate 的稳定 Three root / asset lease / session | 已完成 |
| `CityViewport` 接收 `worldSceneCandidate`，不重建 Canvas/CityParts | 已完成 |
| Studio `CityViewportPanel` 透传候选 bundle | 接口已通，尚无 producer |
| 真实 GPU 截图 / Desktop E2E | 未完成 |

本 PR 让 **W05 Reconciler 真正接入 City 的帧循环**，并把候选 Scene 层做成一个稳定的 viewport 组件端口。它仍不产生产品级“用户改场景 → 实时预览 → 确认保存”的完整链路：Studio 还没有根据 W03 candidate 构造 `worldSceneCandidate` 的 producer，也没有 Desktop 证据。

## 帧循环合同

### WorldPreviewSession

新增：

- `tick(deltaSeconds)`：只推进 behavior（motion/animation），不确认帧；
- `presented()`：只在 owning renderer 成功 `renderer.render(...)` 之后调用；
- `renderFrame(delta, draw)`：保留给测试/独立 renderer，内部等价于 `tick → draw → presented`。

失败路径：

- `tick` 抛错或 `draw` 抛错 → `RenderFrameObserver.suspend("scene_frame_unavailable")`；
- 等待 observation 的 reconcile 收到 reject，不能拿到 `rendered` receipt；
- context loss → `suspend`；context restored → `resume`。

### CityEngine

新增：

```ts
attachWorldPreviewSession(session: WorldPreviewSession): () => void
```

- 引擎在 `updateScene(dt)` 开头 tick 所有 attached session——即使 game/driving 拥有相机，世界候选仍按自己的 world clock 运动；
- `renderFrame()` 成功返回后才调用 `session.presented()`；
- 有 World Scene session 时禁用 20fps 空闲降帧，避免候选动画卡顿；
- context loss 时 suspend，restore 时 resume；`dispose()` 时 suspend 并清空引用；
- 不接管相机、不改变 game/driving 帧钩子，也不新增第二个 rAF。

## 稳定候选层

新增 `apps/agent-city/ui/src/viewport/worldSceneCandidateLayer.ts`：

```ts
new WorldSceneCandidateLayer(engine, assets, files, {
  scope, onReceipt, onStatus,
});
```

所有权：

- 一个稳定的 `THREE.Group`（`world-scene-candidate`）挂到 engine 的 overlay 层；
- 一个 `AssetInstanceManager` + `WorldPreviewSession`；
- 同一 layer 上 `reconcile` 新 candidate revision，不重建 root/Canvas/CityParts；
- `dispose()` 顺序：detach frame → remove overlay → session.dispose（释放实体 lease）→ manager.dispose（兜底）→ GLB pool dispose。

`CityViewport` 新增：

```ts
worldSceneCandidate?: WorldSceneCandidateProps
```

- scope key = `cityId + editorSessionId + viewRole + previewId`；同 key 下 candidate revision 变化只 reconcile；
- `firstModelFrame` 之前不创建 layer，避免引擎尚未就绪；
- 回调经 ref 读取最新 `onReceipt` / `onStatus`，不会因 React 重渲染重建 session；
- 层失败只影响候选层，不把整个 City 标成 scene failure。

`CityViewportPanel` 的 `AgentCityPreview` 新增可选 `worldSceneCandidate` 并透传到 Agent 预览 `<CityViewport>`；生产 producer 留给 W03/W06 接线。

## 验证

```bash
# W05 全部 world 测试（含新 layer 与 frame session）
node --experimental-transform-types --import ../../../scripts/mecha-ts-register.mjs --test \
  apps/agent-city/ui/tests/world-*.test.ts \
  apps/agent-city/ui/tests/render-frame-observer.test.ts
# 81 passed

# Agent City / Studio 类型检查
cd apps/agent-city/ui && ./node_modules/.bin/tsc -p tsconfig.json --noEmit   # exit 0
cd apps/creator-studio/ui && ./node_modules/.bin/tsc -p tsconfig.json --noEmit # exit 0

# City UI 构建（Vite）
cd apps/agent-city/ui && node node_modules/vite/bin/vite.js build
# built in ~7.5s

# Studio 全量测试
cd apps/creator-studio/ui && npm test
# 143 passed
```

新增测试：

- `engine-owned tick and presented drive the same receipt path without a draw callback`：确认 `tick` 推进 motion、`presented` 才 resolve observation、暂停/释放行为；
- `the City viewport layer owns one stable root, frame session and asset leases`：overlay/session/receipt/lease 生命周期；
- `a disposed layer rejects new reconciles and does not double-release`：dispose 幂等、无 double-free。

## 明确未完成

1. **Studio producer 未接**：还没有从 W03 `creator.city.scene.preview/read` 结果构造 `WorldSceneCandidateProps` 的 hook。当前只有接口和 typecheck，没有真实 UI 调用。
2. **候选 Scene 的 GLB 资产来源**：`WorldSceneCandidateProps` 需要 `CityProjectAssetCatalogV1 + files`；W03 Host 只做 pin/grant 校验，Studio 还需要从 world package/base viewport 取到同一份字节。
3. **pick adapter**：本层暂未把候选实体注册进选择/拾取；W05.3 的 `PickAdapter` 需要 CityEngine 的实体级注册接口。
4. **真实 GPU / Desktop E2E**：没有截图、帧时间、GPU 资源计数或关闭重开证据；W00 门禁仍未过。
5. **Receipt 回 Host**：`onReceipt` 已从 layer 暴露，但 Studio 尚未把它回传 `creator.city.scene.commit`，也没有用户确认按钮。
6. **W06 Agent E2E**：未开始。

## 下一步

1. Studio `useCityScenePreviewCandidate`：读取 W03 committed overlay + 当前 candidate scene，复用 world package 的 `assets/files`，构造 bundle。
2. 用户确认路径：live `onReceipt` → 与当前 Host `previewId` 绑定 → `creator.city.scene.commit`。
3. Desktop E2E：加飞机、改色/加速、暂停、撤销、拒绝、确认、重启恢复；记录 `canvas_remount_count`、`city_parts_mount_count`、live geometry/material/texture 计数和截图。
