import type { GeneratedImageIdentity } from "../../shared/generated-image";
import type { AssistantPart, ChatBlock } from "./tool-groups";
import { modelUnavailableReply } from "../../shared/model-unavailable-reply";

export type ChatItem =
  | Extract<ChatBlock, { type: "message" }>
  | {
      type: "assistant";
      key: string;
      /** Reading identity within the preceding persisted user boundary. */
      readingKey?: string;
      streaming: boolean;
      stopped?: boolean;
      timestamp?: string;
      thinkingMs?: number;
      /** 整轮墙钟耗时：前一条用户消息 → 本回合最后事件（含工具结束）。 */
      elapsedMs?: number;
      parts: AssistantPart[];
      generatedImages?: GeneratedImageIdentity[];
      sdkTurnId?: string;
      sdkReadPositions?: readonly number[];
      sdkAttachments?: import("../../shared/sdk-media").SdkMedia[];
    };

/** React list key for a chat row. User rows are keyed by position so the
 *  optimistic pending bubble is reused when the persisted user arrives
 *  (pending-user → real entry id would otherwise remount and flash). */
export function chatItemDomKey(item: ChatItem, index: number): string {
  if (item.type === "message" && item.kind === "user") return "user-" + index;
  if (item.type === "assistant") return item.readingKey ?? item.key;
  return item.key;
}

/** Keep each transcript row stable as the live reply changes representation. */
export function chatRowKeys(items: ChatItem[], live: boolean, hasStream: boolean, rowOffset = 0) {
  const lastAssistant = items.filter(item => item.type === "assistant").at(-1);
  const lastAssistantKey = lastAssistant?.key;
  const liveKey = live ? (lastAssistant?.readingKey ?? lastAssistantKey ?? (hasStream ? "live-stream" : "live-placeholder")) : null;
  const rowKeys = items.map((item, index) =>
    liveKey && index === items.length - 1 ? liveKey : chatItemDomKey(item, index - rowOffset));
  return {lastAssistantKey, liveKey, rowKeys};
}

function isStableTurnTextKey(key: string): boolean {
  return (
    key !== "stream" &&
    !key.startsWith("turn-text-") &&
    !key.startsWith("text-")
  );
}

function assistantTurnKey(
  parts: AssistantPart[],
  turnIndex: number,
  streaming: boolean,
): string {
  // Anchor to the first visible source. Prioritizing any tool would remount
  // existing reasoning/text as soon as the first tool call arrives.
  for (const part of parts) {
    if (part.type === "tools" && part.tools[0])
      return "turn-" + part.tools[0].id;
    if (part.type !== "tools" && part.key && isStableTurnTextKey(part.key))
      return "turn-" + part.key;
  }
  // Live overlay without a history id must not reuse a historical turn's
  // React key (index-only keys made the first reply survive edit-and-resend).
  if (streaming) return "turn-stream";
  return "turn-" + turnIndex;
}

