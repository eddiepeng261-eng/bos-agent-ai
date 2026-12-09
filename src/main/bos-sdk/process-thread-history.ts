import { parseProcessBatch } from "../../shared/sdk-process-batch";
import { parseProcessMessage } from "../../shared/sdk-process-message";
import { parseProcessPosition } from "../../shared/sdk-process-position";
import { parseResponseMessage } from "../../shared/sdk-response-message";
import { isSdkTextMessageType } from "../../shared/sdk-message-type";
import type { SdkMessageView } from "./message-history";
import { processThreadFeed } from "./process-threads";

export function processThreadText(row: SdkMessageView): string | undefined {
  if (row.sender_id !== "10000" || row.is_me === 1 || !isSdkTextMessageType(row.message_type_id)) return;
  try {
    const content = typeof row.content === "string" ? JSON.parse(row.content) : row.content;
    return typeof content?.text === "string" ? content.text : undefined;
  } catch { return; }
}

/** Main process protocol entries must never appear as child Agent cards, even if unreadable. */
export function isProcessThreadEntry(row: SdkMessageView): boolean {
  return (row.thread_begin === 2 || row.thread_begin === 1) && !!processThreadText(row)?.startsWith("BOSAGENT_PROCESS_");
}

// SDK DecryptStatus: NotRequired=0 (including pure local messages), Ready=1.
// Pending key/decryption failures and absent status do not establish readable content.
function readable(row: SdkMessageView): boolean {
  return row.decrypt_status === 0 || row.decrypt_status === 1;
}

/**
 * Read SDK-owned Thread rows for the verified root anchors in this window.
 * Copies use logical root positions solely for the existing timeline projector;
 * SDK rows, native read positions and persisted message identities stay untouched.
 */
export async function readProcessThreadHistory(
  root: string,
  rows: readonly SdkMessageView[],
  options: {
    resolve(thread: string): Promise<string>;
    scan(feed: string, assertActive: () => void): Promise<readonly SdkMessageView[]>;
    assertActive(): void;
  },
): Promise<readonly SdkMessageView[]> {
  const anchors = rows.filter(row => isProcessThreadEntry(row) ||
    (String(row.thread_id ?? "0") !== "0" && parseProcessMessage(processThreadText(row) ?? "")?.seq === 1));
  if (!anchors.length) return rows;
  const projected = new Map(rows.map(row => [row.id, row]));
  const threads = new Set<string>();
  let bytes = 0;
  for (const anchor of anchors) {
    options.assertActive();
    const record = parseProcessMessage(processThreadText(anchor)!);
    const parent = anchor.reply_msg_id ?? anchor.reply_message?.id;
    const thread = String(anchor.thread_id ?? "0");
    if (!readable(anchor) || !record || record.seq !== 1 || !parent || parent === "0" ||
      !/^[1-9]\d{0,63}$/.test(thread) || threads.has(thread))
      throw new Error("SDK process Thread anchor is invalid");
    threads.add(thread);
    const raw = await options.resolve(thread);
    options.assertActive();
    const detail = processThreadFeed.parse(JSON.parse(raw));
    if (detail.thread_id !== thread || detail.id === root) throw new Error("SDK process Thread identity mismatch");
    const comments = await options.scan(detail.id, options.assertActive);
    options.assertActive();
    const accepted: SdkMessageView[] = [];
    for (const comment of comments) {
      bytes += Buffer.byteLength(JSON.stringify(comment));
      if (bytes > 64 * 1024 * 1024 || projected.size + accepted.length >= 50000)
        throw new Error("SDK process Thread history exceeds the supported size");
      const text = processThreadText(comment);
      const process = text ? parseProcessMessage(text) ?? parseProcessPosition(text) : null;
      const batch = text ? parseProcessBatch(text) : null;
      const response = text ? parseResponseMessage(text) : null;
      const identity = process ?? batch ?? response;
      const runOwner = process ?? batch;
      if (!readable(comment) || String(comment.thread_id) !== thread ||
        (comment.reply_msg_id ?? comment.reply_message?.id) !== parent || !identity ||
        identity.turn_id !== record.turn_id || (runOwner && runOwner.run_ref !== record.run_ref))
        throw new Error("SDK process Thread contains unverified records");
      if (comment.id === anchor.id && text === processThreadText(anchor)) continue;
      if (projected.has(comment.id)) throw new Error("SDK process Thread message identity collision");
      accepted.push(comment);
    }
    const next = rows.find(row => row.position > anchor.position)?.position ?? anchor.position + 1;
    projected.set(anchor.id, {...anchor, thread_begin: 0, thread_id: "0"});
    for (const [index, comment] of accepted.entries()) projected.set(comment.id, {...comment,
      thread_id: "0", thread_begin: 0, position: anchor.position + (next - anchor.position) * (index + 1) / (accepted.length + 1)});
  }
  return [...projected.values()].sort((a, b) => a.position - b.position);
}
