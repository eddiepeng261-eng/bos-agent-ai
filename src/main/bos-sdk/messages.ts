import type { SdkTextReceipts, SdkTextReceipt, SdkSendInspection } from "./text-receipts";
import { z } from "zod";
import { encodeResponseMessage, responseMetadata } from "../../shared/sdk-response-message";
import { sdkReplyWrite, type SdkStreamBatch } from "./stream-batcher";
import { SdkFeedWindowQueue } from "./feed-window-queue";
import { conversationReferenceRangesSchema } from "../../shared/composer-shortcuts";
import { sdkReferenceRanges } from "./input-presentation";
import type { SdkReplyWrite } from "./reply-sync-diagnostics";

const selfTextSchema = z.object({
  feedId: z.string().regex(/^[1-9]\d*$/),
  text: z.string().min(1).max(100000),
  sendId: z.string().min(1).max(200).optional(),
  referenceRanges: conversationReferenceRangesSchema.optional(),
});

/** Typed SDK text writes and local receipt ordering; the adapter gateway records calls. */
export class SdkMessages {
  private readonly windows: SdkFeedWindowQueue;
  private readonly receiptsPending = new Map<string, Promise<unknown>>();
  constructor(
    private readonly native: {
      sendText(params: string, assertActive?: () => void): Promise<boolean>;
    },
    private readonly receipts?: SdkTextReceipts,
    private readonly resolveFeedId: (id: string) => string = id => id,
    windows?: SdkFeedWindowQueue,
  ) { this.windows = windows ?? new SdkFeedWindowQueue(this.resolveFeedId); }

  sendSelf(input: z.infer<typeof selfTextSchema>, checkCurrent?: () => void): Promise<SdkTextReceipt | void> {
    const value = selfTextSchema.parse(input);
    const { feedId } = value;
    const currentFeed = this.resolveFeedId(feedId);
    const previous = [...this.receiptsPending].find(([id]) => this.resolveFeedId(id) === currentFeed)?.[1];
    const operation = (previous ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.sendSelfOnce(value, checkCurrent));
    const pending = operation
      .then((receipt) => receipt?.messageId)
      .catch(() => undefined);
    this.receiptsPending.set(feedId, pending);
    void pending.finally(() => {
      if (this.receiptsPending.get(feedId) === pending)
        this.receiptsPending.delete(feedId);
    });
    return operation;
  }

  /** Report what durable local state knows about an earlier send attempt. */
  inspectSend(
    feedId: string,
    sendId: string | undefined,
    textHash: string,
  ): Promise<SdkSendInspection> {
    return this.receipts?.inspectSend(feedId, sendId, textHash)
      ?? Promise.resolve({ state: "unavailable" });
  }

  private async sendSelfOnce({ feedId, text, sendId, referenceRanges }: z.infer<typeof selfTextSchema>, checkCurrent?: () => void): Promise<SdkTextReceipt | void> {
    // The SDK selects the authenticated sender, or the local self before binding.
    const receipt = this.receipts?.begin(feedId, undefined, text, sendId);
    try {
      await this.send({
        feed_id: feedId,
        text,
        is_markdown: true,
        ...(receipt || referenceRanges ? { ext: {
          ...receipt?.ext,
          ...(referenceRanges ? { bosagent_reference_ranges: sdkReferenceRanges(referenceRanges) } : {}),
        } } : {}),
      }, undefined, checkCurrent);
    } catch (error) {
      receipt?.cancel();
      throw error;
    }
    if (receipt) {
      receipt.accept();
      return { messageId: receipt.messageId };
    }
  }

  sendAgent(batch: SdkStreamBatch, target?: {detailFeedId: string}, assertActive?: () => void): Promise<void> {
    const write = sdkReplyWrite(batch);
    if (write?.step === "stream_write") write.step = "reply_send";
    return this.send({ ...this.agentParams(batch),
      ...(target ? {feed_id: target.detailFeedId, thread_begin: 0} : {}),
    }, target ? batch.feedId : undefined, assertActive, write);
  }

  /** Resolve the actual SDK AI message before asking the SDK to create its Thread. */
  async sendAgentAnchor(batch: SdkStreamBatch, assertActive?: () => void): Promise<string> {
    const write = sdkReplyWrite(batch);
    if (!this.receipts) {
      if (write) { write.step = "anchor_receipt"; write.result = "receipt_unavailable"; }
      throw new Error("SDK AI message receipts are unavailable");
    }
    const params = this.agentParams(batch);
    const receipt = this.receipts.begin(batch.feedId, "10000", params.text);
    try {
      await this.send({...params, ext: {...params.ext, ...receipt.ext}}, undefined, assertActive, write);
      if (write) write.step = "anchor_receipt";
      receipt.accept();
      return await receipt.messageId;
    } catch (error) {
      receipt.cancel();
      throw error;
    }
  }

  private agentParams(batch: SdkStreamBatch) {
    return {
      feed_id: batch.feedId,
      sender_id: "10000",
      ...(batch.parentMessageId === "0" ? {} : { reply_msg_id: batch.parentMessageId }),
      text: responseMetadata(batch.ext)
        ? encodeResponseMessage(batch.ext!.bosagent_response, batch.delta)
        : batch.delta,
      stream_finished: batch.streamFinished ?? false,
      is_markdown: true,
      ...(batch.ext ? { ext: batch.ext } : {}),
    };
  }

  async sendSubagent(input: {feedId: string; detailFeedId?: string; senderId: string; threadBegin: boolean; text: string}): Promise<void> {
    const value = z.strictObject({
      feedId: z.string().regex(/^[1-9]\d{0,63}$/),
      detailFeedId: z.string().regex(/^[1-9]\d{0,63}$/).optional(),
      senderId: z.string().regex(/^[1-9]\d{0,63}$/).refine(id => id !== "10000"),
      threadBegin: z.boolean(),
      text: z.string().min(1).max(100_000),
    }).parse(input);
    await this.send({feed_id: value.feedId, sender_id: value.senderId,
      thread_begin: value.threadBegin ? 1 : 0, text: value.text}, value.detailFeedId);
  }

  async sendResource(raw: string): Promise<boolean> {
    const params = z.object({feed_id: z.string().min(1), text: z.string().min(1),
      sender_id: z.string().optional(), reply_msg_id: z.string().optional(),
      ext: z.record(z.string(), z.unknown()).optional()}).strict().parse(JSON.parse(raw));
    await this.send(params);
    return true;
  }

  private async send(params: {
    feed_id: string;
    sender_id?: string;
    reply_msg_id?: string;
    thread_begin?: 0 | 1;
    text: string;
    is_markdown?: boolean;
    stream_finished?: boolean;
    ext?: Readonly<Record<string, unknown>>;
  }, relatedFeedId?: string, assertActive?: () => void, write?: SdkReplyWrite): Promise<void> {
    await this.windows.runMany(relatedFeedId ? [params.feed_id, relatedFeedId] : [params.feed_id], async () => {
      // The native Feed owns a mutable message window. Process records and
      // answer streams must not create local messages concurrently in it.
      assertActive?.();
      const result = await this.native.sendText(JSON.stringify({...params, feed_id: this.resolveFeedId(params.feed_id)}), assertActive);
      if (!result) {
        if (write && result === false) write.result = "sdk_false";
        throw new Error("SDK send_text_message returned false");
      }
    });
  }
}
