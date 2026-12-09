import type { HistoryEntry } from "../../shared/workspace";
import type { LocalResourceInput } from "./local-resource-sync";
import type { ResourcePart } from "./resource-journal";
import { sdkHistoryEntries, type SdkMessageView } from "./message-history";
import { ownsResourceMessage } from "./resource-message-identity";

type LocalSubmission = {
  input: LocalResourceInput;
  submission: string;
  parts: ResourcePart[];
  phase: "preparing" | "sending" | "complete" | "failed" | "unknown";
  createdAt?: number;
  updatedAt: number;
};

/** Project local send receipts, including failed attempts, into the existing
 * transcript. Private paths and SDK resource envelopes never leave Main. */
export function localResourceHistory(
  rows: readonly SdkMessageView[],
  submissions: readonly LocalSubmission[],
): HistoryEntry[] {
  let entries = sdkHistoryEntries(rows);
  for (const record of submissions) {
    const matches = rows.filter(row => {
      if (row.sender_id === "10000" || row.is_me !== 1) return false;
      return record.parts.some(part => ownsResourceMessage(row, record.submission, part));
    });
    const ids = new Set(matches.map(row => row.id));
    // Confirmed SDK history can be removed independently. Do not restore it
    // from a local send receipt, or revive removed parts of a submission.
    if (record.phase === "complete" && !record.parts.every(part => part.messageId && ids.has(part.messageId))) continue;
    const index = entries.findIndex(entry => ids.has(entry.id));
    const first = index >= 0 ? entries[index] : undefined;
    // The SDK card owns the message. Its matching local receipt can restore
    // private shortcut IDs without rewriting the text, reply or thread.
    if (record.input.reference && first) {
      if (first.text === record.input.text && record.input.referenceRanges)
        entries[index] = { ...first, referenceRanges: record.input.referenceRanges };
      continue;
    }
    // Reference inputs always write their manifest last; file parts own media,
    // not a message, so only the trailing part can anchor the card.
    const parent = record.parts[record.input.reference || record.input.text.trim() ? record.parts.length - 1 : 0].messageId;
    const entry: HistoryEntry = {
      id: parent ?? first?.id ?? `local-resource:${record.submission}`,
      parentId: null, kind: "user", text: record.input.text, label: record.input.text,
      submissionId: record.input.key,
      ...(record.input.referenceRanges ? { referenceRanges: record.input.referenceRanges } : {}),
      attachments: record.input.files.map(({id, name, size}) => ({id, name, size})),
      ...(record.input.folders?.length ? {folders: record.input.folders} : {}),
      ...(record.phase === "complete" ? {} : {resourceDelivery: record.phase}),
      timestamp: first?.timestamp || new Date(record.createdAt ?? record.updatedAt).toISOString(),
      depth: 0, canContinue: false,
    };
    entries = entries.filter(item => !ids.has(item.id));
    if (index >= 0) entries.splice(index, 0, entry);
    else {
      const next = entries.findIndex(item => Date.parse(item.timestamp) > Date.parse(entry.timestamp));
      entries.splice(next < 0 ? entries.length : next, 0, entry);
    }
  }
  return entries.map((entry, depth) => ({...entry, depth, parentId: entries[depth - 1]?.id ?? null}));
}
