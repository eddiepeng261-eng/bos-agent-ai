import { z } from "zod";
import type { SdkMessageWindow } from "./message-window-types";
import { SdkFeedWindowQueue } from "./feed-window-queue";

const messageSchema = z
  .object({
    id: z.string().min(1).max(200),
    position: z.number().int(),
    sender_id: z.string(),
    content: z.union([z.string(), z.record(z.string(), z.unknown())]),
    message_type_id: z.number().int().optional(),
    is_me: z.number().optional(),
    created_at: z.string().optional(),
    send_at: z.union([z.string(), z.number()]).optional(),
    send_time: z.union([z.string(), z.number()]).optional(),
    reply_msg_id: z.string().optional(),
    reply_message: z.object({ id: z.string() }).passthrough().optional(),
  })
  .passthrough();
export type SdkMessageView = z.infer<typeof messageSchema>;

function messageTime(row: SdkMessageView): number {
  const value = row.send_at ?? row.send_time ?? row.created_at;
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  const parsed = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** SDK send time in epoch milliseconds; 0 when the row carries no usable time. */
export function sdkMessageTime(row: SdkMessageView): number {
  return messageTime(row);
}

export function compareSdkMessages(
  a: SdkMessageView,
  b: SdkMessageView,
): number {
  return (
    a.position - b.position ||
    messageTime(a) - messageTime(b) ||
    a.id.localeCompare(b.id, undefined, { numeric: true })
  );
}

export class SdkMessageHistory {
  private readonly windows: SdkFeedWindowQueue;
  private readonly anchors = new Map<string, Map<string, number>>();
  private anchorGeneration: number | undefined;
  constructor(
    private readonly read: (
      feed: string,
      position?: number,
      before?: boolean,
    ) => Promise<SdkMessageWindow>,
    private readonly readSingle?: (
      feed: string,
      position: number,
      id: string,
    ) => Promise<string>,
    private readonly feedIds?: {
      resolve(id: string): string;
      readonly generation: number;
    },
    windows?: SdkFeedWindowQueue,
    private readonly readJump?: (
      feed: string,
      target?: { id: string; position: number },
    ) => Promise<SdkMessageWindow>,
  ) {
    this.windows =
      windows ?? new SdkFeedWindowQueue((id) => this.feedIds?.resolve(id) ?? id);
  }
  private async withIdentity<T>(
    feed: string,
    read: (id: string) => Promise<T>,
  ): Promise<T> {
    const generation = this.feedIds?.generation;
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = this.feedIds?.resolve(feed) ?? feed;
      try {
        const result = await read(current);
        if (generation !== this.feedIds?.generation)
          throw new Error("SDK history identity changed");
        if (current === (this.feedIds?.resolve(feed) ?? feed)) return result;
      } catch (error) {
        if (
          generation !== this.feedIds?.generation ||
          current === (this.feedIds?.resolve(feed) ?? feed)
        )
          throw error;
      }
    }
    throw new Error("SDK Feed identity did not stabilize");
  }
  private async window(feed: string, position?: number, before = true) {
    return this.read(feed, position, before);
  }
  private serialized<T>(feed: string, task: () => Promise<T>): Promise<T> {
    return this.windows.run(feed, task);
  }

  /** Bounded native window. Callers must independently verify Feed ownership. */
  async page(
    feed: string,
    anchor: { id: string; position: number } | null,
    direction: "initial" | "latest" | "before" | "after" | "around",
    assertActive?: () => void,
  ): Promise<{
    readonly rows: readonly SdkMessageView[];
    readonly hasMoreBefore: boolean;
    readonly hasMoreAfter: boolean;
  }> {
    if ((direction === "initial" || direction === "latest") !== (anchor === null))
      throw new Error("Invalid SDK message anchor");
    return this.serialized(feed, () =>
      this.withIdentity(feed, async (current) => {
        assertActive?.();
        const generation = this.feedIds?.generation;
        if (this.anchorGeneration !== generation) {
          this.anchors.clear();
          this.anchorGeneration = generation;
        }
        const known = this.anchors.get(current);
        if (
          anchor &&
          direction !== "around" &&
          known?.get(anchor.id) !== anchor.position
        )
          throw new Error("Unknown SDK message anchor");
        if (
          direction === "around" &&
          (!anchor || anchor.position <= 0 || !this.readJump)
        )
          throw new Error("SDK target message window is unavailable");
        let raw =
          direction === "around"
            ? await this.readJump!(current, anchor!)
            : await this.window(current, anchor?.position, direction !== "after");
        if (direction === "latest" && raw.has_more_after) {
          if (!this.readJump) throw new Error("SDK latest message API unavailable");
          raw = await this.readJump(current);
          if (raw.has_more_after)
            throw new Error("SDK latest message window did not reach the tail");
        }
        if (raw.msgs.length !== 32)
          throw new Error("SDK message window has invalid slot count");
        if (
          raw.msgs.reduce((size, value) => size + Buffer.byteLength(value), 0) >
          8 * 1024 * 1024
        )
          throw new Error("SDK message window exceeds the supported size");
        const rows = raw.msgs
          .filter(Boolean)
          .map((value) => messageSchema.parse(JSON.parse(value)))
          .sort(compareSdkMessages);
        if (new Set(rows.map((row) => row.id)).size !== rows.length)
          throw new Error("Duplicate SDK message ID");
        if (
          direction === "around" &&
          !rows.some(
            (row) => row.id === anchor?.id && row.position === anchor?.position,
          )
        )
          throw new Error("SDK target message was not found");
        if (
          anchor &&
          direction !== "around" &&
          (direction === "before" ? raw.has_more_before : raw.has_more_after) &&
          !rows.some((row) =>
            direction === "before"
              ? row.position < anchor.position
              : row.position > anchor.position,
          )
        )
          throw new Error("SDK message pagination did not advance");
        if (
          generation !== this.feedIds?.generation ||
          current !== (this.feedIds?.resolve(feed) ?? feed)
        )
          throw new Error("SDK history identity changed");
        // Another reader can open the newest window while a verified page is in flight.
        // Its initial read must not revoke the first reader's anchor.
        const next = known ?? new Map<string, number>();
        for (const row of rows) {
          next.set(row.id, row.position);
          if (next.size > 2048) next.delete(next.keys().next().value!);
        }
        this.anchors.delete(current);
        this.anchors.set(current, next);
        if (this.anchors.size > 64)
          this.anchors.delete(this.anchors.keys().next().value!);
        return {
          rows,
          hasMoreBefore: raw.has_more_before,
          hasMoreAfter: raw.has_more_after,
        };
      }),
    );
  }
  async one(
    feed: string,
    position: number,
    id: string,
  ): Promise<SdkMessageView> {
    const row = await this.at(feed, position, id);
    if (row.id !== id) throw new Error("SDK message ID mismatch");
    return row;
  }
  /** The SDK can replace a local ID; the receipt consumer must verify ownership. */
  async at(
    feed: string,
    position: number,
    id: string,
  ): Promise<SdkMessageView> {
    if (!this.readSingle) throw new Error("SDK single message API unavailable");
    return this.withIdentity(feed, async (current) =>
      messageSchema.parse(
        JSON.parse(await this.readSingle!(current, position, id)),
      ),
    );
  }
  async load(feed: string): Promise<SdkMessageView[]> {
    return this.serialized(feed, () =>
      this.withIdentity(feed, (id) =>
        this.loadAt((position, before) => this.window(id, position, before)),
      ),
    );
  }

  /** Background indexing gives foreground SDK operations a turn between pages. */
  async scan(feed: string, assertActive: () => void): Promise<SdkMessageView[]> {
    return this.withIdentity(feed, (id) =>
      this.loadAt((position, before) =>
        this.serialized(id, () => {
          assertActive();
          return this.window(id, position, before);
        }),
      ),
    );
  }

  private async loadAt(
    readPage: (position?: number, before?: boolean) => Promise<SdkMessageWindow>,
  ): Promise<SdkMessageView[]> {
    const rows = new Map<string, SdkMessageView>();
    let bytes = 0;
    const add = (page: SdkMessageWindow) => {
      if (page.msgs.length !== 32)
        throw new Error("SDK message window has invalid slot count");
      const batch = page.msgs.filter(Boolean).map((raw) => {
        bytes += Buffer.byteLength(raw);
        return messageSchema.parse(JSON.parse(raw));
      });
      for (const row of batch) rows.set(row.id, row);
      if (bytes > 64 * 1024 * 1024 || rows.size > 50000)
        throw new Error("SDK history exceeds the supported conversation size");
      return batch;
    };
    const first = await readPage(),
      initial = add(first);
    for (const before of [true, false]) {
      let more = before ? first.has_more_before : first.has_more_after;
      let pageRows = initial;
      while (more) {
        if (!pageRows.length)
          throw new Error("SDK pagination has no message anchor");
        const anchor = before
          ? Math.min(...pageRows.map((row) => row.position))
          : Math.max(...pageRows.map((row) => row.position));
        const page = await readPage(anchor, before);
        const previousSize = rows.size;
        pageRows = add(page);
        more = before ? page.has_more_before : page.has_more_after;
        if (rows.size === previousSize && more)
          throw new Error("SDK history pagination did not advance");
      }
    }
    return [...rows.values()].sort(compareSdkMessages);
  }
}
