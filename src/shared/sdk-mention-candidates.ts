import { z } from "zod";
import type { BindingSnapshot } from "./bos-sdk";

export const MENTION_CANDIDATES_CHANNEL = "bosagent:sdk-mention-candidates";
const sdkId = z.string().regex(/^[0-9]+$/).max(64);
export const MAX_CONVERSATION_TITLE_LENGTH = 1024;

export const mentionCandidateSchema = z.object({
  feed_id: sdkId,
  chat_id: sdkId,
  thread_id: z.literal("0"),
  name: z.string().max(MAX_CONVERSATION_TITLE_LENGTH),
  avatar: z.string().max(4096),
  proof: z.string().max(120).optional(),
  chat_work: z.union([z.literal(0), z.literal(1), z.literal(2)]),
}).readonly();

export const mentionCandidatesSchema = z.array(mentionCandidateSchema).max(5).readonly();
export type MentionCandidate = z.infer<typeof mentionCandidateSchema>;

export const mentionCandidatesRequestSchema = z.object({
  keyword: z.string().max(200),
  scope: z.string().max(512),
}).strict();
export type SearchMentionCandidates = (
  request: z.infer<typeof mentionCandidatesRequestSchema>,
) => Promise<z.infer<typeof mentionCandidatesSchema>>;

export function mentionCandidateScope(binding: BindingSnapshot): string {
  return JSON.stringify([binding.phase, binding.pcDeviceId, binding.pcBindingId, binding.dataRevision]);
}