function parseTimestamp(value?: string): number {
  if (!value) return Number.NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

/** 前一条用户消息到本回合最后事件（助手落盘或工具结束）的墙钟跨度。 */
function turnElapsedMs(
  userTimestamp: string | undefined,
  turn: { timestamp?: string; parts: AssistantPart[] },
): number | undefined {
  const start = parseTimestamp(userTimestamp);
  if (!Number.isFinite(start)) return undefined;
  let end = parseTimestamp(turn.timestamp);
  for (const part of turn.parts) {
    if (part.type !== "tools") continue;
    for (const tool of part.tools) {
      if (!Number.isFinite(tool.startedAt) || tool.startedAt <= 0) continue;
      const toolEnd = tool.startedAt + Math.max(0, tool.elapsedMs);
      end = Number.isFinite(end) ? Math.max(end, toolEnd) : toolEnd;
    }
  }
  if (!Number.isFinite(end) || end <= start) return undefined;
  return end - start;
}

export function groupAssistantTurns(
  blocks: ChatBlock[],
  latestThinkingMs?: number,
): ChatItem[] {
  const items: ChatItem[] = [];
  let current: Extract<ChatItem, { type: "assistant" }> | null = null;
  let lastUserTimestamp: string | undefined;
  let userKey: string | undefined;
  let assistantOrdinal = 0;
  const open = () =>
    (current ??= {
      type: "assistant",
      key: "turn-stream",
      streaming: false,
      parts: [],
    });
  const flush = () => {
    if (!current) return;
    if (userKey !== undefined)
      current.readingKey = `turn-user:${encodeURIComponent(userKey)}:${assistantOrdinal++}`;
    current.key = current.sdkTurnId ? `turn-sdk:${current.sdkTurnId}` : !current.parts.length && current.sdkAttachments?.length ? `turn-media:${current.sdkAttachments[0]!.messageId}` : assistantTurnKey(
      current.parts,
      items.length,
      current.streaming,
    );
    const elapsed = turnElapsedMs(lastUserTimestamp, current);
    if (elapsed != null) current.elapsedMs = elapsed;
    items.push(current);
    current = null;
  };
  for (const block of blocks) {
    if (block.type === "turn-break") {
      flush();
      continue;
    }
    if (block.type === "message" && block.sdkSubagent) {
      const turn = open();
      if (block.sdkReadPositions?.length) turn.sdkReadPositions = [...(turn.sdkReadPositions ?? []), ...block.sdkReadPositions];
      const last = turn.parts.at(-1);
      if (last?.type === "agents" && Boolean(last.entries[0]?.activity) === Boolean(block.sdkSubagent.activity))
        last.entries.push(block.sdkSubagent);
      else turn.parts.push({type: "agents", key: block.key, entries: [block.sdkSubagent]});
      continue;
    }
    if (block.type === "message" && (block.kind !== "assistant" ||
      (!block.sdkTurnId && (block.sdkMedia || block.text === modelUnavailableReply)))) {
      flush();
      // Optimistic users are not durable reading boundaries. Missing timestamps
      // must not inherit the previous turn's start either.
      if (block.kind === "user") {
        lastUserTimestamp = block.timestamp;
        userKey = block.key.startsWith("pending-user") ? undefined : block.key;
        assistantOrdinal = 0;
      }
      items.push(block);
      continue;
    }
    if (block.type === "message" && block.sdkTurnId && current?.sdkTurnId && current.sdkTurnId !== block.sdkTurnId) flush();
    current = open();
    if ((block.type === "message" || block.type === "thinking") && block.sdkReadPositions?.length)
      current.sdkReadPositions = [...new Set([...(current.sdkReadPositions ?? []), ...block.sdkReadPositions])];
    if (block.type === "tools") {
      current.parts.push({
        type: "tools",
        tools: block.tools,
      });
      if (block.generatedImages?.length)
        current.generatedImages = [
          ...(current.generatedImages ?? []),
          ...block.generatedImages,
        ];
      continue;
    }
    if (block.type === "thinking") {
      current.parts.push({
        type: "thinking",
        key: block.key || "thinking-" + current.parts.length,
        text: block.text,
        ...(block.responseId ? { responseId: block.responseId } : {}),
        timestamp: block.timestamp,
        ...(block.messageId ? { messageId: block.messageId } : {}),
        active: block.active,
      });
      if (block.active) current.streaming = true;
      if (block.timestamp) current.timestamp = block.timestamp;
      continue;
    }
    if (block.sdkTurnId) current.sdkTurnId = block.sdkTurnId;
    if (block.sdkMedia || block.sdkAttachments?.length) current.sdkAttachments = [...new Map([
      ...(current.sdkAttachments ?? []), ...(block.sdkAttachments ?? []), ...(block.sdkMedia ? [block.sdkMedia] : []),
    ].map(media => [media.messageId, media])).values()];
    if (block.stopped) current.stopped = true;
    if (block.thinking?.length)
      current.parts.push({
        type: "thinking",
        key: `${block.key || "text-" + current.parts.length}:thinking`,
        text: block.thinking,
        ...(block.responseId ? { responseId: block.responseId } : {}),
        timestamp: block.timestamp,
        ...(block.messageId ? { messageId: block.messageId } : {}),
      });
    if (block.text.length)
      current.parts.push({
        type: "text",
        key: `${block.key || "text-" + current.parts.length}:text`,
        text: block.text,
        ...(block.responseId ? { responseId: block.responseId } : {}),
        timestamp: block.timestamp,
        ...(block.messageId ? { messageId: block.messageId } : {}),
        ...(block.diagnosticSource
          ? { diagnosticSource: block.diagnosticSource }
          : {}),
      });
    if (block.thinkingMs)
      current.thinkingMs = (current.thinkingMs ?? 0) + block.thinkingMs;
    if (block.streaming) current.streaming = true;
    if (block.timestamp) current.timestamp = block.timestamp;
  }
  flush();
  if (latestThinkingMs != null) {
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      if (item?.type !== "assistant") continue;
      item.thinkingMs = latestThinkingMs;
      break;
    }
  }
  return items;
}
