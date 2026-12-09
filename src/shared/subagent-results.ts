import { z } from "zod";

// A transfer page, not a result-size limit. Loading subsequent pages does not
// call a model or place the text into any model's context.
export const SUBAGENT_RESULT_PAGE_BYTES = 64 * 1024;
export const subagentResultBodySchema = z.object({
  version: z.string().min(1).max(128),
  byteLength: z.number().int().nonnegative().safe(),
}).strict();
export const readSubagentResultSchema = z.object({
  action: z.literal("readResult"),
  workflowId: z.string().uuid(),
  taskId: z.string().uuid(),
  attemptId: z.string().uuid(),
  offset: z.number().int().nonnegative().safe().default(0),
  direction: z.enum(["after", "before"]).default("after"),
  version: z.string().min(1).max(128).optional(),
}).strict();
export const subagentResultPageSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("page"),
    ...subagentResultBodySchema.shape,
    offset: z.number().int().nonnegative().safe(),
    nextOffset: z.number().int().nonnegative().safe().nullable(),
    text: z.string().max(SUBAGENT_RESULT_PAGE_BYTES)
      .refine(text => new TextEncoder().encode(text).byteLength <= SUBAGENT_RESULT_PAGE_BYTES),
  }).strict(),
  z.object({ kind: z.literal("unavailable") }).strict(),
]);
export type ReadSubagentResult = Readonly<z.input<typeof readSubagentResultSchema>>;
export type SubagentResultPage = Readonly<z.infer<typeof subagentResultPageSchema>>;
export type SubagentResultBody = Readonly<z.infer<typeof subagentResultBodySchema>>;
