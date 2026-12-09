import type { HistoryEntry } from "../../shared/workspace";
import type { SdkMessageView } from "./message-history";
import { parseProcessMessage } from "../../shared/sdk-process-message";
import { parseProcessBatch } from "../../shared/sdk-process-batch";
import { parseResponseMessage } from "../../shared/sdk-response-message";

/** Keep original SDK positions when several wire records become one visible turn. */
export function historyReadPositions(
  tree: HistoryEntry[],
  rows: readonly SdkMessageView[],
): HistoryEntry[] {
  const groups = new Map<string, number[]>();
  const exact = new Map<string, number>();
  const legacy = new Map<string, number[]>();
  for (const row of rows) {
    if (row.is_me === 1 || row.position < 0) continue;
    exact.set(row.id, row.position);
    const parent = row.reply_msg_id ?? row.reply_message?.id;
    if (!parent || parent === "0" || row.sender_id !== "10000") continue;
    const content =
      typeof row.content === "string" ? JSON.parse(row.content) : row.content;
    const text = typeof content?.text === "string" ? content.text : "";
    const record =
      parseProcessMessage(text) ??
      parseProcessBatch(text) ??
      parseResponseMessage(text);
    const key = record
      ? `${parent}\0${row.thread_id ?? "0"}\0${record.turn_id}`
      : parent;
    const target = record ? groups : legacy;
    const positions = target.get(key) ?? [];
    positions.push(row.position);
    target.set(key, positions);
  }
  const answers = new Map<string, number>();
  for (const entry of tree)
    if (entry.kind === "assistant" && entry.sdkReplyTo)
      answers.set(entry.sdkReplyTo, (answers.get(entry.sdkReplyTo) ?? 0) + 1);
  return tree.map((entry) => {
    const positions = new Set<number>();
    const position = exact.get(entry.id);
    if (position !== undefined) positions.add(position);
    if (entry.kind === "assistant" && entry.sdkReplyTo) {
      const grouped = entry.sdkTurnId
        ? groups.get(
            `${entry.sdkReplyTo}\0${entry.sdkThreadId ?? "0"}\0${entry.sdkTurnId}`,
          )
        : answers.get(entry.sdkReplyTo) === 1
          ? legacy.get(entry.sdkReplyTo)
          : undefined;
      for (const value of grouped ?? []) positions.add(value);
    }
    return positions.size
      ? { ...entry, sdkReadPositions: [...positions].sort((a, b) => a - b) }
      : entry;
  });
}
