import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { AgentState } from "../../shared/agent";
import type { SessionView } from "../../shared/workspace";
import type { AgentStateStore } from "../agent/model";

type PendingPrompt = NonNullable<SessionView["summary"]["pendingPrompt"]>;

/** Main owns delivery facts; this hook only applies recoverable editor drafts. */
export function useRecoveredPrompt({ current, agentStore, ready, submitting, restore }: {
  current: SessionView | null;
  agentStore: AgentStateStore;
  ready: boolean;
  submitting: boolean;
  restore(sessionId: string, pending: PendingPrompt): void;
}): AgentState["admission"] {
  const sessionId = current?.summary.id;
  const pending = current?.summary.pendingPrompt;
  const [busy, admission, lastRequestId, editorText] = useStore(
    agentStore,
    useShallow((state) => {
      const agent = sessionId ? state.agents[sessionId] : undefined;
      return [agent?.busy, agent?.admission, agent?.lastAdmissionRequestId, agent?.editorText] as const;
    }),
  );
  // A terminal Agent event can precede the workspace read that removes pending.
  // begin() clears editorText; only a confirmed unsent failure sets it again.
  // A different last request also means this workspace record has been overtaken.
  const handled = lastRequestId && (lastRequestId !== pending?.requestId || editorText === null);
  const recoverable = ready && !busy && !admission && !submitting && !handled ? pending : undefined;
  // Editor interaction bookkeeping is per session; visiting B must not reapply
  // A's original options over edits made after its draft was first restored.
  const restored = useRef(new Map<string, string>());
  useEffect(() => {
    if (!sessionId || !recoverable || restored.current.get(sessionId) === recoverable.requestId) return;
    restored.current.set(sessionId, recoverable.requestId);
    restore(sessionId, recoverable);
  }, [sessionId, recoverable, restore]);
  return recoverable ? {
    requestId: recoverable.requestId,
    revision: 0,
    reason: "recovered",
    waiting: false,
    text: recoverable.text,
    attachments: [...recoverable.attachments],
    folders: [...(recoverable.folders ?? [])],
  } : null;
}
