export type Tool = { id: string; commandId: string; label: string; kind: "button" | "select" | "search"; enabled: boolean; placement?: "primary" | "overflow"; value?: string; options?: Array<{ value: string; label: string }> };
export type Command = { version: number; instanceId: string; requestId: string; commandId: string; value?: string };
declare global { interface Window {
  __AV_PLUGIN_INSTANCE__?: string;
  __AV_CODE_PREVIEW_ID__?: string;
  __AV_RUN_ID__?: string;
  __AV_PLUGIN_LOCALE__?: "en" | "zh-Hans";
  __TAURI__?: { core?: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>; }; };
} }
// Browser preview uses the same DTOs over postMessage; never shares parent stores/DOM.
// Guard for Node test runners that import this module without a DOM (mecha-sequential-bundle).
const browserInstance = typeof window !== "undefined" && window.parent !== window && !window.__TAURI__?.core?.invoke
  ? new URL(location.href).searchParams.get("instanceId") : null;
if (browserInstance) window.__AV_PLUGIN_INSTANCE__ = browserInstance;
// Unspecified locale follows the system language; unsupported systems (ja, ko, …) fall back to English.
const systemLocale = (): "en" | "zh-Hans" =>
  typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh") ? "zh-Hans" : "en";
if (browserInstance) {
  const requested = new URL(location.href).searchParams.get("locale");
  window.__AV_PLUGIN_LOCALE__ = requested === "zh-Hans" || requested === "en" ? requested : systemLocale();
}
export const pluginLocale = () => window.__AV_PLUGIN_LOCALE__ ?? systemLocale();
export function observeLocale(callback: () => void) {
  window.addEventListener("__AV_PLUGIN_LOCALE_CHANGED__", callback);
  return () => window.removeEventListener("__AV_PLUGIN_LOCALE_CHANGED__", callback);
}
let sequence = 0;
const pending = new Map<string, { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: number }>();
if (browserInstance) window.addEventListener("message", (event) => {
  const message = event.data;
  if (event.source !== window.parent || event.origin !== location.origin
    || message?.channel !== "av-plugin-rpc" || message.version !== 1 || message.instanceId !== browserInstance) return;
  if (message.type === "response") {
    const request = pending.get(message.requestId);
    if (!request) return;
    pending.delete(message.requestId); window.clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error)); else request.resolve(message.result);
  } else if (message.type === "command") {
    window.dispatchEvent(new CustomEvent("__AV_PLUGIN_COMMAND__", { detail: message.command }));
  } else if (message.type === "invalidate") window.dispatchEvent(new Event("__AV_PLUGIN_INVALIDATED__"));
  else if (message.type === "suspend") window.dispatchEvent(new Event("__AV_PLUGIN_SUSPENDED__"));
  else if (message.type === "resume") window.dispatchEvent(new Event("__AV_PLUGIN_RESUMED__"));
  else if (message.type === "locale" && ["en", "zh-Hans"].includes(message.locale)) {
    window.__AV_PLUGIN_LOCALE__ = message.locale;
    window.dispatchEvent(new Event("__AV_PLUGIN_LOCALE_CHANGED__"));
  }
});
export const PLUGIN_REQUEST_ID_MAX_BYTES = 64;
export async function invokeHost<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  // 镜像宿主 validate_plugin_request 的上限（非空、≤64 字节）。放在传输分叉之前，内嵌、
  // Runner/Preview 改道与浏览器预览一视同仁：超限先在本地明确报错，而不是等宿主静默返回 invalid_request。
  if (command === "plugin_request") {
    const requestId = (args.request as { requestId?: unknown } | undefined)?.requestId;
    if (typeof requestId !== "string" || requestId.length === 0
      || new TextEncoder().encode(requestId).length > PLUGIN_REQUEST_ID_MAX_BYTES) {
      throw new Error("plugin_request_id_invalid");
    }
  }
  if (!browserInstance) {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) throw new Error("plugin_backend_unavailable");
    // 隔离正式 Runner 窗口（RUN-01）：一切调用改道到本模块的窄命令面，与
    // Preview 的改道互斥（一个窗口只注入一个身份）。
    if (window.__AV_RUN_ID__) {
      return invoke<T>("city_game_run_request", { request: { runId: window.__AV_RUN_ID__, command, args } });
    }
    if (window.__AV_CODE_PREVIEW_ID__) {
      return invoke<T>("code_game_preview_request", { request: { previewId: window.__AV_CODE_PREVIEW_ID__, command, args } });
    }
    return invoke<T>(command, args);
  }
  const requestId = `rpc-${++sequence}`;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => { pending.delete(requestId); reject(new Error("preview_request_timeout")); }, 10000);
    pending.set(requestId, { resolve: (value) => resolve(value as T), reject, timer });
    window.parent.postMessage({ channel: "av-plugin-rpc", version: 1, instanceId: browserInstance, type: "request", requestId, command, args }, location.origin);
  });
}

/**
 * Register opaque local calls declared by the trusted plugin descriptor.
 * Application adapters own method names, payload validation and business logic;
 * this helper only dispatches and returns bounded host responses.
 */
