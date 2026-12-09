/**
 * Host 原因码 → 展示文案（RUN-01 T-U6）：放在纯 ts 模块以便 node 测试直接
 * 覆盖。未知原因码原样展示，不猜测。
 */
export function launchBlockerText(reason: string | null): string {
  if (!reason) return "暂不可启动";
  const known: Record<string, string> = {
    creator_city_already_archived: "城市已归档",
    creator_city_not_found: "城市不存在",
    game_package_integrity_failed: "构建校验失败",
    game_entry_invalid: "清单不可用",
    game_entry_preview_only: "缺少正式入口",
    game_presentation_unsupported: "不支持此呈现方式",
    game_manifest_invalid: "清单不可用",
    city_game_incompatible: "城市缺少所需能力",
    creator_store_unavailable: "存储暂不可用",
    city_game_preset_not_found: "预置目录不可用",
    city_install_existing_game: "这座城市已安装此游戏",
    city_install_revision_conflict: "城市已更新，请刷新后重试",
    city_install_incompatible: "城市缺少所需能力",
    preview_approval_required: "此安装需要 Studio 确认",
    city_game_installation_not_found: "安装不存在或已停用",
    city_game_installation_changed: "安装已变更，请刷新后重试",
    game_run_not_found: "运行不存在",
    game_run_cancelled: "运行已结束",
    game_run_authorization_required: "未授权启动",
    game_launch_expired: "启动确认已过期",
    game_confirm_unavailable: "无法显示启动确认",
    game_activity_busy: "已有启动进行中",
  };
  return known[reason] ?? reason;
}


import type { CityGameCityRowV1, CityGamePresetRowV1 } from "./cityRuntimeCalls";

/** 预置行的安装目标（RUN-01b）：归档城市排除；已装此游戏的城市优先。 */
export function pickInstallTargets(row: CityGamePresetRowV1, cities: readonly CityGameCityRowV1[]): CityGameCityRowV1[] {
  const installedElsewhere = new Set(row.cities.filter((entry) => entry.status !== "uninstalled").map((entry) => entry.cityId));
  return cities.filter((city) => !city.archived)
    .sort((first, second) => Number(installedElsewhere.has(second.cityId)) - Number(installedElsewhere.has(first.cityId)));
}

export type LaunchEntryCandidateV1 = Readonly<{ id: string; presentation: readonly string[] }>;

/** 正式启动必须选到非 preview 入口。preview 壳能通过安装（清单还带正式入口），
 * 但它只立即收束、不是可玩闭环；悄悄回退到 preview 会把“启动了”冒充“玩到了”。
 * 没有正式入口时返回 null，由调用方报 game_entry_preview_only。 */
export function pickLaunchEntry<T extends LaunchEntryCandidateV1>(entries: readonly T[]): T | null {
  return entries.find((entry) => entry.presentation.includes("exclusive") && !/(^|[-_.])preview$/i.test(entry.id)) ?? null;
}

/**
 * F44：City 被 Studio 挂起/保留期间，货架后台轮询会被 Host 以
 * plugin_instance_mismatch / plugin_instance_unavailable 拒绝（预期流量，见
 * plugin_host.rs should_log_plugin_mismatch）。这类拒绝不是用户操作失败，
 * 不应变成货架上常驻的红字；下一次成功轮询自然恢复。
 */
export function isTransientShelfPollError(reason: unknown): boolean {
  const raw = reason instanceof Error ? reason.message : String(reason);
  return /^plugin_(instance_mismatch|instance_unavailable|view_unavailable|unresponsive)$/.test(raw.trim());
}
