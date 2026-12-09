import { replyErrorsZh } from "../../shared/locales/reply-errors";
import type { WorkspaceCommand } from "../../shared/workspace";
import type { AgentState } from "../../shared/agent";
import type { SdkConversationList } from "../../shared/sdk-conversations";
import type { SdkConversations } from "../bos-sdk/conversations";
import type { OmpDataPaths } from "./data-paths";
import type { OmpSessionRecord } from "./session-index";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import { diagnosticsSessionReference } from "../diagnostics/omp-adapter";
import { SdkHistoryWindowExpiredError } from "../bos-sdk/conversation-window";
import {
  branchTo,
  readOmpProductHistory,
  readOmpProductHistorySummary,
  type OmpProductHistory,
  type OmpProductHistorySummary,
} from "./history-store";

export function missingSdkSelection(
  records: readonly OmpSessionRecord[],
  selected: string | null,
  directory?: SdkConversationList,
): boolean {
  const record = records.find((record) => record.sessionId === selected);
  return (
    !!record?.sdkConversation &&
    (directory?.unavailableFeedIds?.includes(record.sdkConversation.feedId) ||
      (directory?.status === "ready" &&
        directory.complete !== false &&
        !directory.items.some((item) => item.runtimeSessionId === selected)))
  );
}

const reportedHistoryFailures = new Set<string>();

/**
 * An unreadable journal is a fact about the session, not an empty one. Report
 * it once per session so "why does this session have no messages" stays
 * answerable from an evidence bundle instead of a silently empty summary.
 */
export function reportHistoryFailure(
  diagnostics: Partial<Pick<HostDiagnosticsAdapter, "recordProvenanceGap">> | undefined,
  sessionId: string,
  error: unknown,
): void {
  if (!diagnostics || reportedHistoryFailures.has(sessionId)) return;
  if (reportedHistoryFailures.size >= 512) reportedHistoryFailures.clear();
  reportedHistoryFailures.add(sessionId);
  const message = error instanceof Error ? error.message : String(error);
  const reason = /too large|too many/i.test(message) ? "limit" : "invalid";
  try {
    diagnostics.recordProvenanceGap?.(
      { sessionId: diagnosticsSessionReference(sessionId) },
      { boundary: "message", reason, count: 1 },
    );
  } catch {
    /* Diagnostic observers cannot replace the projection result. */
  }
}

function summarizeOmpProductHistory(
  history: OmpProductHistory,
): OmpProductHistorySummary {
  const lastMessageAt =
    history.tree
      .filter((entry) => entry.kind === "user" || entry.kind === "assistant")
      .map((entry) => entry.timestamp)
      .filter((timestamp) => Number.isFinite(Date.parse(timestamp)))
      .sort()
      .at(-1) ?? null;
  return {
    messageCount: history.messageCount,
    firstMessage: history.firstMessage,
    lastMessageAt,
  };
}

type HistoryResult = {
  history: OmpProductHistory | null;
  summary: OmpProductHistorySummary;
  unavailable: boolean;
  sdkRunResult?: import("../../shared/sdk-runtime-result").SdkRuntimeResult;
  sdkHistoryBefore?: string;
  sdkHistoryScope?: string;
  sdkReadWindow?: import("../../shared/sdk-message-read").SdkReadWindow;
  sdkTimelineRevision?: number;
};

export type WorkspaceRuntime = Pick<AgentState, "runId" | "turnParts"> &
  Partial<Pick<AgentState, "admission" | "remotePrompt" | "generation" | "error">>;

export function readWorkspaceHistories(input: {
  records: readonly OmpSessionRecord[];
  currentSessionId: string | null;
  command: WorkspaceCommand;
  paths: OmpDataPaths;
  conversations?: SdkConversations;
  runtime?(sessionId: string): WorkspaceRuntime | undefined;
  phoneDiagnostics?: Pick<HostDiagnosticsAdapter, "recordPhoneTurn">["recordPhoneTurn"];
  indexDiagnostics(sessionId: string, history: OmpProductHistory): void;
  historyFailure(sessionId: string, error: unknown): void;
}): Promise<HistoryResult[]> {
  const selected = input.records.find(record => record.sessionId === input.currentSessionId && !record.archivedAt);
  const {command} = input;
  if (command.action === "sdkHistoryBefore" &&
      (!selected?.sdkConversation || selected.sessionId !== command.sessionId))
    throw new Error("SDK history is no longer selected");
  if (!selected?.sdkConversation || (command.action === "open" && command.sessionId === selected.sessionId))
    input.conversations?.resetHistory();
  return Promise.all(input.records.map(record => readWorkspaceHistory({
    ...input, record, runtime: input.runtime?.(record.sessionId),
    before: command.action === "sdkHistoryBefore" && command.sessionId === record.sessionId ? command.cursor : undefined,
    indexDiagnostics: history => input.indexDiagnostics(record.sessionId, history),
    historyFailure: error => input.historyFailure(record.sessionId, error),
  })));
}

