import { sdkDisplayStatusSchema } from "./sdk-conversation-status";
import { z } from "zod";
export const sdkFeedChangeSchema = z
  .object({
    name: z.string().trim().min(1).max(50).optional(),
    archived: z.boolean().optional(),
    pinned: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length === 1);
export type SdkFeedChange = z.infer<typeof sdkFeedChangeSchema>;
const sdkConversationItemObject = z
  .object({
    id: z.string().regex(/^[1-9]\d*$/),
    projectId: z.string().regex(/^(0|[1-9]\d*)$/),
    name: z.string().max(120),
    pinned: z.boolean(),
    kind: z.enum(["work", "chat"]),
    runtimeSessionId: z.string().uuid().nullable(),
    displayStatus: sdkDisplayStatusSchema.nullable().optional(),
    unread: z.boolean().optional(),
  })
  .strict();
export const sdkConversationItemSchema = sdkConversationItemObject.readonly();
export type SdkConversationItem = z.infer<typeof sdkConversationItemSchema>;
/** SDK 归档 Feed：SDK 是标题与项目的来源，行时间为 SDK 最后一条消息时间。 */
export const sdkArchivedItemSchema = sdkConversationItemObject
  .extend({
    projectName: z.string().max(120).nullable(),
    lastMessageAt: z.string().nullable(),
  })
  .readonly();
export type SdkArchivedItem = z.infer<typeof sdkArchivedItemSchema>;
export const sdkArchiveStateSchema = z.object({
  generation: z.number().int().nonnegative(),
  status: z.enum(["loading", "ready", "error"]),
  total: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  loadingMore: z.boolean(),
}).strict().readonly();
export type SdkArchiveState = z.infer<typeof sdkArchiveStateSchema>;
export const sdkConversationListSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    complete: z.boolean().optional(),
    unavailableFeedIds: z.array(z.string()).max(16).readonly().optional(),
    status: z.enum(["loading", "ready", "error"]),
    items: z.array(sdkConversationItemSchema).readonly(),
    archived: z.array(sdkArchivedItemSchema).readonly(),
    archive: sdkArchiveStateSchema,
  })
  .strict()
  .readonly();
export type SdkConversationList = z.infer<typeof sdkConversationListSchema>;

export const sdkArchiveLoadSchema = z.object({
  mode: z.enum(["initial", "more", "refresh"]),
}).strict().readonly();
export type SdkArchiveLoad = z.infer<typeof sdkArchiveLoadSchema>;
