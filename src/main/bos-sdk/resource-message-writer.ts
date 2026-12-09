import type { SdkMessageView } from "./message-history";
import type { BosSdk } from "./service";
import { SdkCallbackType } from "../../shared/enums/sdk";
import { isSdkTextMessageType } from "../../shared/sdk-message-type";
import type { ResourcePart } from "./resource-journal";
import { hasResourceMarker, ownsResourceMessage, resourceClientId } from "./resource-message-identity";

export type ResourceMessageContext = {feed: string; submission: string; parts: ResourcePart[];
  inputExt?: { bosagent_send_id: string; bosagent_reference_ranges?: import("../../shared/composer-shortcuts").ConversationReferenceRanges };
  sender?: string; replyTo?: string; save(): Promise<void>; submissionStarted?(): void};
export type ResourceMessageSdk = Pick<BosSdk, "resourceCall" | "sendResourceText" | "pushes" | "history" | "feedIds">;
function sameAuthorAndType(row: Record<string, unknown>, context: ResourceMessageContext, type: number) {
  const sameType = type === 0 ? isSdkTextMessageType(row.message_type_id) : row.message_type_id === type;
  return sameType && (context.sender ? row.sender_id === context.sender : row.is_me === 1);
}
function matches(row: Record<string, unknown>, context: ResourceMessageContext, part: ResourcePart, type: number) {
  return sameAuthorAndType(row, context, type) && row.status === 0 && ownsResourceMessage(row, context.submission, part);
}

/** Identical receipts and durable write intent for remote input, local input and AI delivery. */
export class ResourceMessageWriter {
  constructor(private readonly sdk: ResourceMessageSdk, private readonly timeoutMs = 15000) {}
  private async confirmed(context: ResourceMessageContext, part: ResourcePart, type: number,
      lookup: {row?: SdkMessageView; active(): boolean} = {active: () => true}) {
    let rows: SdkMessageView[] = [];
    if (lookup.row) {
      const row = await this.sdk.history.at(context.feed, lookup.row.position, lookup.row.id).catch(() => undefined);
      if (row && sameAuthorAndType(row, context, type) && ownsResourceMessage(row, context.submission, part)) rows = [row];
    }
    if (!rows.length && lookup.active()) rows = await this.sdk.history.load(context.feed);
    if (!lookup.active()) return;
    lookup.row = rows.find(row => sameAuthorAndType(row, context, type) && ownsResourceMessage(row, context.submission, part));
    const local = rows.find(row => sameAuthorAndType(row, context, type) && hasResourceMarker(row, context.submission, part));
    if (local && !part.clientId) {
      part.clientId = resourceClientId(local) ?? local.id;
      await context.save();
    }
    return rows.find(row => matches(row, context, part, type))?.id;
  }
  async write(context: ResourceMessageContext, ordinal: number, type: 0 | 1 | 4 | 5,
      payload: Record<string, unknown>, current: () => void): Promise<string> {
    current();
    const part = context.parts[ordinal];
    if (part.intent || part.messageId) context.submissionStarted?.();
    if (part.messageId) return part.messageId;
    if (part.intent) {
      const id = await this.confirmed(context, part, type);
      current();
      if (id) { part.messageId = id; await context.save(); return id; }
      if (type !== 4 || !part.clientId || part.fileIntent) throw new Error("message_outcome_unknown");
    }
    current();
    const fields = {...payload, feed_id: context.feed,
      ...(context.sender ? {sender_id: context.sender} : {}),
      ...(context.replyTo ? {reply_msg_id: context.replyTo} : {}),
      ext: {...context.inputExt, bos_resource: {version: 1, submission_id: context.submission,
        part_id: part.id, ordinal, part_count: context.parts.length}}};
    const generation = this.sdk.feedIds.generation;
    let closed = false;
    let finish!: (id?: string) => void;
    const receipt = new Promise<string>((resolve, reject) => {
      finish = id => {
        if (closed) return;
        closed = true;
        if (id) resolve(id); else reject(new Error("message_outcome_unknown"));
      };
    });
    void receipt.catch(() => {});
    let reading = Promise.resolve();
    let pendingReads = 0;
    const unsubscribe = this.sdk.pushes.subscribe([SdkCallbackType.RefreshMessageList, SdkCallbackType.SessionExpired, SdkCallbackType.PcUnbound], ({type: callbackType, payload: event}) => {
      if (callbackType !== SdkCallbackType.RefreshMessageList) { finish(); return; }
      if (typeof event.feed_id !== "string" || this.sdk.feedIds.resolve(event.feed_id) !== this.sdk.feedIds.resolve(context.feed) ||
          typeof event.message_id !== "string" || !Number.isSafeInteger(event.pos)) return;
      if (closed || pendingReads >= 256) return;
      pendingReads++;
      // Start reading immediately: op11 can remove the local row before the
      // preceding durable save finishes. Process snapshots in callback order.
      const snapshot = this.sdk.history.one(context.feed, Number(event.pos), event.message_id).catch(() => undefined);
      reading = reading.then(async () => {
        if (closed) return;
        const row = await snapshot;
        if (!row || closed || !sameAuthorAndType(row, context, type)) return;
        if (!part.clientId && hasResourceMarker(row, context.submission, part)) {
          part.clientId = resourceClientId(row) ?? row.id;
          await context.save();
        }
        const replacement = event.op_type === 11 && part.clientId && event.client_msg_id === part.clientId && row.id === event.message_id;
        if (matches(row, context, part, type) || (replacement && row.status === 0)) finish(row.id);
      }).catch(() => {}).finally(() => {pendingReads--;});
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const lookup = {row: undefined as SdkMessageView | undefined, active: () => {
      try { current(); } catch { finish(); return false; }
      if (generation !== this.sdk.feedIds.generation) finish();
      return !closed;
    }};
    const inspect = async () => {
      if (closed) return;
      try {
        if (!lookup.active()) return;
        const stored = await this.confirmed(context, part, type, lookup);
        if (closed) return;
        if (!lookup.active()) return;
        if (stored) { finish(stored); return; }
      } catch { /* Only a verified SDK row confirms this pending write. */ }
      if (!closed) retry = setTimeout(() => { void inspect(); }, 500);
    };
    try {
      part.intent = true; await context.save(); current();
      context.submissionStarted?.();
      const params = JSON.stringify(fields);
      if (type === 0) {
        if (!await this.sdk.sendResourceText(params)) throw new Error("message_outcome_unknown");
      } else if (type === 4) {
        const id = part.clientId ?? await this.sdk.resourceCall("sendVideo", params);
        if (!id) throw new Error("message_outcome_unknown");
        part.clientId = id; await context.save(); current();
        part.fileIntent = true; await context.save(); current();
        if (!await this.sdk.resourceCall("sendVideoFile", JSON.stringify({...fields, client_msg_id: id})))
          throw new Error("message_outcome_unknown");
      } else if (!await this.sdk.resourceCall(type === 1 ? "sendImage" : "sendFile", params)) {
        throw new Error("message_outcome_unknown");
      }
      timer = setTimeout(() => finish(), this.timeoutMs);
      void inspect();
      const id = await receipt; part.messageId = id; await context.save(); current(); return id;
    } finally { closed = true; clearTimeout(timer); clearTimeout(retry); unsubscribe(); }
  }
}
