import { createHash } from "node:crypto";
import { isRecord } from "../shared/omp-protocol.js";

/** Native creation time is shared by RPC snapshots and persisted messages. */
export function ompMessageTimestamp(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined;
  const value = message.timestamp;
  const ms =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Date.parse(value)
        : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8_640_000_000_000_000
    ? new Date(ms).toISOString()
    : undefined;
}

/** RPC msg-N counters are not persisted entry IDs. Correlate the original
 * native message before either display projection changes it. Thinking
 * metadata may be omitted on persistence, so it is not part of the key.
 */
export function ompMessageKey(message: unknown): string | undefined {
  if (
    !isRecord(message) ||
    (message.role !== "assistant" && message.role !== "user") ||
    typeof message.timestamp !== "number" ||
    !Number.isFinite(message.timestamp)
  )
    return undefined;
  const content =
    typeof message.content === "string"
      ? [["text", message.content]]
      : Array.isArray(message.content)
        ? message.content.flatMap((block) => {
            if (!isRecord(block)) return [];
            if (block.type === "text" && typeof block.text === "string")
              return [["text", block.text]];
            if (block.type === "toolCall" && typeof block.id === "string")
              return [["toolCall", block.id]];
            return [];
          })
        : [];
  return createHash("sha256")
    .update(JSON.stringify([message.role, message.timestamp, content]))
    .digest("hex");
}