export function workspaceHistoryView<Summary>(
  summary: Summary | undefined,
  result: HistoryResult | undefined,
  previewId: string | null,
) {
  const history = result?.history;
  if (!summary || !history) return null;
  return {
    summary, previewId, leafId: history.leafId, sdkRunResult: result.sdkRunResult,
    branch: previewId ? branchTo(history.tree, previewId) : history.branch,
    tree: history.tree, sdkReadWindow: result.sdkReadWindow, sdkHistoryBefore: result.sdkHistoryBefore,
    sdkHistoryScope: result.sdkHistoryScope, sdkTimelineRevision: result.sdkTimelineRevision,
  };
}

/** Membership is resolved before reading, and SDK failures never fall back to OMP history. */
async function readWorkspaceHistory(input: {
  record: OmpSessionRecord;
  currentSessionId: string | null;
  paths: OmpDataPaths;
  conversations?: SdkConversations;
  runtime?: WorkspaceRuntime;
  phoneDiagnostics?: Pick<HostDiagnosticsAdapter, "recordPhoneTurn">["recordPhoneTurn"];
  before?: string;
  indexDiagnostics(history: OmpProductHistory): void;
  /** An unreadable journal must not degrade silently into an empty summary. */
  historyFailure?(error: unknown): void;
}): Promise<HistoryResult> {
  const { record, paths } = input;
  const isCurrent =
    record.sessionId === input.currentSessionId && !record.archivedAt;
  const requestId = input.runtime?.admission ? undefined : input.runtime?.remotePrompt?.requestId;
  const generation = input.runtime?.generation;
  const phone = isCurrent && requestId && generation !== undefined && input.phoneDiagnostics
    ? { sessionId: record.sessionId, requestId, generation } : undefined;
  const report = (fields: Parameters<HostDiagnosticsAdapter["recordPhoneTurn"]>[1], inputId?: string) => {
    try { if (phone) input.phoneDiagnostics?.(phone, fields, inputId); } catch { /* Observation only. */ }
  };
  try {
    if (record.sdkConversation) {
      if (!input.conversations)
        throw new Error("SDK conversation history is unavailable");
      const result = await input.conversations.history(
        record,
        isCurrent,
        input.runtime?.runId,
        input.runtime?.turnParts,
        input.before,
        input.before === undefined && input.runtime?.error === replyErrorsZh.concurrent_session_limit,
      );
      if (phone && "phoneInput" in result && result.phoneInput) {
        const readback = result.phoneInput(phone.requestId);
        const user = result.history.branch.find(row => row.kind === "user" &&
          (row.submissionId === phone.requestId || row.id === readback?.id));
        const parent = result.history.branch.find(row => row.sdkActiveReplyParent);
        report({ stage: "workspace",
          sdkWindow: !readback ? "unknown" : readback.present ? "present" : "absent",
          projected: user ? "present" : "absent",
          activeParent: parent ? parent === user ? "input" : "other" : "none",
        }, readback?.id ?? user?.id);
      }
      return result;
    }
    if (!isCurrent)
      return {
        history: null,
        summary: await readOmpProductHistorySummary(
          paths.sessionRoot,
          record.sessionId,
          paths.hostAttachmentDirectory,
        ),
        unavailable: false,
      };
    const history = await readOmpProductHistory(
      paths.sessionRoot,
      record.sessionId,
      paths.hostAttachmentDirectory,
    );
    input.indexDiagnostics(history);
    return {
      history,
      summary: summarizeOmpProductHistory(history),
      unavailable: false,
    };
  } catch (error) {
    if (error instanceof SdkHistoryWindowExpiredError) {
      if (input.before !== undefined) throw error;
      return {
        history: null,
        summary: { messageCount: 0, firstMessage: "", lastMessageAt: null },
        unavailable: false,
      };
    }
    if (phone) report({
      stage: "workspace", sdkWindow: "unknown", projected: "unavailable", activeParent: "none",
    });
    input.historyFailure?.(error);
    if (input.before !== undefined) throw error;
    return {
      history: isCurrent
        ? {
            leafId: null,
            tree: [],
            branch: [],
            messageCount: 0,
            firstMessage: "",
          }
        : null,
      summary: { messageCount: 0, firstMessage: "", lastMessageAt: null },
      unavailable: true,
    };
  }
}
