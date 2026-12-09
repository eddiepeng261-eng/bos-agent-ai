import { z } from "zod";

/** Limits advertised by this connection, distinct from same-id catalog guesses. */
export const modelTokenLimitsSchema = z.object({
  contextWindow: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  maxOutputTokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict();
