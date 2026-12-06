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
  };
  return known[reason] ?? reason;
}
