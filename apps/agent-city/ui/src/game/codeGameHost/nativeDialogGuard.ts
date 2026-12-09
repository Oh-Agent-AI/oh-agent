/**
 * F42（#73 最终评审）：源码守卫——找出原生阻塞对话框调用。
 *
 * 覆盖：
 * - window / globalThis / self / global 上的 confirm / alert / prompt（点号或 ["..."] 取值）
 * - 裸调用 confirm(...) / alert(...) / prompt(...)
 * 不误报：
 * - 注释
 * - 对象方法 / 函数声明：`confirm(x) {`、`async confirm(x): boolean {`、`function confirm(`
 * - 其它对象的同名方法：`store.confirm(`、`controller.prompt(`
 * - 标识符的一部分：`askConfirm(`、`onConfirm(`
 */

const DIALOG = "(confirm|alert|prompt)";
const GLOBAL = "(?:window|globalThis|self|global)";
const CALL = new RegExp(
  // 全局对象成员：window.confirm( / window["confirm"](
  `(?<![\\w$.])${GLOBAL}\\s*(?:\\.\\s*${DIALOG}|\\[\\s*["']${DIALOG}["']\\s*\\])\\s*\\(`
  // 裸调用：confirm(
  + `|(?<![\\w$.])${DIALOG}\\s*\\(`,
  "g",
);

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/[^\n]*/g, (m, p) => p + " ".repeat(m.length - p.length));
}

/** 从 `(` 开始找到配对的 `)`，返回其后的位置；找不到返回 -1。 */
function closingParen(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") { depth -= 1; if (depth === 0) return i + 1; }
  }
  return -1;
}

const TYPE_TAIL = /^\s*:\s*[\w$.<>\[\],\s|&?'"()]*?\s*(\{|;|,)/;

/** 判断裸匹配其实是方法/函数声明，而不是调用：
 *  - 前面有 function / get / set
 *  - 参数表后跟 `{`（方法体）
 *  - 参数表后跟 `: 返回类型` 再跟 `{`、`;`、`,`（带返回类型的方法/接口签名）
 *  注意：调用语句 `confirm("x");` 参数表后直接是 `;`，不算声明。 */
function isDeclaration(code: string, matchStart: number, afterOpenParen: number): boolean {
  const before = code.slice(Math.max(0, matchStart - 40), matchStart);
  if (/\b(function\s*\*?|get|set)\s*$/.test(before)) return true;
  const close = closingParen(code, afterOpenParen - 1);
  if (close < 0) return false;
  const after = code.slice(close, close + 200);
  return /^\s*\{/.test(after) || TYPE_TAIL.test(after);
}

export function findNativeDialogCalls(source: string): string[] {
  const code = stripComments(source);
  const hits: string[] = [];
  for (const match of code.matchAll(CALL)) {
    const start = match.index ?? 0;
    const open = start + match[0].length;
    const isGlobalMember = /^(?:window|globalThis|self|global)\b/.test(match[0]);
    if (!isGlobalMember && isDeclaration(code, start, open)) continue;
    const line = code.slice(0, start).split("\n").length;
    hits.push(`${line}:${match[0].trim()}`);
  }
  return hits;
}
