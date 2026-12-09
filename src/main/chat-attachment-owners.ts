import { MAX_ATTACHMENTS } from "../shared/attachments.js";
import {
  chatAttachmentOwnerSchema,
  type ChatAttachmentOwner,
} from "../shared/chat.js";
import { z } from "zod";
const idsSchema = z
  .array(z.string().uuid())
  .max(MAX_ATTACHMENTS)
  .refine((ids) => new Set(ids).size === ids.length);
const key = (owner: ChatAttachmentOwner) =>
  owner.kind === "chat-draft"
    ? `draft:${owner.draftId}`
    : `session:${owner.sessionId}`;
export class ChatAttachmentOwners {
  private readonly owners = new Map<string, ChatAttachmentOwner>();
  private readonly claims = new Map<
    string,
    { draftId: string; ids: string[] }
  >();
  register(ids: string[], raw: ChatAttachmentOwner): void {
    const owner = chatAttachmentOwnerSchema.parse(raw);
    idsSchema.parse(ids);
    for (const id of ids)
      if (this.owners.has(id))
        throw new Error("Attachment already has an owner");
    for (const id of ids) this.owners.set(id, owner);
  }
  has(id: string): boolean {
    return this.owners.has(id);
  }
  assertOwned(ids: string[], raw: ChatAttachmentOwner): void {
    const owner = chatAttachmentOwnerSchema.parse(raw);
    idsSchema.parse(ids);
    for (const id of ids)
      if (!this.owners.has(id) || key(this.owners.get(id)!) !== key(owner))
        throw new Error("附件不属于当前聊天。");
  }
  bindDraft(draftId: string, sessionId: string, ids: string[]): void {
    this.assertOwned(ids, { kind: "chat-draft", draftId });
    chatAttachmentOwnerSchema.parse({ kind: "chat-session", sessionId });
    if (this.claims.has(sessionId))
      throw new Error("Chat attachments already claimed");
    for (const id of ids)
      this.owners.set(id, { kind: "chat-session", sessionId });
    this.claims.set(sessionId, { draftId, ids: [...ids] });
  }
  rollbackSession(sessionId: string): string[] {
    const claim = this.claims.get(sessionId);
    if (claim) {
      for (const id of claim.ids)
        this.owners.set(id, { kind: "chat-draft", draftId: claim.draftId });
      this.claims.delete(sessionId);
    }
    return claim?.ids ?? [];
  }
  discardSession(sessionId: string): void {
    for (const [id, owner] of this.owners)
      if (owner.kind === "chat-session" && owner.sessionId === sessionId)
        this.owners.delete(id);
    this.claims.delete(sessionId);
  }
}
