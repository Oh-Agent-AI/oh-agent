/**
 * RUN-01 真机验收夹具（SPEC v1.1 P1-6）：真实玩法的非 preview V2 游戏——
 * 持续 fixed-update 计 tick、HUD 实时显示、读取一项世界数据（sites）、
 * 响应输入（thrust 缩放、confirm 结束）。只声明 Runner 实际提供的权限
 * （world.read / input.read / ui.hud），不含 storage.game。
 */
import { defineGameV2 } from "@oh-agent/city-game-sdk";

export default defineGameV2({
  id: "acceptance.run01-probe",
  setup(context) {
    let ticks = 0;
    let thrust = 0;
    let ended = false;
    // 世界读取：启动时读一次 sites，作为"游戏确实读到了宿主世界"的证据。
    const sites = context.world.listSites({ limit: 8 });

    context.onFixedUpdate((dtSeconds) => {
      if (ended) return;
      ticks += 1;
      const actions = context.input.actions();
      thrust = Math.min(1, Math.max(0, Number(actions.thrust ?? 0)));
      context.ui.setHud({
        title: "RUN-01 probe",
        ticks,
        seconds: Math.round(ticks * dtSeconds * 10) / 10,
        thrust,
        sites: sites.items.length,
        hint: "hold thrust to move; press confirm to finish",
      });
      // 主动退出：用户按 confirm（宿主输入白名单内的动作）后正常收束。
      if (actions.confirm === true) {
        ended = true;
        context.finish("success", `user_exit after ${ticks} ticks with ${sites.items.length} sites read`);
      }
    });
  },
});
