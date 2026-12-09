import { z } from "zod";
import { sessionKindSchema } from "./chat.js";

export const conversationSearchGroupSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("recent") }).strict(),
  z.object({ kind: z.literal("ungrouped") }).strict(),
  z.object({ kind: z.literal("named"), name: z.string().min(1).max(120) }).strict(),
  z.object({ kind: z.literal("folder"), name: z.string().min(1).max(120) }).strict(),
]);

export const conversationSearchRequestSchema = z
  .object({ query: z.string().trim().min(1).max(200), requestId: z.string().uuid().optional() })
  .strict();

export const conversationSearchResultSchema = z
  .object({
    sessionId: z.string().uuid(),
    kind: sessionKindSchema,
    group: conversationSearchGroupSchema,
    name: z.string().max(120),
    firstMessage: z.string().max(300),
    renamed: z.boolean(),
    updatedAt: z.string().datetime(),
  })
  .strict();

export const conversationSearchCancelSchema = z.string().uuid();

export const conversationSearchResponseSchema = z
  .object({
    results: z.array(conversationSearchResultSchema).max(50),
    incomplete: z.boolean(),
  })
  .strict();

export type ConversationSearchRequest = z.infer<typeof conversationSearchRequestSchema>;
export type ConversationSearchGroup = z.infer<typeof conversationSearchGroupSchema>;
export type ConversationSearchResult = z.infer<typeof conversationSearchResultSchema>;
export type ConversationSearchResponse = z.infer<typeof conversationSearchResponseSchema>;
