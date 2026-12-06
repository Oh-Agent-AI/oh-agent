import { defineGameV2 } from "@oh-agent/city-game-sdk";
import { MIAMI_CINEMA_CONTENT_V1 } from "./content.ts";

/**
 * Miami Cinema（迁移 SPEC PR-04 第一刀）：切镜计划数据与文案的内容载体。
 *
 * 本刀只接 HUD 通道（§6.4「overlay 经 HUD 通道呈现」的第一段证据）：setup 时把
 * 打包的电影节奏与字卡文案经 `ui.setHud` 发布一次，并在 onStart（Host 进入
 * running 之后）正常收束。真实相机 path
 * （`scene.camera mode:"path"`，PR-02 SDK 扩展）与城市数据（飞行时长、城区字卡）
 * 尚未接入——那是宿主把本包作为 sealed build 驱动时的接线项，不在本刀冒充。
 * finish 不能在 setup 里调用：Host 的 prepare() 期间状态是 preparing，
 * finish() 只接受 running/ready。
 */
export default defineGameV2({
  id: "miami.cinema",
  setup(context) {
    context.ui.setHud({
      game: "miami.cinema",
      contentId: MIAMI_CINEMA_CONTENT_V1.contentId,
      dayNightHours: { ...MIAMI_CINEMA_CONTENT_V1.dayNightHours },
      cardRhythm: { ...MIAMI_CINEMA_CONTENT_V1.cardRhythm },
      copy: MIAMI_CINEMA_CONTENT_V1.copy,
    });
    context.onStart(async () => {
      context.finish("success", "content_preview_complete");
    });
  },
});
