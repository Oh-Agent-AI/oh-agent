/** PR-08 扑翼入口的可见状态：只有 enterVehiclePractice 明确成功才显示已进入。 */
export function ornithopterEntryMessage(ok: boolean, error: unknown): string {
  if (ok) return "已进入扑翼飞行原型（preset 驱动）。";
  return `无法进入扑翼飞行原型：${error instanceof Error ? error.message : typeof error === "string" ? error : "unknown"}`;
}
