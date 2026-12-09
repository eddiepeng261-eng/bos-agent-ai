import { readOmpProductRawEntries } from "./history-records";
import { dirname, join } from "node:path";
import {
  splitMessageContent,
  type HistoryEntry,
} from "../../shared/workspace.js";
import { readPromptMetadata } from "../attachment-store.js";
import { ompMessageKey, ompMessageTimestamp } from "../../transport/omp-message-key.js";
import { extractOmpTurnParts } from "../../transport/omp-event-projector.js";
import {
  generateImageToolName,
  generatedImageDisplayText,
  generatedImageRefs,
  readGeneratedImage,
} from "./generated-image.js";
import {
  generatedImageFileExtension,
  generatedImageSuggestedBasename,
  isGenerateImageToolCard,
} from "../../shared/generated-image.js";
import { diagnosticsEntryReference, diagnosticsToolReference } from "../diagnostics/omp-adapter.js";
import { customMessageDisplayText } from "./custom-message-text.js";
import { projectScheduledHistory } from "./scheduled-reply.js";
import { scheduledReportPrompt } from "../scheduled-run-report.js";

/** Chat uses session runtime config blobs; Work uses the shared OMP config blobs. */
function ompGeneratedImageBlobDirectories(sessionRoot: string, sessionId: string): string[] {
  return [
    join(sessionRoot, sessionId, "runtime", "config", "blobs"),
    join(dirname(sessionRoot), "config", "blobs"),
  ];
}

export type OmpProductHistory = {
  leafId: string | null;
  tree: HistoryEntry[];
  branch: HistoryEntry[];
  messageCount: number;
  firstMessage: string;
};

export type OmpProductHistorySummary = {
  messageCount: number;
  firstMessage: string;
  lastMessageAt: string | null;
};

const emptyHistory = (): OmpProductHistory => ({
  leafId: null,
  tree: [],
  branch: [],
  messageCount: 0,
  firstMessage: "",
});

const emptyHistorySummary = (): OmpProductHistorySummary => ({
  messageCount: 0,
  firstMessage: "",
  lastMessageAt: null,
});


function indexOmpProductHistoryEntries(rawEntries: Record<string, unknown>[]) {
  const byId = new Map<string, Record<string, unknown>>();
  for (const entry of rawEntries) {
    const id = entry.id as string;
    if (!id || id.length > 200 || byId.has(id))
      throw new Error("OMP session history contains invalid entry ids");
    if (entry.parentId !== null && typeof entry.parentId !== "string")
      throw new Error("OMP session history contains an invalid parent");
    byId.set(id, entry);
  }
  const depths = new Map<string, number>();
  const depthFor = (id: string, seen = new Set<string>()): number => {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    if (seen.has(id)) throw new Error("OMP session history contains a cycle");
    seen.add(id);
    const parent = byId.get(id)?.parentId;
    const depth =
      typeof parent === "string" && byId.has(parent)
        ? depthFor(parent, seen) + 1
        : 0;
    depths.set(id, depth);
    return depth;
  };
  for (const entry of rawEntries) depthFor(entry.id as string);
  return { byId, depthFor };
}

/** Reads only the sidebar fields for a non-current session. */
export async function readOmpProductHistorySummary(
  sessionRoot: string,
  sessionId: string,
  attachmentRoot?: string,
): Promise<OmpProductHistorySummary> {
  const { rawEntries } = await readOmpProductRawEntries(sessionRoot, sessionId);
  if (!rawEntries.length) return emptyHistorySummary();

  let messageCount = 0;
  let firstMessage = "";
  let firstMessageFound = false;
  let lastMessageAt: string | null = null;
  for (const entry of rawEntries) {
    const message = isRecord(entry.message) ? entry.message : null;
    const role =
      entry.type === "message" && typeof message?.role === "string"
        ? message.role
        : null;
    if (role !== "user" && role !== "assistant") continue;

    messageCount++;
    const timestamp =
      typeof entry.timestamp === "string" &&
      Number.isFinite(Date.parse(entry.timestamp))
        ? entry.timestamp
        : new Date(0).toISOString();
    if (lastMessageAt === null || timestamp > lastMessageAt)
      lastMessageAt = timestamp;

    if (role !== "user" || firstMessageFound) continue;
    firstMessageFound = true;
    const parts = splitMessageContent(message?.content);
    const text =
      parts.text || (typeof message?.output === "string" ? message.output : "");
    let projectedText = text;
    if (attachmentRoot) {
      const content = message?.content;
      const wireText =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .filter(
                  (block) =>
                    isRecord(block) &&
                    block.type === "text" &&
                    typeof block.text === "string",
                )
                .map((block) => (block as { text: string }).text)
                .join("\n")
            : text;
      const metadata = await readPromptMetadata(
        attachmentRoot,
        sessionId,
        wireText,
      );
      if (metadata) projectedText = metadata.text;
    }
    firstMessage = (scheduledReportPrompt(projectedText)?.output ?? projectedText).slice(0, 300);
  }
  return { messageCount, firstMessage, lastMessageAt };
}

