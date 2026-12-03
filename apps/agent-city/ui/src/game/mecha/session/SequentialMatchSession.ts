/** Re-export shim: the mecha rule kernel lives in @oh-agent/miami-mecha (SPEC PR-05).
 *  GR-04 equivalence is pinned by the package tests and the app mecha suite.
 *  Remote battle (R1) and host storage adapters stay in apps; nothing here adds behavior.
 */
export * from "@oh-agent/miami-mecha/session/SequentialMatchSession";
