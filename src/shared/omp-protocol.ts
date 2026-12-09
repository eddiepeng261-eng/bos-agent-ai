import type { AskAnswer } from "./ask";
export type OmpRpcCommand = { type: string; id?: string; [key: string]: unknown };
export type OmpExtensionUiResponse =
  | { type: "extension_ui_response"; id: string; answers: AskAnswer[] }
  | { type: "extension_ui_response"; id: string; data: Record<string, unknown> }
  | { type: "extension_ui_response"; id: string; confirmed: boolean }
  | { type: "extension_ui_response"; id: string; value: string }
  | { type: "extension_ui_response"; id: string; cancelled: true };
export type OmpServerFrame = Record<string, unknown> & { type: string };

export interface OmpReadyFrame extends OmpServerFrame {
  type: "ready";
  supportedProtocolVersions: number[];
  maxFrameBytes: number;
  maxReassembledFrameBytes: number;
}

export interface OmpResponseFrame extends OmpServerFrame {
  type: "response";
  id: string;
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export const OMP_RPC_FRAME_LIMIT_BYTES = 1024 * 1024;
export const OMP_RPC_REASSEMBLED_LIMIT_BYTES = 64 * 1024 * 1024;

/** OMP can discard the final empty assistant message and settle without a prompt error. */
export function ompEmptyReplyRetryExhausted(frame: OmpServerFrame): boolean {
  return frame.type === "auto_retry_end" && frame.success === false &&
    typeof frame.finalError === "string" &&
    /^Assistant returned (?:empty stop|an empty stop|no final output) after retry cap;/.test(frame.finalError);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
