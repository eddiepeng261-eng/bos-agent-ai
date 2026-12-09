import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { OmpRpcCommand } from "../../shared/omp-protocol.js";
import type { OmpHistoryMessage, OmpHistoryReply } from "../../shared/omp-events.js";
import { extractOmpPlainText } from "../../transport/omp-event-projector.js";

type SessionReader = {
  request<T = unknown>(sessionId: string, command: OmpRpcCommand): Promise<T>;
};

/** Reads the restored model context, not the text-only history preview. */
export async function hasOmpConversationContext(
  reader: SessionReader,
  sessionId: string,
): Promise<boolean> {
  const state = await reader.request<{ messageCount?: unknown } | null>(sessionId, {
    type: "get_state",
  });
  const count = state?.messageCount;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
    throw new Error("OMP session state returned an invalid message count");
  return count > 0;
}

/** Builds a bounded preview without moving the native branch leaf. */
export async function readOmpSessionHistory(
  reader: SessionReader,
  sessionId: string,
): Promise<OmpHistoryReply> {
  const tree = await reader.request<{
    tree?: unknown;
    leafId?: unknown;
  }>(sessionId, { type: "get_tree" });
  let rawMessages: unknown[] = [];
  let cursor: string | undefined;
  const cursors = new Set<string>();
  for (let page = 0; ; page++) {
    if (page >= 128)
      throw new Error("OMP history exceeds the preview paging limit");
    const snapshot = await reader.request<{
      messages?: unknown[];
      nextCursor?: unknown;
    }>(sessionId, {
      type: "get_messages_page",
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    if (!Array.isArray(snapshot.messages))
      throw new Error("OMP history page omitted its messages");
    rawMessages = [...rawMessages, ...snapshot.messages].slice(-100);
    if (snapshot.nextCursor === undefined) break;
    if (
      typeof snapshot.nextCursor !== "string" ||
      !snapshot.nextCursor ||
      snapshot.nextCursor.length > 2048 ||
      cursors.has(snapshot.nextCursor)
    )
      throw new Error("OMP history returned an invalid page cursor");
    cursor = snapshot.nextCursor;
    cursors.add(cursor);
  }
  const entryIdsByMessage = new Map<string, string[]>();
  const entries = new Map<
    string,
    { parent: string | null; entry: Record<string, unknown> }
  >();
  const stack = Array.isArray(tree.tree)
    ? tree.tree.map((node) => ({
        node: node as unknown,
        parent: null as string | null,
      }))
    : [];
  let visited = 0;
  while (stack.length) {
    if (++visited > 50_000)
      throw new Error("OMP history tree exceeds the preview limit");
    const { node, parent } = stack.pop()!;
    if (!node || typeof node !== "object" || Array.isArray(node)) continue;
    const item = node as Record<string, unknown>;
    if (
      !item.entry ||
      typeof item.entry !== "object" ||
      Array.isArray(item.entry)
    )
      continue;
    const entry = item.entry as Record<string, unknown>;
    if (typeof entry.id !== "string") continue;
    entries.set(entry.id, { parent, entry });
    if (Array.isArray(item.children))
      for (const child of item.children)
        stack.push({ node: child, parent: entry.id });
  }
  let ancestor = typeof tree.leafId === "string" ? tree.leafId : null;
  const ancestry = new Set<string>();
  while (ancestor && !ancestry.has(ancestor)) {
    ancestry.add(ancestor);
    const node = entries.get(ancestor);
    if (!node) break;
    const message = node.entry.message;
    if (
      node.entry.type === "message" &&
      message &&
      typeof message === "object" &&
      !Array.isArray(message)
    ) {
      const record = message as Record<string, unknown>;
      if (
        (record.role === "user" || record.role === "assistant") &&
        typeof record.timestamp === "number"
      ) {
        const key = `${record.role}:${record.timestamp}`;
        entryIdsByMessage.set(key, [
          ...(entryIdsByMessage.get(key) ?? []),
          ancestor,
        ]);
      }
    }
    ancestor = node.parent;
  }
  const messages: OmpHistoryMessage[] = rawMessages
    .slice(-100)
    .flatMap((raw) => {
      const projected = extractOmpPlainText(raw);
      if (!projected) return [];
      const record = raw as Record<string, unknown>;
      const timestamp =
        typeof record.timestamp === "number" ? record.timestamp : undefined;
      const ids =
        timestamp === undefined
          ? undefined
          : entryIdsByMessage.get(`${projected.role}:${timestamp}`);
      // Ambiguous timestamps must not offer a branch action to the wrong entry.
      const entryId = ids?.length === 1 ? ids[0] : undefined;
      return [
        {
          ...(entryId ? { entryId } : {}),
          role: projected.role,
          text: projected.text.slice(0, 100_000),
          ...(timestamp === undefined ? {} : { timestamp }),
        },
      ];
    });
  return {
    leafId: typeof tree.leafId === "string" ? tree.leafId : null,
    messages,
  };
}

export async function nativeRecordedWorkspace(
  directory: string,
): Promise<string | undefined> {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("OMP session directory is invalid");
  const name = (await readdir(directory))
    .filter((name) => /^[^/\\]+\.jsonl$/.test(name))
    .sort()
    .reverse()[0];
  if (!name) return undefined;
  const handle = await open(
    join(directory, name),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const file = await handle.stat();
    if (!file.isFile() || file.size > 64 * 1024 * 1024)
      throw new Error("OMP session history file is invalid");
    const buffer = Buffer.alloc(32_768);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    let end = text.indexOf("\n");
    if (end < 0) throw new Error("OMP session header is incomplete");
    let value: unknown = JSON.parse(text.slice(0, end));
    // Native OMP prepends a fixed-width title slot when it rewrites a journal.
    // A legacy journal starts directly with its session header. Accept only
    // these two layouts; later transcript entries cannot supply a workspace.
    const title = z
      .object({
        type: z.literal("title"),
        v: z.literal(1),
        title: z.string(),
        updatedAt: z.string(),
        pad: z.string(),
      })
      .passthrough()
      .safeParse(value);
    if (title.success) {
      const start = end + 1;
      end = text.indexOf("\n", start);
      if (end < 0) throw new Error("OMP session header is incomplete");
      value = JSON.parse(text.slice(start, end));
    }
    const header = z
      .object({
        type: z.literal("session"),
        cwd: z.string().min(1).max(4096),
      })
      .passthrough()
      .parse(value);
    if (!isAbsolute(header.cwd))
      throw new Error("OMP session workspace is invalid");
    return header.cwd;
  } finally {
    await handle.close();
  }
}
