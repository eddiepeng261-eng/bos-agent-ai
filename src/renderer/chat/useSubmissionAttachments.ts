import { useRef, useState } from "react";
import { toast } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { DesktopController } from "../useDesktop";
import { MAX_ATTACHMENTS, isFolderItem, type FileAttachment, type FolderAttachment } from "../../shared/attachments";
import { draftKey } from "../../shared/workspace";
import { reportAttachmentSelectionError } from "./attachment-feedback";

/** Own the composer's keyed file/folder drafts and attachment selection lifecycle. */
export function useSubmissionAttachments(
  desktop: Pick<DesktopController, "draft" | "create" | "chooseAttachments" | "dropItems" | "pasteAttachments" | "failure">,
  activeKey: string,
  sessionId: string | undefined,
) {
  const { t } = useTranslation();
  const { draft } = desktop;
  const [attachmentDrafts, setAttachmentDrafts] = useState<
    Record<string, FileAttachment[]>
  >({});
  // Folder references are Work-only local metadata; they share the draft key
  // namespace with files but never enter the upload or attachment pipeline.
  const [folderDrafts, setFolderDrafts] = useState<
    Record<string, FolderAttachment[]>
  >({});
  const selecting = useRef(0);
  const attachments = activeKey ? (attachmentDrafts[activeKey] ?? []) : [];
  const folders = activeKey ? (folderDrafts[activeKey] ?? []) : [];
  const updateAttachments = (key: string, next: FileAttachment[]) =>
    setAttachmentDrafts((values) => ({ ...values, [key]: next }));
  const updateFolders = (key: string, next: FolderAttachment[]) =>
    setFolderDrafts((values) => ({ ...values, [key]: next }));
  /** Resolve the attachment target key: the active draft key while composing
   * a draft, otherwise the current session — creating one from the default
   * folder when the composer has no conversation yet. */
  const attachmentTargetKey = async (): Promise<string | null> => {
    if (draft) return draftKey(draft.cwd, draft.projectId, draft.unbound);
    return sessionId ?? (await desktop.create())?.current?.summary.id ?? null;
  };
  const addAttachments = async () => {
    if (attachments.length + folders.length >= MAX_ATTACHMENTS) return;
    selecting.current++;
    try {
      const key = await attachmentTargetKey();
      if (!key) return;
      const currentAttachments = attachmentDrafts[key] ?? [];
      const room =
        MAX_ATTACHMENTS - currentAttachments.length - (folderDrafts[key]?.length ?? 0);
      if (room <= 0) return;
      const selected = await desktop.chooseAttachments(room);
      if (!selected.length) return;
      updateAttachments(key, [...currentAttachments, ...selected]);
    } catch (error) {
      reportAttachmentSelectionError(error, t, toast.info, desktop.failure);
    } finally { selecting.current--; }
  };
  const registerFiles = async (
    files: File[],
    send: (list: File[], limit: number) => Promise<FileAttachment[]>,
    emptyMessage: string,
  ) => {
    if (!files.length) return;
    selecting.current++;
    try {
      const key = await attachmentTargetKey();
      if (!key) return;
      const currentAttachments = attachmentDrafts[key] ?? [];
      const room =
        MAX_ATTACHMENTS - currentAttachments.length - (folderDrafts[key]?.length ?? 0);
      if (files.length > room) {
        toast.info(t("main.maxFilesPerPick", {count: MAX_ATTACHMENTS}));
        return;
      }
      const selected = await send(files, room);
      if (!selected.length) throw new Error(emptyMessage);
      updateAttachments(key, [...currentAttachments, ...selected]);
    } catch (error) {
      reportAttachmentSelectionError(error, t, toast.info, desktop.failure);
    } finally { selecting.current--; }
  };
  const addDroppedAttachments = async (files: File[]) => {
    if (!files.length) return;
    const key = await attachmentTargetKey();
    if (!key) return;
    const currentAttachments = attachmentDrafts[key] ?? [];
    const currentFolders = folderDrafts[key] ?? [];
    const remaining =
      MAX_ATTACHMENTS - currentAttachments.length - currentFolders.length;
    if (files.length > remaining) {
      toast.info(t("main.maxFilesPerPick", {count: MAX_ATTACHMENTS}));
      return;
    }
    selecting.current++;
    try {
      const result = await desktop.dropItems(
        files,
        remaining,
        undefined,
        currentFolders.map((folder) => folder.id),
      );
      if (!result.ok) {
        toast.info(result.error);
        return;
      }
      const added = result.items;
      if (!added.length) throw new Error(t("chat.composer.dropNoFiles"));
      // Main classifies every path; the renderer only splits the result back
      // into the two display collections.
      updateAttachments(key, [
        ...currentAttachments,
        ...added.filter((item): item is FileAttachment => !isFolderItem(item)),
      ]);
      updateFolders(key, [
        ...currentFolders,
        ...added.filter((item): item is FolderAttachment => isFolderItem(item)),
      ]);
    } catch (error) {
      reportAttachmentSelectionError(error, t, toast.info, desktop.failure);
    } finally {
      selecting.current--;
    }
  };
  const addPastedAttachments = (files: File[]) =>
    registerFiles(
      files,
      (list, limit) => desktop.pasteAttachments(list, limit),
      t("chat.composer.clipboardNoImage"),
    );
  const removeAttachment = (id: string) => {
    if (!activeKey) return;
    if (folders.some((folder) => folder.id === id)) {
      updateFolders(
        activeKey,
        folders.filter((folder) => folder.id !== id),
      );
      return;
    }
    updateAttachments(
      activeKey,
      attachments.filter((item) => item.id !== id),
    );
  };
  return {
    attachmentDrafts, setAttachmentDrafts, folderDrafts, setFolderDrafts,
    selecting, attachments, folders, updateAttachments, updateFolders,
    addAttachments, addDroppedAttachments, addPastedAttachments, removeAttachment,
  };
}
