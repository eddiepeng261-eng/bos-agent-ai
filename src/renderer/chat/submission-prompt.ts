import type { Dispatch, SetStateAction } from "react";
import type { DesktopController } from "../useDesktop";
import type { ExecutionStrategy } from "../../shared/orchestration";
import type { FileAttachment, FolderAttachment } from "../../shared/attachments";
import type { InteractionMode } from "../../shared/agent";
import { extractMentionPaths } from "../../shared/mentions";

export type TrackedSubmission = {
  id: string;
  requestId?: string;
  text: string;
  attachments: FileAttachment[];
  /** Work-only local folder references restored with the same submission. */
  folders?: FolderAttachment[];
  runId: string | null;
  fromLength: number;
  afterEntryId?: string;
  /** False while a pre-send workspace refresh is resolving the transcript boundary. */
  historyReady?: boolean;
  replacedEntryId?: string;
  replacedEntryIds?: string[];
};

export function promptHistoryLength(
  sessionId: string,
  fallback: number,
  snapshot:
    | {
        current: { summary: { id: string }; branch: unknown[] } | null;
      }
    | null
    | undefined,
): number {
  return snapshot?.current?.summary.id === sessionId
    ? snapshot.current.branch.length
    : fallback;
}

/** A programmatic first prompt follows the composer transcript path. Keep its
 * user turn visible until durable session history catches up with live output. */
export async function sendOptimisticPrompt(input: {
  desktop: Pick<DesktopController, "updateDraft" | "agentAction">;
  setSubmissions: Dispatch<
    SetStateAction<Record<string, TrackedSubmission>>
  >;
  sessionId: string;
  text: string;
  mode?: InteractionMode;
  strategy?: ExecutionStrategy;
}): Promise<void> {
  const prompt = input.text.trim();
  if (!prompt) return;
  const requestId = crypto.randomUUID();
  input.setSubmissions((values) => ({
    ...values,
    [input.sessionId]: {
      id: input.sessionId,
      requestId,
      text: prompt,
      attachments: [],
      runId: null,
      fromLength: 0,
    },
  }));
  input.desktop.updateDraft(input.sessionId, "", { sync: true });
  try {
    const result = await input.desktop.agentAction({
      action: "prompt",
      requestId,
      sessionId: input.sessionId,
      text: prompt,
      mode: input.mode ?? "agent",
      strategy: input.strategy ?? "single",
      ...(extractMentionPaths(prompt).length
        ? { mentionPaths: extractMentionPaths(prompt) }
        : {}),
    });
    input.setSubmissions((values) => {
      const submission = values[input.sessionId];
      if (submission?.requestId !== requestId) return values;
      return {
        ...values,
        [input.sessionId]: { ...submission, runId: result.state.runId },
      };
    });
  } catch (error) {
    input.setSubmissions((values) => {
      if (values[input.sessionId]?.requestId !== requestId) return values;
      const next = { ...values };
      delete next[input.sessionId];
      return next;
    });
    input.desktop.updateDraft(input.sessionId, prompt, { sync: true });
    throw error;
  }
}
