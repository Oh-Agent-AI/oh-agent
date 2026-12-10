import { defineGameV2 } from "@oh-agent/city-game-sdk";

export * from "./types";
export * from "./world";
export * from "./profilePort";
export * from "./FlightSimulation";
export * from "./FlightCollision";
export * from "./RaceCourse";
export * from "./RaceMission";
export { flightRun, flightInputFrom, flightInputFromActions } from "./run";
export * from "./trial";
export * from "./attitude";
export * from "./collision";
export * from "./units";

// ── Sealed build 预览入口（manifest entries "flight-preview"）────────────────
// 飞行会话 UI 相机壳与宿主活动入口按 PR-08 接线（README 剩余接线项）。这里只
// 提供诚实的最小预览壳（miami-cinema 同款先例）：start 即收束，不冒充飞行
// 行为，让 `npm run build` 的 sealed build 出口与 manifest 声明一致。
// finish 必须在 onStart 里调用：Host 在 prepare()（setup 运行期）处于
// preparing 状态，只接受 running/ready 的 finish。
export default defineGameV2({
  id: "miami.flight",
  setup(context) {
    context.onStart(async () => {
      context.finish("success", "flight_preview_shell: flight kernel shipped; interactive shell is PR-08 wiring");
    });
  },
});
