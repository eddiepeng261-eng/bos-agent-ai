import type { HistoryEntry } from "../../shared/workspace";
import {
  scheduledReportPrompt,
  scheduledRunReportRanges,
  withoutScheduledReportRanges,
  type ScheduledReportFormat,
} from "../scheduled-run-report";

/** Saved SDK history can predate clean output. Only the reply to a preserved
 * scheduler prompt is eligible for compatibility filtering. */
export function projectScheduledSdkHistory(entries: HistoryEntry[]): HistoryEntry[] {
  const prompts = new Map<string, ScheduledReportFormat>();
  const projected = new Map<string, HistoryEntry>();
  for (const entry of entries) {
    if (entry.kind !== "user") continue;
    const prompt = scheduledReportPrompt(entry.text);
    if (!prompt) continue;
    prompts.set(entry.id, prompt.format);
    projected.set(entry.id, { ...entry, text: prompt.output, label: prompt.output });
  }
  if (!prompts.size) return entries;

  const replies = new Map<string, { format: ScheduledReportFormat; entries: HistoryEntry[] }>();
  for (const entry of entries) {
    const format = entry.sdkReplyTo ? prompts.get(entry.sdkReplyTo) : undefined;
    if (entry.kind !== "assistant" || !format || !entry.text) continue;
    const key = entry.sdkResponseId && !entry.turnParts?.length
      ? JSON.stringify([entry.sdkReplyTo, entry.sdkTurnId, entry.sdkResponseId, entry.sdkPartIndex])
      : entry.id;
    const group = replies.get(key) ?? { format, entries: [] };
    group.entries.push(entry);
    replies.set(key, group);
  }
  for (const group of replies.values()) {
    group.entries.sort((a, b) => (a.sdkBatchIndex ?? 0) - (b.sdkBatchIndex ?? 0));
    const source = group.entries.map(entry => entry.text).join("");
    const { ranges } = scheduledRunReportRanges(source, group.format);
    if (!ranges.length) continue;
    let offset = 0;
    for (const entry of group.entries) {
      const text = withoutScheduledReportRanges(entry.text, ranges, offset);
      let partOffset = offset;
      const turnParts = entry.turnParts?.map(part => {
        if (part.type !== "text") return part;
        const partText = withoutScheduledReportRanges(part.text, ranges, partOffset);
        partOffset += part.text.length;
        return partText === part.text ? part : { ...part, text: partText };
      });
      offset += entry.text.length;
      projected.set(entry.id, { ...entry, text, label: text, ...(turnParts ? { turnParts } : {}) });
    }
  }
  return entries.map(entry => projected.get(entry.id) ?? entry);
}
