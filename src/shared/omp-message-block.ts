import { z } from "zod";

const contentIndex = z.number().int().nonnegative();
const truncated = z.boolean().optional();
/** Native content identity for synchronization; display parts may be grouped. */
export const ompMessageBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("thinking"), contentIndex, text: z.string().max(300_000), truncated, summary: z.literal(true).optional() }).strict(),
  z.object({ type: z.literal("text"), contentIndex, text: z.string().max(300_000), truncated }).strict(),
  z.object({ type: z.literal("tool"), contentIndex, callId: z.string().min(1).max(200) }).strict(),
]);
export type OmpMessageBlock = z.infer<typeof ompMessageBlockSchema>;
