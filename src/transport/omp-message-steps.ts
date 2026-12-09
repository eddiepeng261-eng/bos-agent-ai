import type { OmpMessageBlock } from "../shared/omp-message-block";
import { isRecord, type OmpServerFrame } from "../shared/omp-protocol";

const limited = (text: string) => ({ text: text.slice(0, 300_000), ...(text.length > 300_000 ? { truncated: true } : {}) });
/** Keep native block boundaries without forwarding provider metadata or images. */
export function ompMessageStepFields(frame: OmpServerFrame): {
  blocks: OmpMessageBlock[];
  contentIndex?: number;
  textPhase?: "text_start" | "text_delta" | "text_end";
} {
  const content = isRecord(frame.message) ? frame.message.content : undefined;
  const blocks: OmpMessageBlock[] = [];
  if (typeof content === "string") blocks.push({ type: "text", contentIndex: 0, ...limited(content) });
  else if (Array.isArray(content)) for (const [contentIndex, item] of content.entries()) {
    if (!isRecord(item)) continue;
    if (item.type === "thinking" && typeof item.thinking === "string")
      blocks.push({ type: "thinking", contentIndex, ...limited(item.thinking), ...(item.summary === true ? { summary: true as const } : {}) });
    else if (item.type === "text" && typeof item.text === "string")
      blocks.push({ type: "text", contentIndex, ...limited(item.text) });
    else if (item.type === "toolCall" && typeof item.id === "string" && item.id)
      blocks.push({ type: "tool", contentIndex, callId: item.id.slice(0, 200) });
  }
  const native = isRecord(frame.assistantMessageEvent) ? frame.assistantMessageEvent : {};
  const contentIndex = Number.isSafeInteger(native.contentIndex) && Number(native.contentIndex) >= 0
    ? Number(native.contentIndex) : undefined;
  const textPhase = native.type === "text_start" || native.type === "text_delta" || native.type === "text_end"
    ? native.type : undefined;
  return { blocks, ...(contentIndex !== undefined ? { contentIndex } : {}), ...(textPhase ? { textPhase } : {}) };
}

export function ompToolStepFields(args: string | undefined, result: unknown): { detailTruncated?: true } {
  const content = isRecord(result) && Array.isArray(result.content) ? result.content : [];
  const length = content.reduce((total, item) => total + (isRecord(item) && item.type === "text" && typeof item.text === "string" ? item.text.length : 0), 0);
  return (args?.length ?? 0) > 100_000 || length > 300_000 ? { detailTruncated: true } : {};
}
