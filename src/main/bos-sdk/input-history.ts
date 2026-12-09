import { isSdkTextMessageType } from "../../shared/sdk-message-type";
import {
  inputFilesPrefix,
  inputMessagePrefix,
  inputMessageV2Prefix,
  parseInputFiles,
  parseInputMessage,
  parseInputMessageV2,
} from "../../shared/sdk-input-message";
import type { FileAttachment, FolderAttachment } from "../../shared/attachments";
import type { SdkMessageView } from "./message-history";

function text(row: SdkMessageView): string {
  try {
    const content = typeof row.content === "string" ? JSON.parse(row.content) : row.content;
    return typeof content.text === "string" ? content.text : "";
  } catch { return ""; }
}

/** Both manifest versions normalize to the same display facts for the card. */
type NormalizedInput = {
  submission_id: string;
  text: string;
  files: FileAttachment[];
  folders: FolderAttachment[];
};

function normalize(raw: string): NormalizedInput | null {
  const v1 = parseInputMessage(raw);
  if (v1)
    return {submission_id: v1.submission_id, text: v1.text, files: v1.files, folders: []};
  const v2 = parseInputMessageV2(raw);
  if (!v2) return null;
  return {
    submission_id: v2.submission_id,
    text: v2.text,
    files: v2.items.flatMap(item =>
      item.kind === "file" ? [{id: item.id, name: item.name, size: item.size}] : []),
    // Folder items never carry a size or a path, so they cannot enter the
    // attachment/upload maps; they are display metadata for this message only.
    folders: v2.items.flatMap(item =>
      item.kind === "folder" ? [{id: item.id, kind: "folder" as const, name: item.name, access: item.access}] : []),
  };
}

/** Input envelopes are SDK history, not a second local message store. */
export function inputHistory(messages: readonly SdkMessageView[]) {
  const files = new Map<string, FileAttachment[]>();
  const folders = new Map<string, FolderAttachment[]>();
  const inputs = new Map<string, {row: SdkMessageView; value: NormalizedInput}>();
  const hidden = new Set<string>();
  const normalized = new Map<string, SdkMessageView>();
  for (const row of messages) {
    if (row.is_me !== 1 || row.sender_id === "10000" || !isSdkTextMessageType(row.message_type_id)) continue;
    const raw = text(row);
    if (raw.startsWith(inputFilesPrefix)) { hidden.add(row.id); continue; }
    if (!raw.startsWith(inputMessagePrefix) && !raw.startsWith(inputMessageV2Prefix)) continue;
    // Readability is decided by the manifest itself, not by the transport
    // decrypt flag: a row this PC wrote is stored as plaintext, so that flag
    // never reaches the value a received row uses. Gating on it dropped the
    // sender's own card while the answer it produced stayed visible.
    const value = normalize(raw);
    // An unreadable envelope is hidden rather than shown as raw protocol text.
    if (!value) {hidden.add(row.id); continue;}
    inputs.set(row.id, {row, value});
    if (value.files.length) files.set(row.id, value.files);
    if (value.folders.length) folders.set(row.id, value.folders);
    normalized.set(row.id, {...row, content: {text: value.text}});
  }
  // Native media may arrive before its encrypted association. Keep the existing card stable.
  for (const row of messages) {
    const input = inputs.get(String(row.reply_msg_id ?? ""));
    if (input && row.sender_id === input.row.sender_id && row.is_me === 1 &&
        String(row.thread_id ?? "0") === String(input.row.thread_id ?? "0") &&
        [1, 4, 5].includes(row.message_type_id ?? -1)) hidden.add(row.id);
    // The association record is parsed below, so an unreadable one is already
    // rejected there; the transport flag is not a second read gate.
    if (row.is_me !== 1 || !isSdkTextMessageType(row.message_type_id)) continue;
    const link = parseInputFiles(text(row));
    const target = link && inputs.get(link.parent_id);
    if (!link || !target || row.status !== 0 || target.row.status !== 0 ||
        target.value.submission_id !== link.submission_id || row.sender_id !== target.row.sender_id ||
        row.reply_msg_id !== link.parent_id ||
        String(row.thread_id ?? "0") !== String(target.row.thread_id ?? "0")) continue;
    // The PC reads its registered original path; it never needs the remote URL for this card.
    for (const file of link.files) {
      const media = messages.find(value => value.id === file.message_id);
      if (media?.sender_id === row.sender_id && media.is_me === 1 && media.status === 0 &&
          media.message_type_id === file.type && media.reply_msg_id === link.parent_id &&
          String(media.thread_id ?? "0") === String(target.row.thread_id ?? "0") &&
          target.value.files.some(value => value.id === file.id)) hidden.add(media.id);
    }
  }
  return {files, folders, rows: messages.filter(row => !hidden.has(row.id)).map(row => normalized.get(row.id) ?? row)};
}
