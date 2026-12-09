import { useEffect, useMemo, useRef } from "react";
import type { AgentStateView } from "../../shared/agent";
import type { RendererPhoneTurn } from "../../shared/phone-turn-diagnostics";
import type { SessionView } from "../../shared/workspace";
import type { ChatItem } from "./assistant-turns";
import { pendingUserList, type PendingUser } from "./tool-groups";

function findPhoneInput(branch: SessionView["branch"], requestId: string, generation: number) {
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index]!;
    if (entry.kind === "user" && (entry.submissionId === requestId || entry.runtimeGeneration === generation))
      return entry;
  }
}

/** The confirmed history replaces the preview of the same submission. */
export function sessionPendingPrompt(agent: AgentStateView, session?: SessionView | null): PendingUser | null {
  const prompt = agent.capacityPrompt ?? agent.remotePrompt;
  if (!prompt || !session || (!agent.capacityPrompt && !session.summary.sdkFeedId) || session.previewId || agent.sessionId !== session.summary.id ||
      agent.editorText !== null || agent.admission ||
      agent.deliveredUsers.some(user => user.queueId === prompt.requestId))
    return null;
  if (findPhoneInput(session.branch, prompt.requestId, agent.generation)) return null;
  return { ...prompt, attachments: [...prompt.attachments], folders: [...prompt.folders] };
}

export function workPendingPrompt(
  local: PendingUser | PendingUser[] | null,
  session: SessionView | null | undefined,
  agent: AgentStateView,
  historical: boolean,
) {
  const visiblePending = historical ? null : local ?? sessionPendingPrompt(agent, session);
  const pendingUsers = pendingUserList(visiblePending);
  const requestId = agent.capacityPrompt?.requestId ?? agent.remotePrompt?.requestId ?? agent.lastAdmissionRequestId;
  const pendingAfterRuntime = !historical && !!session?.summary.sdkFeedId && !agent.busy && (
    !!agent.admission || (["settled", "stopped", "failed"].includes(agent.status) &&
      pendingUsers.some(user => user.requestId !== requestId))
  );
  return { visiblePending, pendingAfterRuntime, pendingCount: pendingUsers.length };
}

/** Report the committed chat list and its mounted range using metadata only. */
export function usePhoneTurnReceipt(
  session: SessionView | null | undefined,
  agent: AgentStateView,
  items: readonly ChatItem[],
  range: { start: number; end: number },
  pending: PendingUser | PendingUser[] | null,
) {
  const requestId = agent.admission ? undefined : agent.remotePrompt?.requestId;
  const { generation, status, busy, deliveredUsers, turnParts } = agent;
  const sessionId = session?.summary.sdkFeedId && !session.previewId &&
    session.summary.id === agent.sessionId ? agent.sessionId : null;
  const branch = sessionId ? session?.branch : undefined;
  const user = useMemo(() => requestId && branch ? findPhoneInput(branch, requestId, generation) : undefined,
    [branch, requestId, generation]);
  const { start, end } = range;
  let responseId: string | undefined;
  if (requestId) {
    const first = Math.max(0, turnParts.length - 64);
    for (let index = turnParts.length - 1; index >= first; index--) {
      const part = turnParts[index]!;
      if (part.type === "text" && part.messageId) { responseId = part.messageId; break; }
    }
  }
  const last = useRef("");
  useEffect(() => {
    const report = window.bosagent?.diagnosticsPhoneTurn;
    if (!report || !sessionId || !requestId) return;
    const previews = pendingUserList(pending);
    const preview = previews.findIndex(item => item.requestId === requestId);
    const delivered = deliveredUsers.find(item => item.queueId === requestId);
    const keys = new Map<string, RendererPhoneTurn["inputSource"]>();
    if (user) keys.set(user.id, "history");
    if (delivered) keys.set(`delivered-user-${delivered.messageId}`, "delivered");
    if (preview >= 0) keys.set(previews.length === 1 ? "pending-user" : `pending-user-${preview}`, "preview");
    const first = Math.max(0, items.length - 128);
    let inputSource: RendererPhoneTurn["inputSource"] = first ? "unknown" : "missing";
    let inputIndex = -1, activityIndex = -1;
    for (let index = items.length - 1; index >= first; index--) {
      const item = items[index]!;
      if (activityIndex < 0 && item.type === "assistant" && (
        (busy && item.streaming) || (responseId && item.parts.some(part =>
          (part.type === "text" || part.type === "thinking") && part.messageId === responseId))
      )) activityIndex = index;
      if (inputIndex < 0 && item.type === "message" && item.kind === "user") {
        const source = keys.get(item.key);
        if (source) { inputSource = source; inputIndex = index; }
      }
      if (inputIndex >= 0 && ((!busy && !responseId) || activityIndex >= 0)) break;
    }
    const observation: RendererPhoneTurn = {
      stage: "renderer", sessionId, requestId, generation, status, inputSource,
      inputMounted: inputIndex >= start && inputIndex < end,
      activity: activityIndex < 0 ? (first && (busy || responseId) ? "unknown" : "none")
        : inputIndex < 0 ? (first ? "unknown" : "without_input")
        : activityIndex > inputIndex ? "after_input" : "before_input",
    };
    const signature = JSON.stringify(observation);
    if (last.current === signature) return;
    last.current = signature;
    report(observation);
  }, [sessionId, requestId, generation, status, busy, user, deliveredUsers, responseId, items, pending, start, end]);
}
