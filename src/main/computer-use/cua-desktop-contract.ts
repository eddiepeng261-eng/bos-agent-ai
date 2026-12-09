import type { PreviewShowResult } from "./computer-preview-service";

/** The preview entry Main may open for the current owner, never for the model. */
export type DesktopPreviewHost = {
  show(
    sessionId: string,
    input: { targetRef: string; targetKind: "window" | "display"; label: string },
  ): PreviewShowResult;
  finish(sessionId: string): void;
};

/** Real run identity supplied by Main, never by the model. */
export type DesktopCallContext = {
  sessionId: string;
  runId: string;
  processGeneration: string;
  generation: number;
  actorKey: string;
  toolCallId: string;
  mode: "agent";
};

/** Main's approval-time verdict; the shape matches the native classification. */
export type CuaApprovalDecision = {
  kind: "allow" | "authorization" | "foreground" | "reject";
  appKey: null;
  appName: null;
  message: string;
  reasonCode?: "computer_busy";
};
