# W02-B Asset Stage

Asset Stage 在 City 开发服务器上独立加载一个候选模型，用于核对视角、颜色、动画和渲染资源。首个内置模型为 `official.aircraft.biplane`。Car 和 Mecha 原有开发入口保留各自的模型控制、灯光与相机设置，并共用 Three.js 舞台初始化与清理。

## 本地预览与 Agent 验证

从仓库根目录运行以下命令，打开开发服务器的 `/asset-stage.html`。

```sh
npm run dev --prefix apps/agent-city/ui
```

本地调试页的 `window.assetStage` 支持 `list()`、`inspect(ref)`、`preview(ref)`、`validate()`、`screenshot()` 及 `unload()`。候选类型为 SDK 的 `SceneAssetRefV2`。Factory 走官方目录和精确 pin 校验。使用 GLB 时，调用方给 `AssetStage` 注入现有受授权资产读取器。舞台对照完整引用，校验 GLB 容器及字节摘要，再解析候选。独立开发页只列内置工厂，GLB 正反例由自动化提供受控读取器。

`screenshotEvidence()` 同时返回 PNG `image` 和对应渲染帧的 `inspection`，包含资产引用、播放时间、镜头位置和目标、视口像素及资源统计。后续候选切换不会改变已捕获的证据；该截图只证明模型舞台渲染，不代表 City 持久化或空间净空通过。

`validate()` 返回模型尺寸和三角面数、整个舞台 draw call 与渲染三角面数，以及当前渲染器的几何与纹理分配数。资源分配数用于比较装配、卸载和重复运行。截图通过固定视角和显式时间可复现。显式 seek 从新实例重放动画起点，范围为 0–60 秒。卸载或关闭会使等待中的旧模型失效，旧载入完成时释放其资源。

## 复验

```sh
npm run typecheck --prefix apps/agent-city/ui
CREATOR_ASSET_STAGE_CAPTURE=/tmp/oh-agent-asset-stage.png node scripts/verify-asset-stage.mjs
```

浏览器检查覆盖五视角、PNG 重复一致性、动画 seek、改色、错误 pin 保留原候选、100 次连续装卸资源回落、授权 GLB 加载、篡改字节拒绝、异步载入取消，以及 Car / Mecha 原入口。脚本使用 Chromium 软件 WebGL。正式 Studio 的模型视图接线、原生 Desktop 截图与设备 GPU 帧时由后续 Studio 集成验证。

本 PR 只改开发预览入口和独立验证，沿用已有 City / Game / Story 合同和官方资产 pin。回滚本 PR 可恢复 Car / Mecha 原有初始化流程，无数据迁移。
