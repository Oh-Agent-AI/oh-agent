/**
 * F44（#73 最终评审）：货架错误拆成两路。
 *
 * - actionError：只由用户操作（启动/停止/停用/卸载/安装）读写。
 * - pollError：只由后台轮询（install.list / preset.list / city.list）读写。
 * - 界面显示 visibleShelfError = actionError ?? pollError。
 *
 * 非瞬时的轮询错误不会覆盖用户操作错误（它只写 pollError）；轮询成功只清 pollError。
 * 即使两路文本相同，也不会互相清除。
 */
import { isTransientShelfPollError } from "./launchBlockers";

export type ShelfErrorState = Readonly<{ actionError: string | null; pollError: string | null }>;

export const EMPTY_SHELF_ERRORS: ShelfErrorState = { actionError: null, pollError: null };

const messageOf = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

/** 用户操作开始：清掉上一次操作的错误（轮询错误不动）。 */
export function clearShelfActionError(state: ShelfErrorState): ShelfErrorState {
  return state.actionError === null ? state : { ...state, actionError: null };
}

/** 用户操作失败。 */
export function setShelfActionError(state: ShelfErrorState, reason: unknown): ShelfErrorState {
  return { ...state, actionError: messageOf(reason) };
}

/** 轮询失败：瞬时的挂起期拒绝（City 被 Studio 挂起时的预期流量）不记录；其它只写 pollError。 */
export function recordShelfPollError(state: ShelfErrorState, reason: unknown): ShelfErrorState {
  if (isTransientShelfPollError(reason)) return state;
  return { ...state, pollError: messageOf(reason) };
}

/** 轮询成功：只清 pollError。 */
export function clearShelfPollError(state: ShelfErrorState): ShelfErrorState {
  return state.pollError === null ? state : { ...state, pollError: null };
}

export function visibleShelfError(state: ShelfErrorState): string | null {
  return state.actionError ?? state.pollError;
}
