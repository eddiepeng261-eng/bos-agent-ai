import { z } from "zod";
import { mentionCandidateSchema } from "./sdk-mention-candidates";
import { shortcutChoiceSchema } from "./composer-shortcuts";

export const CONVERSATION_REFERENCE_CHANNEL = "bosagent:prepare-conversation-reference";
export const prepareConversationReferenceSchema = z.object({
  source: mentionCandidateSchema,
  scope: z.string().max(512),
  targetSessionId: z.string().uuid().optional(),
}).strict();
export const conversationReferenceChoiceSchema = shortcutChoiceSchema.extend({
  kind: z.literal("conversation"),
  id: z.string().uuid(),
});

export const referenceReadSchema = z.object({
  ref: z.string().uuid(),
  view: z.enum(["recent", "search", "transcript", "summary"]).default("recent"),
  query: z.string().trim().min(1).max(200).optional(),
  cursor: z.number().int().nonnegative().max(100_000).optional(),
}).strict();
