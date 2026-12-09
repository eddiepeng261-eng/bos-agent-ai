import { validConversationReferenceRanges, type ConversationReferenceRanges } from "../../shared/composer-shortcuts";
import type { HistoryEntry } from "../../shared/workspace";
import { readPromptSubmissionMetadata } from "../attachment-store";

/** Source navigation may sync, but local shortcut IDs and read grants stay on PC. */
export function sdkReferenceRanges(ranges: ConversationReferenceRanges | undefined) {
  return ranges?.map(({ start, end, feedId }) => ({ start, end, ...(feedId ? { feedId } : {}) }));
}

export function restoreLocalShortcutMetadata(root: string, session: string, entries: HistoryEntry[]) {
  return Promise.all(entries.map(async entry => {
    if (!entry.referenceRanges || !entry.submissionId) return entry;
    const local = await readPromptSubmissionMetadata(root, session, entry.submissionId).catch(() => null);
    if (local?.text !== entry.text || !local.referenceRanges) return entry;
    return { ...entry, referenceRanges: local.referenceRanges };
  }));
}

/** The SDK text stays readable by clients that do not render conversation references. */
export function sdkInputPresentation(text: string, ext: unknown) {
  try {
    const value: unknown = typeof ext === "string" ? JSON.parse(ext) : ext;
    if (!value || typeof value !== "object") return {};
    const { bosagent_send_id: id, bosagent_reference_ranges: ranges } = value as Record<string, unknown>;
    const submissionId = typeof id === "string" && id.length > 0 && id.length <= 200 ? id : undefined;
    const referenceRanges = sdkReferenceRanges(validConversationReferenceRanges(text, ranges));
    return { ...(submissionId ? { submissionId } : {}), ...(referenceRanges ? { referenceRanges } : {}) };
  } catch {
    return {};
  }
}
