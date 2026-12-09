import { z } from "zod";
import type { SessionSummary } from "./workspace";

export const sessionKindSchema = z.enum(["work", "chat"]);
export type SessionKind = z.infer<typeof sessionKindSchema>;
export const chatGroupNameSchema = z.string().trim().min(1).max(120);
export const sdkChatGroupNameSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => [...value].length <= 50,
    "Chat group name must contain at most 50 characters",
  );
export const chatGroupSchema = z
  .object({
    id: z.string().uuid(),
    name: chatGroupNameSchema,
    sdkProjectId: z
      .string()
      .regex(/^[1-9]\d*$/)
      .max(64)
      .optional(),
    createdAt: z.string().datetime(),
    pinned: z.boolean().optional(),
  })
  .strict();
export type ChatGroup = z.infer<typeof chatGroupSchema>;
export type ChatDraft = { id: string; groupId: string | null };
export const chatAttachmentOwnerSchema = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("chat-draft"), draftId: z.string().uuid() })
    .strict(),
  z
    .object({ kind: z.literal("chat-session"), sessionId: z.string().uuid() })
    .strict(),
]);
export type ChatAttachmentOwner = z.infer<typeof chatAttachmentOwnerSchema>;

export function chatDraftKey(draftId: string): string {
  return `draft:chat:${draftId}`;
}

export function chatRecentSessions(
  sessions: readonly SessionSummary[],
): SessionSummary[] {
  return sessions
    .filter((s) => s.kind === "chat" && !s.archivedAt && s.messageCount > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Chat workspace mutations share the same strict IPC command boundary. */
export const chatWorkspaceCommands = [
  z
    .object({
      action: z.literal("setChatGroupPinned"),
      groupId: z.string().uuid(),
      pinned: z.boolean(),
    })
    .strict(),
  z
    .object({ action: z.literal("deleteChat"), sessionId: z.string().uuid() })
    .strict(),
  z
    .object({
      action: z.literal("deleteSdkChat"),
      feedId: z.string().regex(/^[1-9]\d*$/),
    })
    .strict(),
  z
    .object({
      action: z.literal("createChat"),
      groupId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("createChatGroup"),
      name: sdkChatGroupNameSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("renameChatGroup"),
      groupId: z.string().uuid(),
      name: sdkChatGroupNameSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("deleteChatGroup"),
      groupId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("setChatGroup"),
      sessionId: z.string().uuid(),
      groupId: z.string().uuid().nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("moveChatGroup"),
      groupId: z.string().uuid(),
      targetId: z.string().uuid(),
      position: z.enum(["before", "after"]),
    })
    .strict(),
] as const;
