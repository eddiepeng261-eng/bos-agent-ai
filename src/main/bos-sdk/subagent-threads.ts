import { z } from "zod";

const id = z.string().regex(/^[1-9]\d{0,63}$/);
const cursor = z.string().max(4096);
const response = z.object({
  data: z.array(z.object({thread_id: id, feed_id: id, group_status: z.number().int()})).max(20),
  has_more: z.union([z.literal(0), z.literal(1)]), token: cursor,
});

/** SDK pages only; access to a detail Feed requires separate ownership verification. */
export class SdkSubagentThreads {
  constructor(private readonly sdk: {read(params: string): Promise<string>; resolve(id: string): string; generation(): number}) {}

  async page(rootFeed: string, token: string, pageSize: number): Promise<{
    readonly items: readonly {readonly threadId: string; readonly feedId: string; readonly groupStatus: number}[];
    readonly token: string; readonly hasMore: boolean;
  }> {
    id.parse(rootFeed); cursor.parse(token); z.number().int().min(1).max(20).parse(pageSize);
    const generation = this.sdk.generation(), feed = this.sdk.resolve(rootFeed);
    const raw = await this.sdk.read(JSON.stringify({feed_id: feed, page_size: pageSize, token}));
    if (generation !== this.sdk.generation() || feed !== this.sdk.resolve(rootFeed)) throw new Error("SDK Thread identity changed");
    const value = response.parse(JSON.parse(raw));
    if (value.data.length > pageSize || (value.has_more === 1 && (!value.token || value.token === token)) ||
      (value.has_more === 0 && value.token !== "")) throw new Error("Invalid SDK Thread cursor or page");
    if (new Set(value.data.map(item => item.thread_id)).size !== value.data.length) throw new Error("Duplicate SDK Thread ID");
    return {items: value.data.map(item => ({threadId: item.thread_id, feedId: item.feed_id, groupStatus: item.group_status})),
      token: value.token, hasMore: value.has_more === 1};
  }
}
