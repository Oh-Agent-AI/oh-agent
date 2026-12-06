# City / Game 真机验收记录（2026-12-05）

- 代码：`claude/city-game-decouple-phase1@8768f33e`；macOS debug `.app`，真实桌面窗口，独立测试数据目录。
- 测试城市：`City Game Integration Fixture`，revision 0；独立 Preview 世界来源为 `合成 City Fixture（仅测试）`。不是正式 City 数据或正式发行包。
- 记录依据：本次桌面窗口操作、屏幕画面和 Studio 显示；截图在本次会话工具输出中，尚未保存成仓库文件。

| 项目 | 实测结果 | 边界 |
| --- | --- | --- |
| Studio / City | 打开测试城市并渲染 3D 城市；显示 revision 0 | 只验证只读预览 |
| 模型视图 | 能切换至模型视图，空城市显示提示 | 未验证资产加载和编辑 |
| Hello City | 通过 Studio 创建工作区并构建 `f8a7e40eb821…`；打开独立 Preview 后画面显示 `Code Game 运行中`，Studio 暂时显示 1 个实体；关闭窗口后工作台可用 | 未验证交互、安装、重启及完整清理 |
| Miami Flight | 对已有封装构建 `1530dc18fd83…` 打开独立 Preview；3D 城市出现，但画面显示 `finish() requires a running game (status preparing)` | **失败**；该构建是 `flight-preview` 壳，不是可玩 Flight；不能作为正式 Flight 的玩法验收 |

静态核查：上述 Flight 封装为 schema 2，入口的 `setup` 同步调用 `context.finish`；V2 Host 在内层 V1 Host 处于 `preparing` 时执行该入口，V1 的 `finish()` 不接受 `preparing`。这解释了所观察的错误；修复方案和回归验证尚未完成。截图之后再次读取无障碍状态出现“没有可启动的已排队 Code Game 构建”，不将其等同同一次错误的持久证据。

仍需：正式四游戏的受信安装、启动、操作、退出和卸载；Living World 实体的卸载隔离；真实 City 而非仅合成 fixture；具资产的模型视图；重启和资源回收证据。当前不满足 PR-08 产品验收，不能仅凭样例运行判定可以合入 dev。

## 补充：当前模板构建（同一桌面会话）

- 从 Studio 新建 Miami Driving 工作区后点击“构建工作区”，界面返回 `TS2307: Cannot find module 'three' or its corresponding type declarations.`，失败画面已在会话中截图。仓库模板声明了 `three` 和 `@types/three`，本次生成的桌面包资源也包含两者；工作区编译为何未解析到依赖仍需进一步定位，不能仅凭这次现象断言发布包必然缺失依赖。
- 从 Studio 新建 Miami Flight 工作区并构建成功，Build ID `57db84be586570a3bff431637ee43c4df2a24d2b2c452fc3a5f2642b4f890211`。选择合成测试城市打开独立 Preview，窗口最终显示“没有可启动的已排队 Code Game 构建”；该画面已在会话中截图。与先前 `preparing` 错误分开记录，暂未确定是否存在队列竞争或其他原因。

## 排查与待复验

- Driving：工作区模板复制明确排除了 `node_modules` 和 `package.json`；构建器在临时工作区中执行 TypeScript 检查，当前只显式映射平台 SDK。包内虽然有 `three`，并不能证明临时工作区能解析到它。这是解释现象的具体代码路径；尚未修复并复测。
- 预览错误：`startNextPreview()` 消费队列后如果启动抛错，下一次轮询可能因队列为空覆盖原错误。已在本地修改 `PreviewApp.tsx`，发生启动异常后不再用空队列覆盖错误；City UI typecheck 和 Vite 构建通过。尚未重新打包桌面并真机验证此修改，也不能据此断言 Flight 可玩。
- Mecha：从 Studio 创建工作区并构建成功，Build ID `ed50d1eda13a1d141f6d42987bd935e9a2c9ffd3cbfe5fc01f5a2739a2033434`；用合成测试城市打开 Preview 后显示“没有可启动的已排队 Code Game 构建”。截图已在会话中展示；尚不能判断原始启动错误或战棋可玩性。
- Mecha 复验：重新构建包含本地 PreviewApp 诊断修正的桌面 `.app`，仍使用 `ed50d1eda13a…` 与合成 City Fixture。真实窗口现在显示并保持 `finish() requires a running game (status preparing)`；截图在会话中。这证明错误覆盖修正对该场景生效，但 Mecha 本身仍然启动失败。
- Cinema：在包含预览诊断修正的桌面应用中新建模板工作区并点击构建，返回 `TS2307: Cannot find module '@agent-vitals/miami-content/cinema' or its corresponding type declarations.`；已在会话中截图，因构建失败未进入运行和可玩性验收。

## 桌面安装与卸载（隔离数据）

- 对 Hello City build `f8a7e40eb821…` 选择 `City Game Integration Fixture` revision 0，Host 预检报告 `city_capability_missing:roads.read`，确认安装按钮禁用；没有提交安装。截图在会话中。
- 对 Flight 模板 build `57db84be5865…` 选择同一城市，Host 预检明确允许；点击“确认仅安装”后 Studio 显示已安装及 Installation 记录，未立即运行。随后通过卸载确认界面卸载，Studio 显示已卸载且安装列表为空。
- 返回城市详情，测试城市仍可见、revision 仍为 0、安装数量为 0；Flight build 在卸载前后仍存在于构建列表。此项验证安装关系的基本隔离，不证明有景观实体时的 Living World 隔离、正式游戏可玩性或重启恢复。
- 卸载重启复验：通过桌面应用正常退出（进程已结束）后，以同一隔离数据目录重新打开 `.app`；Studio 中 `City Game Integration Fixture` 仍存在、revision 0、已安装数为 0，并成功重新打开三维只读预览。截图在会话中；此结果不覆盖带动态实体的恢复或运行。
