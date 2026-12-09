import type { HistoryEntry } from "../../shared/workspace";
import type { SdkProcessMessage } from "../../shared/sdk-process-message";

type Detail = Extract<SdkProcessMessage, { kind: "tool_detail" }>;

/** An incomplete or conflicting field is not presented as a complete value. */
export function restoreToolDetails(
  tools: Map<string, NonNullable<HistoryEntry["tool"]>>,
  details: readonly Detail[],
): boolean {
  const groups = new Map<string, Detail[]>();
  for (const detail of details) {
    const key = `${detail.tool_call_id}\0${detail.field}`;
    groups.set(key, [...(groups.get(key) ?? []), detail]);
  }
  let incomplete = false;
  for (const group of groups.values()) {
    const first = group[0]!;
    const tool = tools.get(first.tool_call_id);
    const chunks = new Map<number, string>();
    let conflict = !tool;
    for (const item of group) {
      const previous = chunks.get(item.chunk_index);
      if (item.chunk_count !== first.chunk_count || (previous !== undefined && previous !== item.text)) conflict = true;
      chunks.set(item.chunk_index, item.text);
    }
    if (conflict || chunks.size !== first.chunk_count) {
      incomplete = true;
      continue;
    }
    const value = Array.from({ length: first.chunk_count }, (_, index) => chunks.get(index) ?? "").join("");
    tool![first.field] = value;
  }
  return incomplete;
}
