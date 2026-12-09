import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const MAX_SESSION_BYTES = 64 * 1024 * 1024;
const MAX_SESSION_ENTRIES = 50_000;
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Read the bounded native journal without projecting its messages into SDK history. */
export async function readOmpProductRawEntries(
  sessionRoot: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<{ headerId: string | null; rawEntries: Record<string, unknown>[] }> {
  const directory = join(sessionRoot, sessionId);
  const names = await readdir(directory).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  for (const name of names
    .filter((item) => /^[^/\\]+\.jsonl$/.test(item))
    .sort()
    .reverse()) {
    const path = join(directory, name);
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.size > MAX_SESSION_BYTES
    )
      throw new Error("OMP session history file is invalid or too large");
    signal?.throwIfAborted();
    const text = await readFile(path, { encoding: "utf8", signal });
    signal?.throwIfAborted();
    if (Buffer.byteLength(text, "utf8") > MAX_SESSION_BYTES)
      throw new Error("OMP session history file is too large");
    // OMP appends complete lines. Ignore only an unfinished final write.
    const complete = text.endsWith("\n")
      ? text
      : text.slice(0, text.lastIndexOf("\n") + 1);
    const lines = complete.split("\n").filter(Boolean);
    if (!lines.length) continue;
    if (lines.length > MAX_SESSION_ENTRIES + 2)
      throw new Error("OMP session history has too many entries");
    const records = lines.map((line) => JSON.parse(line) as unknown);
    const header = records.find(
      (item) => isRecord(item) && item.type === "session",
    );
    if (!isRecord(header) || typeof header.id !== "string")
      throw new Error("OMP session history has no valid header");
    const rawEntries = records.filter(
      (item) =>
        isRecord(item) &&
        typeof item.id === "string" &&
        typeof item.parentId !== "undefined",
    ) as Record<string, unknown>[];
    return { headerId: header.id, rawEntries };
  }
  return { headerId: null, rawEntries: [] };
}

/** Draft deletion checks every branch, not only the current empty branch. */
export async function hasOmpConversation(
  sessionRoot: string,
  sessionId: string,
): Promise<boolean> {
  const directory = join(sessionRoot, sessionId);
  const names = await readdir(directory).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  for (const name of names.filter((item) => /^[^/\\]+\.jsonl$/.test(item))) {
    const path = join(directory, name);
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.size > MAX_SESSION_BYTES
    )
      throw new Error("OMP session history file is invalid or too large");
    const text = await readFile(path, "utf8");
    if (Buffer.byteLength(text, "utf8") > MAX_SESSION_BYTES)
      throw new Error("OMP session history file is too large");
    // An interrupted last write is retained for recovery, never deleted as empty.
    if (text && !text.endsWith("\n")) return true;
    for (const line of text.split("\n").filter(Boolean)) {
      const entry: unknown = JSON.parse(line);
      if (
        isRecord(entry) &&
        (entry.type === "message" || entry.type === "custom_message")
      )
        return true;
    }
  }
  return false;
}
