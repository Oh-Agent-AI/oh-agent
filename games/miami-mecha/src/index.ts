import { defineGameV2 } from "@oh-agent/city-game-sdk";

/**
 * @oh-agent/miami-mecha — deterministic mecha tactics rules kernel (SPEC PR-05).
 *
 * 本包只承载可确定性重放的战棋规则面：棋盘/地形（board）、整包战斗结算（combat）、
 * 建局与回合入口（rules）、部署（deployment）、草稿与评分（planning/ai）、
 * v1.5 命令流回合状态机（sequential*）、本地回放档案（sequentialReplay*）、
 * 远程/回放契约（contracts）、站点数据契约（site）、存储 port（storage）与
 * GLB 预算数据（assets，R4 定案）。UI 组件、渲染工厂、远程客户端与宿主存储
 * 适配器留在应用侧（apps/agent-city/ui/src/game/*），经本包公开入口消费。
 *
 * 依赖边界：只依赖自身与标准运行时全局（TextEncoder/crypto.subtle），
 * 不 import apps/*、不 import three.js、不 import 宿主。
 * GR-04 等价性证据：tests/gr04-equivalence.test.ts 以固定配置+固定步的
 * canonical digest 钉死迁移前基线（a26312ae 实测）。
 */

// 规则面（rules.ts 已按其自身导出清单收口 board/combat/deployment 的对外名）。
export * from "./rules";

// 草稿与评价（MechaPlanEvaluation 的核心）。
export {
  blankDraft, draftFromPlan, draftPlan, settledDraftBoard, checkDraftPlan, checkDraftAction,
} from "./planning";
export type { Draft, DraftMap, DraftActions, DraftAuthority, DraftCheck } from "./planning";
export {
  evaluatePlan, evaluatePlansForDoctrine, planForDoctrine, squadPlan, bossTunnelPlan, peelPlan, doctrineFocus, doctrineFocusCells,
} from "./ai";
export type { DoctrineId, PlanScoreFactors, DraftPlanEvaluation, DoctrineFocus } from "./ai";

// v1.5 命令流回合状态机与控制器。
export { SequentialTurn, validSequentialCommand } from "./sequentialTurn";
export type { SequentialCommand, SequentialRecord, SequentialResult, SequentialCausalEvent } from "./sequentialTurn";
export { SequentialController } from "./sequentialController";
export type { CommandInput, SequentialControllerView } from "./sequentialController";
export { SequentialDurableAuthority } from "./sequentialDurable";
export type { SequentialDurableStore, DurableResult } from "./sequentialDurable";

// 本地回放档案与 v1.5 回放包。
export { createSequentialArchive, replaySequentialArchive } from "./sequentialReplay";
export { statusDeploymentFromSite, createSequentialReplayBundle, restoreSequentialReplayBundle } from "./sequentialReplayBundle";

// 契约（match/arena/sequential transport/battle extension）与站点数据契约。
export { canonicalJson, MECHA_NET_PROTOCOL, parseSubmitPlan } from "./contracts/match";
export { remoteArenaFromSite, remoteStateFromSite, pveMatchFromArena, hasUnsupportedRemoteSummons } from "./contracts/arena";
export type { RemoteArenaV1, RemoteArenaBuilding } from "./contracts/arena";
export { SEQUENTIAL_NET_PROTOCOL } from "./contracts/sequentialTransport";
export { battleRandom, nextBattleRandom, BATTLE_EXTENSION_CONTRACT } from "./contracts/battleExtension";
export type { BattleRandomState, BattleExtensionState, BattleEvent, BattleTransition } from "./contracts/battleExtension";
export type { CityMechaSite, CityMechaBuilding } from "./site";

// 存储 port（§6.3）：宿主适配器注入 SequentialDurableStore / CheckpointBackend。
export {
  CHECKPOINT_KEY, validRevision, validRaw, parseCheckpoint, parseStoredCheckpoint,
} from "./storage";
export type { Checkpoint, CheckpointBackend, StoredCheckpoint } from "./storage";

// GLB 预算数据（R4 定案：预览不带模型，GLB 为安装期按需资产）。
export {
  MIAMI_MECHA_PREVIEW_BUDGET_BYTES, MIAMI_MECHA_GLB_MANIFEST_V1, MIAMI_MECHA_GLB_TOTAL_BYTES, MIAMI_MECHA_ASSET_DECISION_V1,
} from "./assets";
export type { MechaGlbAssetV1 } from "./assets";

// ── 正式对局入口（manifest entries "mecha-run"）────────────────────────────
// RUN-04 W4-B：候选选择、点选指令、回合推进与演出的正式切片在 ./run。
export { mechaRun } from "./run";

// ── Sealed build 预览入口（manifest entries "mecha-preview"）─────────────────
// 战棋对局 UI 与宿主活动入口按 PR-08 接线（README 剩余接线项 5）。这里只提供
// 诚实的最小预览壳（miami-cinema 同款先例）：start 即收束，不冒充对局行为，
// 让 `npm run build` 的 sealed build 出口与 manifest 声明一致。
// finish 必须在 onStart 里调用：Host 在 prepare()（setup 运行期）处于
// preparing 状态，只接受 running/ready 的 finish。
export default defineGameV2({
  id: "miami.mecha",
  setup(context) {
    context.onStart(async () => {
      context.finish("success", "mecha_preview_shell: rules kernel shipped; interactive shell is PR-08 wiring");
    });
  },
});
