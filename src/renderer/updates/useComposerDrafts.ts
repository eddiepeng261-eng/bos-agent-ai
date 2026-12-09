import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  registerUpdateDraft,
  restoreUpdateDraft,
  scheduleUpdateDraftSave,
} from "./recovery";
import { useUpdateDraft } from "./useUpdateDraft";

// A new-work draft owns no session before its first send. A null cwd means
// no user folder; unbound never promotes cwd to a named project. expertId is
// editable only before the first send, then frozen into the session snapshot.
const workDraft = z
  .object({
    cwd: z.string().nullable(),
    projectId: z.string().nullable(),
    expertId: z.string().nullable(),
    unbound: z.boolean(),
  })
  .nullable();
const chatDraft = z
  .object({ id: z.string(), groupId: z.string().nullable() })
  .nullable();
export function useComposerDrafts() {
  const [draft, setDraft] = useUpdateDraft("work-context", workDraft, null);
  const [chat, setChatDraft] = useUpdateDraft("chat-context", chatDraft, null);
  const [workspaceMode, setWorkspaceMode] = useUpdateDraft(
    "mode",
    z.enum(["work", "chat"]),
    "work",
  );
  const [draftEpoch, setDraftEpoch] = useState(0);
  const [restoredText] = useState(() =>
    restoreUpdateDraft("text", z.record(z.string(), z.string()), {}),
  );
  // Keep per-keystroke edits outside React state; sync requests repaint editors.
  const drafts = useRef(restoredText);
  useEffect(() => registerUpdateDraft("text", () => drafts.current), []);
  function getDraft(sessionId: string) {
    return drafts.current[sessionId] ?? "";
  }
  function updateDraft(
    sessionId: string,
    text: string,
    options?: { sync?: boolean; persist?: boolean },
  ) {
    if (text) drafts.current[sessionId] = text;
    else delete drafts.current[sessionId];
    if (options?.sync) setDraftEpoch((value) => value + 1);
    if (options?.persist) scheduleUpdateDraftSave();
  }
  return {
    draft,
    setDraft,
    chatDraft: chat,
    setChatDraft,
    workspaceMode,
    setWorkspaceMode,
    draftEpoch,
    setDraftEpoch,
    drafts,
    getDraft,
    updateDraft,
  };
}
