# City / Game 集成记录（2026-12-05）

按 [执行 SPEC](CITY_GAME_DECOUPLING_EXECUTION_SPEC_2026-12-05.md) 在独立 `codex/city-game-integration` 工作树推进；原 `claude/city-game-decouple-phase1` 工作树的暂存及未暂存改动未应用，也未清理。

- 基线为 `d565be49`；从 `9b3a8d4a` 摘取 Host 预置安装，在插件描述和请求分派冲突中同时保留 game storage 与 preset games 的独立授权；集成提交 `c37a20c9`。
- 从 `f83c9c5b` 摘取 probe 环境清理，集成提交 `9ed44e90`。
- 修复预置安装方法递归锁死、CAS 复制使用错误资源根、竞争时删除其他进程的暂存目录，以及对已有 CAS 目录仅核对内容摘要而未核对 build ID 的问题。新暂存目录使用随机 ID 和独占创建；现有其他进程的目录不被清除。崩溃遗留目录目前不会自动回收，后续需设计可证明不属于活动进程的安全清理策略。
- 验证：Desktop Rust `cargo test --lib preset_games` 10 项通过（含预置包经 CAS 进入 City 安装预览、确认、列表的跨模块测试）、`cargo test --lib game_storage` 7 项、`cargo test --lib city_game_install` 9 项、`cargo test --lib creator_code_game` 16 项通过；`cargo test -p agent-vitals-probe` 16 项通过。以上使用本地 debug 构建和隔离临时目录，不是桌面产品验收。
- 未完成：桌面预置安装清单仍为零条，封装注册表与 Host 清单尚未建立可追溯的统一生成和资源打包流程；预置安装记录尚未证明可被实际 City/Game 启动链消费。四个游戏的独立玩法接线、预览壳替换、真实桌面运行、Living World 卸载隔离和完整回归仍未完成。旧路径不得据此删除。
