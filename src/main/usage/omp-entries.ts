import { TranscriptProjector } from "./transcript-projector";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export function usageEntry(line: string) {
  let entry: Record<string, unknown> | undefined;
  try {
    entry = record(JSON.parse(line));
  } catch {
    return null;
  }
  if (!entry || typeof entry.id !== "string" || entry.id.length > 200)
    return null;
  const memoryUsage = entry.type === "custom" && entry.customType === "bosagent-memory-usage";
  const msg = memoryUsage ? record(entry.data) : entry.type === "model_usage" ? entry : record(entry.message);
  const time =
    typeof msg?.timestamp === "number"
      ? msg.timestamp
      : Date.parse(String(entry.timestamp));
  if (!Number.isSafeInteger(time) || time <= 0 || time >= Date.UTC(2200, 0, 1))
    return null;
  if (entry.type === "compaction") {
    return {
      type: "compaction" as const,
      time,
      id: identity([entry.id, time, "compaction"]),
    };
  }
  if (
    !memoryUsage && entry.type !== "model_usage" &&
    (entry.type !== "message" || msg?.role !== "assistant")
  )
    return null;
  if (
    typeof msg?.provider !== "string" ||
    typeof msg.model !== "string" ||
    !msg.model ||
    !msg.provider ||
    msg.provider.length + msg.model.length > 599
  )
    return null;
  const reported = record(msg.usage);
  const usage =
    (msg.stopReason === "error" || msg.stopReason === "aborted") &&
    (reported?.totalTokens === undefined || reported.totalTokens === 0)
      ? undefined
      : reported;
  const model = `${msg.provider}/${msg.model}`;
  return {
    type: "call" as const,
    id: identity([entry.id, time, model]),
    time,
    model,
    total: count(usage?.totalTokens),
    input: count(usage?.input),
    output: count(usage?.output),
    cacheRead: count(usage?.cacheRead),
    cacheWrite: count(usage?.cacheWrite),
  };
}

function identity(parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export type TranscriptCursor = Readonly<{
  offset: number;
  identity: string;
  state: string;
}>;
const TRANSCRIPT_CHUNK = 2 * 1024 * 1024;

export function readTranscript(
  path: string,
  cursor: TranscriptCursor | undefined,
  consume: (line: string) => void,
) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Invalid OMP transcript");
    const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
    const previous =
      cursor?.identity === identity && cursor.offset <= stat.size
        ? cursor
        : undefined;
    const offset = previous?.offset ?? 0;
    const buffer = Buffer.allocUnsafe(
      Math.min(stat.size - offset, TRANSCRIPT_CHUNK),
    );
    const bytes = readSync(fd, buffer, 0, buffer.length, offset);
    // Leave an incomplete UTF-8 sequence on disk so checkpoints contain no body bytes.
    let end = bytes;
    let lead = end - 1;
    while (lead >= 0 && (buffer[lead] & 0xc0) === 0x80) lead--;
    if (lead >= 0) {
      const byte = buffer[lead];
      const width = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
      if (end - lead < width) end = lead;
    }
    const projector = new TranscriptProjector(previous?.state);
    projector.feed(buffer.toString("utf8", 0, end), consume);
    return {
      offset: offset + end,
      identity,
      state: projector.checkpoint(),
      more: offset + end < stat.size && bytes === TRANSCRIPT_CHUNK,
      bytes: end,
    };
  } finally {
    closeSync(fd);
  }
}