/** Search actual visible message text without building tool or branch projections. */
export async function searchOmpProductHistory(
  sessionRoot: string,
  sessionId: string,
  needle: string,
  attachmentRoot: string,
  signal?: AbortSignal,
): Promise<OmpProductHistorySummary & { matched: boolean }> {
  signal?.throwIfAborted();
  const { rawEntries } = await readOmpProductRawEntries(
    sessionRoot,
    sessionId,
    signal,
  );
  signal?.throwIfAborted();
  indexOmpProductHistoryEntries(rawEntries);
  let messageCount = 0;
  let firstMessage = "";
  let firstUserFound = false;
  let lastMessageAt: string | null = null;
  let matched = false;
  for (const entry of projectScheduledHistory(rawEntries)) {
    signal?.throwIfAborted();
    const message = isRecord(entry.message) ? entry.message : null;
    if (
      entry.type !== "message" ||
      !message ||
      (message.role !== "user" && message.role !== "assistant")
    )
      continue;
    messageCount++;
    const timestamp =
      typeof entry.timestamp === "string" &&
      Number.isFinite(Date.parse(entry.timestamp))
        ? entry.timestamp
        : new Date(0).toISOString();
    if (lastMessageAt === null || timestamp > lastMessageAt)
      lastMessageAt = timestamp;
    const content = message.content;
    let text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .filter(
                (block) =>
                  isRecord(block) &&
                  block.type === "text" &&
                  typeof block.text === "string",
              )
              .map((block) => block.text)
              .join("\n")
          : "";
    if (!text && typeof message.output === "string") text = message.output;
    if (message.role === "user") {
      const metadata = await readPromptMetadata(
        attachmentRoot,
        sessionId,
        text,
      );
      signal?.throwIfAborted();
      if (metadata) text = metadata.text;
      if (!firstUserFound) {
        firstMessage = text.slice(0, 300);
        firstUserFound = true;
      }
    }
    if (!matched && text.normalize("NFKC").toLowerCase().includes(needle))
      matched = true;
  }
  return { messageCount, firstMessage, lastMessageAt, matched };
}