export function connectHostCalls(handlers: Record<string,
  (payload: Record<string, unknown>) => unknown | Promise<unknown>>) {
  if (!window.__AV_PLUGIN_INSTANCE__ || !window.__TAURI__?.core?.invoke) return () => {};
  const receive = (event: Event) => {
    const envelope = (event as CustomEvent).detail;
    const call = envelope?.payload?.call as Record<string, unknown> | undefined;
    if (envelope?.version !== 1 || envelope?.source !== "host" || envelope?.payload?.kind !== "plugin.call.request"
      || !call || typeof call !== "object" || Array.isArray(call)
      || typeof call.callId !== "string" || !/^pc_[a-f0-9]{32}$/.test(call.callId)
      || typeof call.method !== "string" || !/^[A-Za-z0-9:_.-]{1,96}$/.test(call.method)
      || !call.payload || typeof call.payload !== "object" || Array.isArray(call.payload)) return;
    const method = call.method;
    const payload = call.payload as Record<string, unknown>;
    const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
    const respond = (response: Record<string, unknown>) => invokeHost("plugin_request", { request: { version: 1, instanceId: window.__AV_PLUGIN_INSTANCE__,
        requestId: `plugin-call-${call.callId}`, method: "plugin.call.respond", payload: {
          callId: call.callId, response,
        } } });
    if (!handler) { void respond({ ok: false, error: { code: "plugin_call_method_unavailable" } }).catch(() => {}); return; }
    void Promise.resolve().then(() => handler(payload)).then(
      (result) => respond({ ok: true, result: result ?? null }),
      (reason: unknown) => {
        const code = reason instanceof Error && /^[a-z][a-z0-9_]{0,63}$/.test(reason.message) ? reason.message : "plugin_call_failed";
        return respond({ ok: false, error: { code } });
      },
    ).catch(() => {});
  };
  window.addEventListener("__AV_PLUGIN_EVENT__", receive);
  return () => window.removeEventListener("__AV_PLUGIN_EVENT__", receive);
}
let revision = 0;
export const embedded = () => !!window.__AV_PLUGIN_INSTANCE__;
export async function publish(type: string, payload: Record<string, unknown> = {}) {
  if (!embedded()) return;
  await invokeHost("plugin_message", { message: { version: 1, instanceId: window.__AV_PLUGIN_INSTANCE__, type, ...payload } });
}
export function publishToolbar(items: Tool[]) { void publish("toolbar.update", { revision: ++revision, items }).catch(() => {}); }
export function connect(handler: (command: Command) => void) {
  const receive = (event: Event) => {
    const command = (event as CustomEvent<Command>).detail;
    if (command?.version !== 1 || command.instanceId !== window.__AV_PLUGIN_INSTANCE__) return;
    let ok = true;
    try { handler(command); } catch { ok = false; }
    void publish("command.result", { requestId: command.requestId, ok }).catch(() => {});
  };
  window.addEventListener("__AV_PLUGIN_COMMAND__", receive);
  return () => window.removeEventListener("__AV_PLUGIN_COMMAND__", receive);
}
/** Tell the host a sync stretch is about to run so the 5s pulse is not a hang.
 * `budgetMs` is capped at 15s — the same boot-timeout ceiling. Await this before
 * the blocking work; a fire-and-forget publish can lose the race. */
export async function noteBusy(budgetMs = 8_000) {
  const busyMs = Math.max(1, Math.min(Math.floor(budgetMs), 15_000));
  await publish("heartbeat", { diagnostic: { busyMs } });
}
export function observeHealth(state?: () => Record<string, number | boolean>) {
  const reportError = (error: unknown) => {
    const value = error instanceof Error ? error : new Error(String(error));
    // Controlled error codes only: exception messages and stacks can carry
    // local paths and project content. The host's diagnostics log stores
    // bounded technical state, so only the conservatively validated error
    // identifier is reported; message/stack never leave the webview.
    void publish("runtime.error", { error: { name: value.name.slice(0, 120) } }).catch(() => {});
  };
  const fault = (event: Event) => {
    // Chromium reports a deferred ResizeObserver delivery as a window error.
    // It is a non-fatal layout diagnostic, not an uncaught plugin exception;
    // treating it as a crash would tear down otherwise healthy embedded views.
    if (event instanceof ErrorEvent && [
      "ResizeObserver loop completed with undelivered notifications.",
      "ResizeObserver loop limit exceeded",
    ].includes(event.message)) return;
    if (event instanceof ErrorEvent) reportError(event.error ?? event.message);
    else if (event instanceof PromiseRejectionEvent) reportError(event.reason);
    else reportError("Unhandled plugin runtime error");
  };
  let pulses = 0;
  const timer = window.setInterval(() => {
    void publish("heartbeat", ++pulses % 4 === 0 ? { diagnostic: {
      hidden: document.visibilityState === "hidden", focused: document.hasFocus(), ...state?.(),
    } } : {}).catch(() => {});
  }, 500);
  window.addEventListener("error", fault); window.addEventListener("unhandledrejection", fault);
  return () => { window.clearInterval(timer); window.removeEventListener("error", fault); window.removeEventListener("unhandledrejection", fault); };
}
