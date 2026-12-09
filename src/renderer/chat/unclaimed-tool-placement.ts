import type { ChatSource } from "./transcript-types";

function sourceTimestampMs(source: ChatSource): number | null {
  const raw =
    source.type === "entry"
      ? source.entry.timestamp
      : source.type === "thinking"
        ? source.timestamp
        : undefined;
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Place unclaimed runtime tools in chronological position when the live tail
 * already holds a newer assistant reply, so stale tools cannot push a streaming
 * final answer into the collapsed process section. */
export function placeRemainingToolSources(
  sources: ChatSource[],
  remaining: readonly ChatSource[],
): void {
  if (!remaining.length) return;
  const tail = sources.at(-1);
  const tailAt =
    tail?.type === "entry" &&
    tail.entry.kind === "assistant" &&
    tail.entry.text.trim().length > 0
      ? sourceTimestampMs(tail)
      : null;
  if (tailAt === null) {
    sources.push(...remaining);
    return;
  }

  const earlier: ChatSource[] = [];
  const later: ChatSource[] = [];
  let maxEarlierStartedAt = -Infinity;
  for (const source of remaining) {
    if (
      source.type === "tool" &&
      source.tool.status !== "pending" &&
      source.tool.startedAt > 0 &&
      source.tool.startedAt < tailAt
    ) {
      earlier.push(source);
      if (source.tool.startedAt > maxEarlierStartedAt)
        maxEarlierStartedAt = source.tool.startedAt;
    } else {
      later.push(source);
    }
  }

  if (earlier.length) {
    let insertAt = sources.length;
    for (let i = sources.length - 1; i >= 0; i--) {
      const current = sources[i]!;
      const isTrailingAssistantPart =
        current.type === "thinking" ||
        (current.type === "entry" && current.entry.kind === "assistant");
      if (!isTrailingAssistantPart) break;
      const currentAt = sourceTimestampMs(current);
      if (currentAt === null || currentAt <= maxEarlierStartedAt) break;
      insertAt = i;
    }
    sources.splice(insertAt, 0, ...earlier);
  }
  if (later.length) sources.push(...later);
}
