import { randomUUID } from "node:crypto";
import type { ReplySyncAttempt, ReplySyncTerminalFields } from "../../shared/host-failure-diagnostics";
import type { SdkResponseMessage } from "../../shared/sdk-response-message";
import type { SdkProcessSync } from "./process-sync";
import { describeReplyWrite, type ReplySyncFailureContext, type SdkReplyWrite } from "./reply-sync-diagnostics";
import type { SdkStreamBatcher } from "./stream-batcher";
import type { TerminalReplyNotice } from "./terminal-reply-notice";

type ReplyTarget = { feedId: string; parent: Promise<string> };
type ReplyKind = "response" | "final" | "terminal_notice" | "activity";

export async function offerSdkReply(input: {
  streams: SdkStreamBatcher;
  target: ReplyTarget;
  text: string;
  ext?: Readonly<Record<string, unknown>>;
  kind: ReplyKind;
  assertActive?(): void;
  activity?: { id: string; index: number; valid(): boolean };
  failure(detail: ReplySyncFailureContext): void;
}): Promise<boolean> {
  const { streams, target, text, ext, activity } = input;
  const operationId = activity?.id ?? randomUUID(), started = performance.now();
  const stage = activity ? "activity_send" : "reply_send";
  const write: SdkReplyWrite = { step: "parent_receipt" };
  try {
    const parentMessageId = await target.parent;
    if (activity && (!activity.valid() || !parentMessageId)) return false;
    if (parentMessageId) write.step = activity ? "activity_send" : "stream_write";
    else write.result = "receipt_unavailable";
    await streams.writeTerminal({ streamId: operationId, feedId: target.feedId, parentMessageId,
      assertActive: input.assertActive }, text, ext, write);
    return true;
  } catch (error) {
    const attempt: ReplySyncAttempt = { ...describeReplyWrite(write, started, error), kind: input.kind,
      recordBytes: Buffer.byteLength(text), ...(activity ? { recordIndex: activity.index } : {}) };
    input.failure({ stage, operationId, error, attempt });
    return false;
  }
}

/** Each offer is independent. SDK acceptance describes the PC SDK boundary. */
export async function deliverAssistantReply(input: {
  streams: SdkStreamBatcher;
  target: ReplyTarget;
  responses: readonly SdkResponseMessage[];
  final?: SdkResponseMessage;
  notice?: TerminalReplyNotice;
  process?: SdkProcessSync;
  failure(detail: ReplySyncFailureContext): void;
}): Promise<ReplySyncTerminalFields["outcome"]> {
  const { streams, target, responses, final, notice, failure } = input;
  // Wait only for the root process anchor so the final answer is never blocked
  // behind a multi-minute detail-thread backlog.
  await input.process?.waitForAnchor();
  const offer = (text: string, ext: Readonly<Record<string, unknown>>, kind: ReplyKind) =>
    offerSdkReply({ streams, target, failure, text, ext, kind });
  for (const response of responses) {
    const { text, batch_index: _batch, ...metadata } = response;
    await offer(text, { bosagent_response: metadata }, "response");
  }
  let outcome: ReplySyncTerminalFields["outcome"] = "not_attempted";
  if (final) {
    const { text, batch_index: _batch, ...metadata } = final;
    outcome = await offer(text, { bosagent_response: metadata }, "final") ? "sdk_accepted" : "send_failed";
  }
  if (notice) await offer(notice.text, notice.ext, "terminal_notice");
  return outcome;
}