/** Reads only the session directory owned by the new OMP host index. */
export async function readOmpProductHistory(
  sessionRoot: string,
  sessionId: string,
  attachmentRoot?: string,
): Promise<OmpProductHistory> {
  const { headerId, rawEntries } = await readOmpProductRawEntries(sessionRoot, sessionId);
  if (!rawEntries.length) return emptyHistory();
  const { byId, depthFor } = indexOmpProductHistoryEntries(rawEntries);
  const blobsDirectories = ompGeneratedImageBlobDirectories(sessionRoot, sessionId);
  const tree = projectScheduledHistory(rawEntries).map(entry => {
    const projected = projectEntry(entry, depthFor(entry.id as string), blobsDirectories);
    if (headerId && typeof entry.id === "string") {
      projected.diagnosticEntryRef = diagnosticsEntryReference(entry.id, headerId);
    }
    return projected;
  });
  for (let index = 0; index < tree.length; index++) {
    const entry = tree[index]!;
    const message = rawEntries[index]!.message;
    if (
      entry.kind !== "toolResult" ||
      !isRecord(message) ||
      typeof message.toolCallId !== "string"
    )
      continue;
    let parent = entry.parentId;
    let call: Record<string, unknown> | undefined;
    let startedAt = Date.parse(entry.timestamp);
    while (parent) {
      const ancestor = byId.get(parent);
      if (!ancestor) break;
      const content = isRecord(ancestor.message)
        ? ancestor.message.content
        : undefined;
      if (Array.isArray(content))
        call = content.find(
          (item) =>
            isRecord(item) &&
            item.type === "toolCall" &&
            item.id === message.toolCallId,
        );
      if (call) {
        startedAt =
          typeof ancestor.timestamp === "string"
            ? Date.parse(ancestor.timestamp)
            : startedAt;
        break;
      }
      parent = typeof ancestor.parentId === "string" ? ancestor.parentId : null;
    }
    const toolName =
      generateImageToolName(message) ??
      (typeof message.toolName === "string"
        ? message.toolName
        : typeof call?.name === "string"
          ? call.name
          : "tool");
    const args =
      call?.arguments !== undefined
        ? JSON.stringify(call.arguments).slice(0, 100_000)
        : "";
    entry.tool = {
      id: message.toolCallId,
      name: toolName,
      args,
      output: isGenerateImageToolCard({ name: toolName, args })
        ? generatedImageDisplayText(entry.text)
        : entry.text,
      status: message.isError === true ? "error" : "done",
      startedAt: Number.isFinite(startedAt) ? startedAt : 0,
      elapsedMs: Math.max(
        0,
        Date.parse(entry.timestamp) -
          (Number.isFinite(startedAt)
            ? startedAt
            : Date.parse(entry.timestamp)),
      ),
      diagnosticOrigin: "history",
      ...(headerId ? { diagnosticToolRef: diagnosticsToolReference(message.toolCallId, headerId) } : {}),
    };
  }
  if (attachmentRoot) {
    await Promise.all(
      tree.map(async (entry, index) => {
        if (entry.kind !== "user") return;
        // Display projection adds image placeholders. Metadata belongs to the
        // exact text sent to OMP, before those presentation-only additions.
        const message = rawEntries[index]!.message;
        const content = isRecord(message) ? message.content : undefined;
        const wireText =
          typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content
                  .filter(
                    (block) =>
                      isRecord(block) &&
                      block.type === "text" &&
                      typeof block.text === "string",
                  )
                  .map((block) => block.text)
                  .join("\n")
              : entry.text;
        const metadata = await readPromptMetadata(
          attachmentRoot,
          sessionId,
          wireText,
        );
        if (metadata) {
          entry.text = scheduledReportPrompt(metadata.text)?.output ?? metadata.text;
          entry.label = entry.text.slice(0, 70);
          if (metadata.referenceRanges) entry.referenceRanges = metadata.referenceRanges;
          if (metadata.submissionId) entry.submissionId = metadata.submissionId;
          if (metadata.attachments.length)
            entry.attachments = metadata.attachments;
        }
      }),
    );
  }
  const leafId = rawEntries.at(-1)!.id as string;
  return {
    leafId,
    tree,
    branch: branchTo(tree, leafId),
    messageCount: tree.filter(
      (entry) => entry.kind === "user" || entry.kind === "assistant",
    ).length,
    firstMessage:
      tree.find((entry) => entry.kind === "user")?.text.slice(0, 300) ?? "",
  };
}

function findGenerateImageToolArgs(
  rawEntries: Record<string, unknown>[],
  entry: Record<string, unknown>,
): unknown {
  const message = isRecord(entry.message) ? entry.message : null;
  if (!message || typeof message.toolCallId !== "string") return undefined;
  const { byId } = indexOmpProductHistoryEntries(rawEntries);
  let parent = typeof entry.parentId === "string" ? entry.parentId : null;
  while (parent) {
    const ancestor = byId.get(parent);
    if (!ancestor) break;
    const content = isRecord(ancestor.message) ? ancestor.message.content : undefined;
    const call = Array.isArray(content)
      ? content.find(
          (item) =>
            isRecord(item) &&
            item.type === "toolCall" &&
            item.id === message.toolCallId,
        )
      : undefined;
    if (call && isRecord(call)) return call.arguments;
    parent = typeof ancestor.parentId === "string" ? ancestor.parentId : null;
  }
  return undefined;
}

