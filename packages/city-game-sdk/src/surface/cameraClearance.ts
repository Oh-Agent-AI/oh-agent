/** Chase-camera clearance contract (PR-07, SPEC §6.1/§6.2 first slice): the single
 * source previously lived in the engine's `gamePort.ts`; the driving game package
 * and the engine now read the same bytes from here. Types only — the sweep
 * implementation stays an injected trusted-host query (`CameraClearanceQuery`). */

/** 追逐相机的净空查询与安全判定（原 engine/gamePort 契约，宿主与游戏共用）。 */
export type CameraClearanceResult = Readonly<{ status: "clear" }>
  | Readonly<{ status: "blocked"; safeFraction: number }>
  | Readonly<{ status: "unresolved" }>;
export type CameraClearanceQuery = (from: Readonly<{ x: number; y: number; z: number }>,
  to: Readonly<{ x: number; y: number; z: number }>, radius: number) => CameraClearanceResult;
/** "held"：本帧无可认证相机位（瞬态遮挡/查询未决），保持上一认证位并下一帧重试；
 *  只有 "unresolved"（世界/token 失效，由宿主层判定）才会触发会话暂停。 */
export type ChaseCameraSafety = "clear" | "shrunk" | "held" | "unresolved";
