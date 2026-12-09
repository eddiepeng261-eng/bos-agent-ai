import { parseDeliveryMessage } from "../../shared/sdk-delivery-message";
import type { HistoryEntry } from "../../shared/workspace";
import type { LocalRecord } from "./local-resource-sync";
import type { SdkMessageView } from "./message-history";
import { mergeDeliveryHistory, type DeliveryHistoryRow } from "./delivery-history";
import { ownsResourceMessage } from "./resource-message-identity";

/** Restore delivery association from scoped receipts, never restore missing SDK media. */
export function receiptDeliveryHistory(entries: HistoryEntry[], records: readonly LocalRecord[], rows: readonly SdkMessageView[]): HistoryEntry[] {
  const deliveries: DeliveryHistoryRow[] = [];
  // A receipt must not override a remote ownership claim, including conflicts
  // rejected by the normal projection. Only recover genuinely absent manifests.
  const claimed = new Set(rows.flatMap(row => {
    if (row.sender_id !== "10000") return [];
    try {
      const content = typeof row.content === "string" ? JSON.parse(row.content) : row.content;
      const parsed = typeof content.text === "string" ? parseDeliveryMessage(content.text) : null;
      return parsed?.files.map(file => file.message_id) ?? [];
    } catch { return []; }
  }));
  for (const receipt of records) {
    const {input} = receipt;
    if (receipt.phase === "preparing" || input.sender !== "10000" || !input.delivery || !input.replyTo) continue;
    const files = input.files.flatMap((_, index) => {
      const part = receipt.parts[index];
      if (!part || (!part.messageId && !part.intent && !part.clientId)) return [];
      const matches = rows.filter(row =>
        (!part.messageId || row.id === part.messageId) &&
        !claimed.has(row.id) &&
        row.sender_id === "10000" &&
        row.is_me !== 1 &&
        row.status === 0 &&
        (row.reply_msg_id ?? row.reply_message?.id) === input.replyTo &&
        ownsResourceMessage(row, receipt.submission, part));
      const row = matches.length === 1 ? matches[0] : undefined;
      const media = row && entries.find(entry => entry.id === row.id && entry.kind === "assistant")?.sdkMedia;
      return row && media ? [{message_id: row.id, type: media.type, thread: String(row.thread_id ?? "0")}] : [];
    });
    const threads = new Set(files.map(file => file.thread));
    if (!files.length || threads.size !== 1) continue;
    deliveries.push({parent: input.replyTo, thread: files[0]!.thread, record: {
      version: 1, delivery_id: receipt.submission, ...input.delivery,
      files: files.map(({message_id, type}) => ({message_id, type})),
    }});
  }
  return mergeDeliveryHistory(entries, deliveries, rows);
}
