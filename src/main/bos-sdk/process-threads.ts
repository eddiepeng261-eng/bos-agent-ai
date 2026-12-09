import { z } from "zod";
import type { SdkMessages } from "./messages";
import { sdkReplyWrite, type SdkStreamBatch, type SdkProcessThread } from "./stream-batcher";

const id = z.string().regex(/^[1-9]\d{0,63}$/);
export const processThreadFeed = z.object({id, thread_id: id});
type Target = {detailFeedId: string};
type State = {feed: string; parent: string; target: Promise<Target>; tail: Promise<void>};

/** One weakly held transaction per reply. Ambiguous sends or creation failures stay blocked. */
export class SdkProcessThreads {
  private readonly replies = new WeakMap<SdkProcessThread, State>();
  constructor(private readonly options: {
    messages: Pick<SdkMessages, "sendAgentAnchor" | "sendAgent">;
    create(feed: string, message: string, assertActive: () => void): Promise<string>;
    resolve(feed: string): string;
    scope(): number;
  }) {}

  write(batch: SdkStreamBatch, assertActive?: () => void): Promise<void> {
    const context = batch.processThread;
    if (!context) return this.options.messages.sendAgent(batch, undefined, assertActive);
    const write = sdkReplyWrite(batch);
    const check = () => {
      assertActive?.();
      if (context.scope !== this.options.scope()) {
        if (write) { write.step = "process_binding"; write.result = "binding_changed"; }
        throw new Error("SDK process Thread identity changed");
      }
    };
    try { check(); } catch (error) { return Promise.reject(error); }
    let state = this.replies.get(context);
    if (!state) {
      const target = Promise.resolve().then(async () => {
        check();
        if (write) write.step = "anchor_send";
        const message = await this.options.messages.sendAgentAnchor(batch, check);
        check();
        if (write) write.step = "thread_create";
        const raw = await this.options.create(this.options.resolve(batch.feedId), message, check);
        check();
        if (!raw) {
          if (write) write.result = "sdk_empty";
          throw new Error("SDK create_thinking_thread returned empty");
        }
        if (write) write.step = "thread_response";
        try {
          const feed = processThreadFeed.parse(JSON.parse(raw));
          if (feed.id === this.options.resolve(batch.feedId)) throw new Error("SDK process Thread resolved to root Feed");
          return {detailFeedId: feed.id};
        } catch (error) {
          if (write) write.result = "invalid_response";
          throw error;
        }
      });
      state = {feed: batch.feedId, parent: batch.parentMessageId, target, tail: target.then(() => undefined)};
      this.replies.set(context, state);
      return state.tail;
    }
    const feedChanged = this.options.resolve(state.feed) !== this.options.resolve(batch.feedId);
    if (feedChanged || state.parent !== batch.parentMessageId) {
      if (write) { write.step = "process_binding"; write.result = feedChanged ? "feed_changed" : "parent_changed"; }
      return Promise.reject(new Error("SDK process Thread reply changed"));
    }
    state.tail = state.tail.then(async () => {
      check();
      const target = await state.target;
      check();
      if (write) write.step = "process_record_send";
      await this.options.messages.sendAgent(batch, target, check);
    });
    return state.tail;
  }
}
