import { randomUUID } from "node:crypto";
import type { ReplySyncAttempt, ReplySyncFailureReason, ReplySyncFailureStage, ReplySyncTerminalFields } from "../../shared/host-failure-diagnostics";
import { SdkTextReceiptError } from "./text-receipts";

export type SdkReplyWrite = { step: ReplySyncAttempt["step"]; result?: ReplySyncAttempt["result"] };
export type ReplySyncOwner = { runId?: string | null; generation?: number; turnId?: string; feedId?: string };
export type ReplySyncTerminalReporter = (sessionId: string, owner: ReplySyncOwner, outcome: ReplySyncTerminalFields["outcome"]) => void;

export function describeReplyWrite(write: SdkReplyWrite, started: number, error: unknown): ReplySyncAttempt {
  let result = write.result ?? "exception";
  try { if (!write.result && error instanceof SdkTextReceiptError) result = error.result; }
  catch { /* Exceptions with inaccessible properties still get a bounded result. */ }
  return { step: write.step, result, elapsedMs: Math.round(performance.now() - started) };
}

/** Main-only failure context. Raw exceptions are reduced by the diagnostics boundary. */
export type ReplySyncFailureContext = Readonly<ReplySyncOwner & {
  error?: unknown;
  stage?: ReplySyncFailureStage;
  operationId?: string;
  attempt?: ReplySyncAttempt;
  showNotice?: boolean;
}>;
export type ReplySyncFailureReporter = (
  sessionId: string,
  reason: ReplySyncFailureReason,
  context?: ReplySyncFailureContext,
) => void;

type FailureOwner = ReplySyncOwner & {
  delivery?: { failed: boolean; failures: Map<ReplySyncFailureReason, Set<string>> };
};

/** Keep late failures on their captured turn, not whichever turn is now selected. */
export function reportReplySyncFailure(
  report: ReplySyncFailureReporter,
  sessionId: string,
  owner: FailureOwner,
  reason: ReplySyncFailureReason,
  detail?: ReplySyncFailureContext,
): void {
  const previous = owner.delivery?.failures.get(reason);
  const key = [detail?.stage, detail?.attempt?.kind, detail?.attempt?.step, detail?.attempt?.result].join(":");
  if (previous?.has(key)) return;
  if (owner.delivery) {
    owner.delivery.failed = true;
    if (previous) previous.add(key);
    else owner.delivery.failures.set(reason, new Set([key]));
  }
  try {
    report(sessionId, reason, { ...detail, showNotice: previous === undefined,
      runId: owner.runId, generation: owner.generation, turnId: owner.turnId, feedId: owner.feedId });
  } catch { /* Diagnostics cannot interrupt execution. */ }
}

/** Finish accepted frames before sealing a retired reply; preserve its own failure identity. */
export async function retireReplySync(
  drain: () => Promise<void>, report: ReplySyncFailureReporter, sessionId: string,
  owner: FailureOwner & { retiring?: boolean; tail: Promise<void> }, finish: () => void,
): Promise<void> {
  const operationId = randomUUID();
  try { await drain(); }
  catch (error) { reportReplySyncFailure(report, sessionId, owner, "sync_setup", { stage: "drain", operationId, error }); }
  owner.retiring = false;
  finish();
  await owner.tail;
}
