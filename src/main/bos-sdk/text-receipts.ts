import { createHash, randomUUID } from "node:crypto";
import type { SdkPushDispatcher } from "./push";
import { SdkCallbackType } from "../../shared/enums/sdk";

export type SdkTextReceipt = { messageId: Promise<string> };

export class SdkTextReceiptError extends Error {
  constructor(readonly result: "receipt_timeout" | "receipt_unavailable" | "binding_changed") {
    super("SDK 主消息 ID 尚未确认，已停止流式同步。");
  }
}

/**
 * What durable local state says about an earlier send attempt. The SDK keeps a
 * failed local message and retries it on its own, so "not sent yet" is not the
 * same as "never existed".
 */
export type SdkSendInspection =
  | { state: "delivered"; messageId: string }
  | { state: "queued" }
  | { state: "absent" }
  | { state: "unavailable" };

/** Resolve a text send from SDK events and its verified message view, never from OMP IDs. */
export class SdkTextReceipts {
  constructor(
    private readonly pushes: SdkPushDispatcher,
    private readonly read: (
      feed: string,
      position: number,
      id: string,
    ) => Promise<string>,
    private readonly timeoutMs = 5000,
    private readonly resolveFeedId: (id: string) => string = id => id,
    private readonly stored?: (feed: string) => Promise<readonly Record<string, unknown>[]>,
  ) {}

  /**
   * Classify a recorded send from durable local state only. Records written
   * before send identities existed are matched by their text hash, because the
   * original text is no longer available.
   */
  async inspectSend(
    feedId: string,
    sendId: string | undefined,
    textHash: string,
  ): Promise<SdkSendInspection> {
    if (!this.stored) return { state: "unavailable" };
    let rows: readonly Record<string, unknown>[];
    try {
      rows = await this.stored(this.resolveFeedId(feedId));
    } catch {
      return { state: "unavailable" };
    }
    let queued = false;
    for (const row of rows) {
      if (row.is_me !== 1) continue;
      if (sendId) {
        if (storedSendId(row) !== sendId) continue;
      } else if (storedTextHash(row) !== textHash) continue;
      if (row.status === 0 && typeof row.id === "string" && row.id)
        return { state: "delivered", messageId: row.id };
      queued = true;
    }
    return queued ? { state: "queued" } : { state: "absent" };
  }

  begin(
    feedId: string,
    senderId: string | undefined,
    text: string,
    submissionId: string = randomUUID(),
  ) {
    let accepted = false,
      finished = false;
    let resolve!: (id: string) => void, reject!: (error: Error) => void;
    const candidates = new Map<string, { feedId: string; position: number }>();
    let reading: Promise<void> = Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const messageId = new Promise<string>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void messageId.catch(() => undefined);
    const finish = (id?: string, result: SdkTextReceiptError["result"] = "receipt_unavailable") => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
      candidates.clear();
      if (id) resolve(id);
      else reject(new SdkTextReceiptError(result));
    };
    const inspect = () => {
      if (!accepted || finished) return;
      reading = reading.then(async () => {
        for (const [id, candidate] of candidates) {
          if (finished) return;
          const currentFeed = this.resolveFeedId(feedId);
          if (this.resolveFeedId(candidate.feedId) !== currentFeed) continue;
          const { position } = candidate;
          try {
            const raw = await this.read(currentFeed, position, id);
            const view = JSON.parse(raw);
            const content =
              typeof view.content === "string"
                ? JSON.parse(view.content)
                : view.content;
            const matches =
              view.id === id &&
              (senderId === undefined ? view.is_me === 1 : view.sender_id === senderId) &&
              view.status === 0 &&
              content?.text === text;
            if (matches) {
              finish(id);
              return;
            }
          } catch {
            // An unrelated or unavailable message is not a receipt; keep waiting.
          }
        }
      });
      void reading.catch(() => finish());
    };
    const unsubscribe = this.pushes.subscribe(
      [SdkCallbackType.RefreshMessageList, SdkCallbackType.ReplaceLocalFeed,
        SdkCallbackType.SessionExpired, SdkCallbackType.PcUnbound],
      ({ type, payload }) => {
        if (type === SdkCallbackType.SessionExpired || type === SdkCallbackType.PcUnbound) { finish(undefined, "binding_changed"); return; }
        if (type === SdkCallbackType.ReplaceLocalFeed) { inspect(); return; }
        if (
          typeof payload.feed_id !== "string" ||
          typeof payload.message_id !== "string" ||
          !payload.message_id ||
          !Number.isSafeInteger(payload.pos) ||
          Number(payload.pos) < 0
        )
          return;
        const replacement =
          payload.op_type === 11 &&
          typeof payload.client_msg_id === "string" &&
          candidates.has(payload.client_msg_id);
        if (
          payload.op_type !== 0 &&
          !replacement &&
          !candidates.has(payload.message_id)
        )
          return;
        if (replacement) candidates.delete(String(payload.client_msg_id));
        if (candidates.size >= 32 && !candidates.has(payload.message_id)) {
          const unrelated = [...candidates].find(([, row]) => this.resolveFeedId(row.feedId) !== this.resolveFeedId(feedId));
          if (!unrelated) return;
          candidates.delete(unrelated[0]);
        }
        candidates.set(payload.message_id, { feedId: payload.feed_id, position: Number(payload.pos) });
        inspect();
      },
    );
    const inspectStored = async () => {
      if (!this.stored || finished) return;
      try {
        const rows = await this.stored(this.resolveFeedId(feedId));
        if (finished) return;
        for (const row of rows) {
          try {
            const ext = typeof row.ext === "string" ? JSON.parse(row.ext) : row.ext;
            const content = typeof row.content === "string" ? JSON.parse(row.content) : row.content;
            if (ext?.bosagent_send_id === submissionId && row.status === 0 &&
                (senderId === undefined ? row.is_me === 1 : row.sender_id === senderId) &&
                content?.text === text && typeof row.id === "string" && row.id) {
              finish(row.id);
              return;
            }
          } catch { /* A malformed unrelated row cannot hide this receipt. */ }
        }
      } catch { /* A missing or unverifiable local row is not a receipt. */ }
    };
    return {
      messageId,
      ext: { bosagent_send_id: submissionId },
      accept: () => {
        accepted = true;
        if (!finished) timer = setTimeout(() => finish(undefined, "receipt_timeout"), this.timeoutMs);
        inspect();
        // Text sends finish their local write before returning. Read once if
        // the render notification was filtered, not on a global refresh timer.
        void reading.then(() => inspectStored());
      },
      cancel: () => finish(),
    };
  }
}

function storedSendId(row: Record<string, unknown>): string | undefined {
  try {
    const ext = typeof row.ext === "string" ? JSON.parse(row.ext) : row.ext;
    const id = (ext as { bosagent_send_id?: unknown } | null | undefined)?.bosagent_send_id;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

function storedTextHash(row: Record<string, unknown>): string | undefined {
  try {
    const content = typeof row.content === "string" ? JSON.parse(row.content) : row.content;
    const text = (content as { text?: unknown } | null | undefined)?.text;
    return typeof text === "string" ? createHash("sha256").update(text).digest("hex") : undefined;
  } catch {
    return undefined;
  }
}