/** Reads one generate_image payload from the OMP session record. Does not copy the file. */
export async function readOmpGeneratedImage(
  sessionRoot: string,
  sessionId: string,
  entryId: string,
  index: number,
): Promise<{
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  bytes: Buffer;
  suggestedName: string;
} | null> {
  if (!entryId || entryId.length > 200) return null;
  const { rawEntries } = await readOmpProductRawEntries(sessionRoot, sessionId);
  const entry = rawEntries.find(item => item.id === entryId);
  if (!entry) return null;
  const image = readGeneratedImage(
    entry.message,
    index,
    ompGeneratedImageBlobDirectories(sessionRoot, sessionId),
  );
  if (!image) return null;
  const basename = generatedImageSuggestedBasename(
    findGenerateImageToolArgs(rawEntries, entry),
    index,
  );
  return {
    ...image,
    suggestedName: `${basename}.${generatedImageFileExtension(image.mimeType)}`,
  };
}

export { hasOmpConversation } from "./history-records";

export function branchTo(
  tree: HistoryEntry[],
  entryId: string,
): HistoryEntry[] {
  const byId = new Map(tree.map((entry) => [entry.id, entry]));
  const branch: HistoryEntry[] = [];
  let current: string | null = entryId;
  const seen = new Set<string>();
  while (current) {
    if (seen.has(current))
      throw new Error("OMP session history contains a cycle");
    seen.add(current);
    const entry = byId.get(current);
    if (!entry) throw new Error("OMP history entry was not found");
    branch.push(entry);
    current = entry.parentId;
  }
  return branch.reverse();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function projectEntry(
  entry: Record<string, unknown>,
  depth: number,
  blobsDirectories: readonly string[] = [],
): HistoryEntry {
  const message = isRecord(entry.message) ? entry.message : null;
  // OMP marks internal custom messages with display:false. Keep the raw
  // session entry untouched, but project it under a non-renderable kind so it
  // cannot leak into the shared conversation UI contract as custom_message.
  const hiddenCustomMessage =
    entry.type === "custom_message" && entry.display === false;
  let kind = hiddenCustomMessage
    ? "hidden_custom_message"
    : entry.type === "message" && typeof message?.role === "string"
      ? message.role
      : String(entry.type ?? "unknown");
  const parts = message
    ? splitMessageContent(message.content)
    : kind === "custom_message"
      ? splitMessageContent(entry.content)
      : { text: "", thinking: "", toolCallIds: [] as string[] };
  let text =
    parts.text || (typeof message?.output === "string" ? message.output : "");
  if (!message) {
    if (kind === "compaction" || kind === "branch_summary")
      text = typeof entry.summary === "string" ? entry.summary : "";
    else if (kind === "custom_message") {
      text = customMessageDisplayText(parts.text, entry.customType);
      if (!text.trim()) kind = "hidden_custom_message";
    }
    else if (kind === "session_info")
      text = typeof entry.name === "string" ? entry.name : "会话名称";
    else if (kind === "model_change")
      text = `${entry.provider} / ${entry.modelId}`;
    else if (kind === "thinking_level_change")
      text = typeof entry.thinkingLevel === "string" ? entry.thinkingLevel : "";
    else text = kind;
  }
  const timestamp =
    typeof entry.timestamp === "string" &&
    Number.isFinite(Date.parse(entry.timestamp))
      ? entry.timestamp
      : new Date(0).toISOString();
  const messageKey = ompMessageKey(message);
  const turnParts =
    kind === "assistant" && message
      ? extractOmpTurnParts(message.content).map((part) =>
          part.type === "text"
            ? {
                ...part,
                messageId: String(entry.id),
                ...(messageKey ? { messageKey } : {}),
                timestamp: ompMessageTimestamp(message) ?? timestamp,
              }
            : { ...part, historyIds: [...part.ids] },
        )
      : undefined;
  const generatedImages = message ? generatedImageRefs(message, blobsDirectories) : [];
  if (generatedImages.length) text = generatedImageDisplayText(text);
  return {
    id: entry.id as string,
    ...(messageKey ? { messageKey } : {}),
    parentId: entry.parentId as string | null,
    kind,
    label: text.slice(0, 70) || kind,
    text,
    ...(parts.thinking ? { thinking: parts.thinking } : {}),
    ...(turnParts?.length ? { turnParts } : {}),
    ...(parts.toolCallIds.length ? { toolCallIds: parts.toolCallIds } : {}),
    ...(kind === "user" ||
    (kind === "assistant" && message?.stopReason === "stop")
      ? { canContinue: true }
      : {}),
    ...(generatedImages.length ? { generatedImages } : {}),
    timestamp,
    depth,
  };
}
