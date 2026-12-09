import { z } from "zod";

/**
 * A cross-process message carrying a stable dictionary key plus display
 * params. Keys resolve in the renderer against the active UI locale;
 * processes never translate on their own.
 */
export const appMessageSchema = z
  .object({
    key: z.string().min(1).max(120),
    params: z
      .record(
        z.string().min(1).max(60),
        z.union([z.string().max(500), z.number()]),
      )
      .optional(),
  })
  .strict();
export type AppMessage = z.infer<typeof appMessageSchema>;
