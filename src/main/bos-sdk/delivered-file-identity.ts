import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import type { HistoryEntry } from "../../shared/workspace";
import type { LocalRecord } from "./local-resource-sync";
import type { SdkMessageView } from "./message-history";
import { ownsResourceMessage } from "./resource-message-identity";

/** Enrich confirmed attachments from local frozen receipts, never from a filename match. */
export async function deliveredFileIdentity(
  entries: HistoryEntry[],
  records: readonly LocalRecord[],
  rows: readonly SdkMessageView[] = [],
): Promise<HistoryEntry[]> {
  const confirmedRows = new Map(
    rows
      .filter(row => row.sender_id === "10000" && row.is_me !== 1 && row.status === 0)
      .map(row => [row.id, row]),
  );
  return Promise.all(entries.map(async entry => {
    if (entry.kind !== "assistant" || !entry.sdkTurnId || !entry.sdkAttachments?.length) return entry;
    const sdkAttachments = await Promise.all(entry.sdkAttachments.map(async media => {
      const row = confirmedRows.get(media.messageId);
      const candidates = records.flatMap(record => {
        if (record.phase === "preparing" || record.input.sender !== "10000" ||
            !record.input.delivery || record.input.delivery.turn_id !== entry.sdkTurnId || record.input.replyTo !== entry.sdkReplyTo ||
            !(entry.sdkResponseId === record.input.delivery.response_id || entry.sdkResponseIds?.includes(record.input.delivery.response_id))) return [];
        const verifiedRow =
          row && (row.reply_msg_id ?? row.reply_message?.id) === record.input.replyTo
            ? row
            : undefined;
        const index = record.parts.findIndex(part =>
          record.phase === "complete"
            ? part.messageId === media.messageId
            : Boolean(
                verifiedRow &&
                  (part.messageId === media.messageId ||
                    (!part.messageId && (part.intent || part.clientId))) &&
                  ownsResourceMessage(verifiedRow, record.submission, part),
              ),
        );
        const file = record.input.files[index];
        // Video rows carry no file_size, so an absent SDK size is not a conflict;
        // a present one must still agree with the frozen receipt.
        return file?.sourcePath && (media.size === undefined || file.size === media.size) ? [file] : [];
      });
      if (candidates.length !== 1) return media;
      const file = candidates[0]!;
      try {
        let sha256 = file.sha256;
        if (!sha256) {
          const info = await stat(file.path);
          if (!info.isFile() || info.size !== file.size) return media;
          const hash = createHash("sha256");
          let count = 0;
          for await (const chunk of createReadStream(file.path)) {
            count += chunk.length;
            if (count > file.size) throw new Error("delivery_changed");
            hash.update(chunk);
          }
          if (count !== file.size) return media;
          sha256 = hash.digest("hex");
        }
        return {...media, deliveredFile: {path: file.sourcePath!, sha256}};
      } catch { return media; }
    }));
    return {...entry, sdkAttachments};
  }));
}
