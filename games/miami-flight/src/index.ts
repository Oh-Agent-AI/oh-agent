import { defineGameV2 } from "@oh-agent/city-game-sdk";

export * from "./types";
export * from "./world";
export * from "./profilePort";
export * from "./FlightSimulation";
export * from "./FlightCollision";
export * from "./RaceCourse";
export * from "./RaceMission";

// ── Sealed build 预览入口（manifest entries "flight-preview"）────────────────
// 飞行会话 UI 相机壳与宿主活动入口按 PR-08 接线（README 剩余接线项）。这里只
// 提供诚实的最小预览壳（miami-cinema 同款先例）：setup 即收束，不冒充飞行
// 行为，让 `npm run build` 的 sealed build 出口与 manifest 声明一致。
export default defineGameV2({
  id: "miami.flight",
  setup(context) {
    context.finish("success", "flight_preview_shell: flight kernel shipped; interactive shell is PR-08 wiring");
  },
});
