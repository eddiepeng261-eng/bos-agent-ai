import { z } from "zod";

export const responseMessagePrefix = "BOSAGENT_RESPONSE_V1\n";
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const metadata = z.object({
  version: z.literal(1), turn_id: id, response_id: id, part_id: id,
  part_index: z.number().int().safe().nonnegative(),
  batch_index: z.number().int().safe().positive(),
});
const payload = metadata.extend({text: z.string().min(1).max(300_000)}).strict();
export type SdkResponseMessage = z.infer<typeof payload>;
export { payload as responseMessageSchema };

/** Correlation travels inside the existing encrypted text, independently of ext. */
export function encodeResponseMessage(value: unknown, text: string): string {
  return responseMessagePrefix + JSON.stringify(payload.parse({...metadata.parse(value), text}))
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}
export function parseResponseMessage(text: string): SdkResponseMessage | null {
  if (!text.startsWith(responseMessagePrefix) || text.length > 2_000_000) return null;
  try {
    const result = payload.safeParse(JSON.parse(text.slice(responseMessagePrefix.length)));
    return result.success ? result.data : null;
  } catch { return null; }
}

export function responseMetadata(ext: unknown): {
  turnId: string; partIndex: number; responseId: string; partId: string; batchIndex: number;
} | null {
  if (!ext || typeof ext !== "object" || Array.isArray(ext)) return null;
  const result = metadata.safeParse((ext as Record<string, unknown>).bosagent_response);
  if (!result.success) return null;
  const raw = result.data;
  return {turnId: raw.turn_id, partIndex: raw.part_index, responseId: raw.response_id,
    partId: raw.part_id, batchIndex: raw.batch_index};
}
