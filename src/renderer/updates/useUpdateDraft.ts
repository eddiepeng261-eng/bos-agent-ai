import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { UpdatePreparationFailure } from "../../shared/updates";
import {
  registerUpdateDraft,
  registerUpdateDraftIssue,
  restoreUpdateDraft,
} from "./recovery";

export function useUpdateDraft<T>(
  key: string,
  schema: z.ZodType<T>,
  fallback: T,
) {
  const state = useState<T>(() => restoreUpdateDraft(key, schema, fallback));
  const latest = useRef(state[0]);
  latest.current = state[0];
  useEffect(() => registerUpdateDraft(key, () => latest.current), [key]);
  return state;
}
type ComposerDraftState = {
  selecting: { readonly current: number };
  attachments: Record<string, readonly unknown[]>;
  folders?: Record<string, readonly unknown[]>;
  /** A composer key when known, or true while a submission has no key. */
  submission: () => string | true | undefined;
};

const sessionIdSchema = z.string().uuid();

export function useUpdateDraftIssue(composer: "work" | "chat", state: ComposerDraftState) {
  const latest = useRef(state);
  latest.current = state;
  useEffect(
    () =>
      registerUpdateDraftIssue(() => {
        const { selecting, attachments, folders, submission } = latest.current;
        if (selecting.current > 0)
          return { reason: "attachment_selection_in_progress", composer };
        const fileKey = Object.keys(attachments).find((key) => attachments[key]?.length);
        if (fileKey !== undefined)
          return composerFailure("unsent_attachment", composer, fileKey);
        const folderKey = folders && Object.keys(folders).find((key) => folders[key]?.length);
        if (folderKey !== undefined)
          return composerFailure("unsent_folder_reference", composer, folderKey);
        const sending = submission();
        return sending === undefined
          ? null
          : composerFailure("submission_in_progress", composer, sending === true ? undefined : sending);
      }),
    [composer],
  );
}

function composerFailure(
  reason: UpdatePreparationFailure["reason"],
  composer: "work" | "chat",
  key: string | undefined,
): UpdatePreparationFailure {
  if (key?.startsWith("draft:")) return { reason, composer, targetScope: "draft" };
  const sessionId = sessionIdSchema.safeParse(key);
  return sessionId.success
    ? { reason, composer, targetScope: "session", sessionId: sessionId.data }
    : { reason, composer };
}
