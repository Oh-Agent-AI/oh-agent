/**
 * 宿主拥有的语义动作表（RUN-02 W-F / SPEC §5.3 D-8）。
 *
 * 游戏不再读物理键码：宿主把键位、手柄轴与触摸控件映射成**玩法动作名**，
 * 游戏只问 "throttle" / "steer" / "pitch"。原始键码仍通过 `actions()` 可读，
 * 因此 Flight 的 legacy 映射（`flightInputFrom`）保持可用作兜底。
 *
 * 这张表是**宿主**的资产，不是某个游戏的实现细节：SDK 的默认表没有方向键转向，
 * 也没有 Flight 的 `thrust` 别名；宿主在此补齐现实里已经在用的键位。
 */
import type { SemanticActionMapV1 } from "@oh-agent/city-game-sdk";

/** 正式 Run 与 Preview 共用的语义动作表。 */
export const RUN_SEMANTIC_ACTION_MAP_V1: SemanticActionMapV1 = Object.freeze({
  /** 油门：W 加 / S 减，右扳机油门 + / 左扳机油门 −。 */
  throttle: {
    sources: [
      { key: "KeyW" },
      { key: "KeyS", sign: -1 },
      { key: "GamepadTriggerRight" },
      { key: "GamepadTriggerLeft", sign: -1 },
    ],
  },
  /** 转向：D 右 / A 左，方向键同样可用（Flight 的 legacy 键位），手柄 X 轴。 */
  steer: {
    sources: [
      { key: "KeyD" },
      { key: "KeyA", sign: -1 },
      { key: "ArrowRight" },
      { key: "ArrowLeft", sign: -1 },
      { key: "GamepadAxisX" },
    ],
  },
  /** 俯仰：上 / 下，手柄 Y 轴。 */
  pitch: {
    sources: [
      { key: "ArrowUp" },
      { key: "ArrowDown", sign: -1 },
      { key: "GamepadAxisY" },
    ],
  },
  /** 刹车：空格 / 手柄 A。 */
  brake: { buttons: ["Space", "GamepadButtonA"] },
  /** 复位：R / 手柄 B。 */
  reset: { buttons: ["KeyR", "GamepadButtonB"] },
});
