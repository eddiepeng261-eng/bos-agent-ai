import type { DesktopController } from "../useDesktop";
import type { FileAttachment, FolderAttachment } from "../../shared/attachments";
import { draftKey } from "../../shared/workspace";

type WorkDraft = NonNullable<DesktopController["draft"]>;

export function restoreUnsentText(
  desktop: Pick<DesktopController, "getDraft" | "updateDraft">,
  key: string,
  text: string,
): void {
  const draft = desktop.getDraft(key);
  if (draft !== text)
    desktop.updateDraft(key, draft ? `${text}\n${draft}` : text, { sync: true, persist: true });
}

export function restoreUnsentItems<T extends { id: string }>(
  restored: readonly T[],
  current: readonly T[],
): T[] {
  return [...restored.filter(item => !current.some(value => value.id === item.id)), ...current];
}

/** Tracks the first run of a materialized Work draft. */
export type DraftRun = {
  sessionId: string;
  key: string;
  /** 未绑定草稿回滚时为 null。 */
  cwd: string | null;
  /** 命名项目草稿指向该项目；普通未绑定草稿为 null。 */
  projectId: string | null;
  unbound: boolean;
  attachments: FileAttachment[];
  /** Work-only local folder references; restored with the same draft. */
  folders: FolderAttachment[];
  /** 保留发送时选择的专家。 */
  expertId: string | null;
  draftIdentity: WorkDraft;
};

/** Main decides whether a session is still an empty draft before UI rollback. */
export async function recoverDraftRun(
  run: DraftRun,
  text: string,
  desktop: Pick<
    DesktopController,
    | "discardSession"
    | "updateDraft"
    | "exitDraft"
    | "resumeDraft"
    | "syncWorkspace"
  >,
  getActiveDraft: () => WorkDraft | null,
  updateAttachments: (key: string, attachments: FileAttachment[]) => void,
  updateFolders?: (key: string, folders: FolderAttachment[]) => void,
): Promise<void> {
  let discarded = false;
  try {
    await desktop.discardSession(run.sessionId);
    discarded = true;
  } catch {
    // A Feed or native history may already exist. Keep the session and unsent text.
  }
  const active = getActiveDraft();
  if (!discarded) {
    desktop.updateDraft(run.sessionId, text, { sync: true });
    updateAttachments(run.sessionId, run.attachments);
    updateFolders?.(run.sessionId, run.folders);
    if (active === run.draftIdentity) desktop.exitDraft();
    await desktop.syncWorkspace();
    return;
  }
  const newer = Boolean(active && active !== run.draftIdentity);
  const newerSameKey =
    newer &&
    active &&
    draftKey(active.cwd, active.projectId, active.unbound) === run.key;
  if (!newerSameKey) {
    desktop.updateDraft(run.key, text, { sync: true });
    updateAttachments(run.key, run.attachments);
    updateFolders?.(run.key, run.folders);
  }
  if (!newer)
    desktop.resumeDraft(run.cwd, run.projectId, run.expertId, run.unbound);
}
