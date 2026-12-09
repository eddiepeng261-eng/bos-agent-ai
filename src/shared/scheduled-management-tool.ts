import { z } from "zod";

const target = {
  taskId: z.string().uuid(),
  expectedVersion: z.number().int().min(1),
};
// Function tools need an object at the JSON Schema root. Required targets are
// validated by the discriminated runtime schema below, after tool dispatch.
export const scheduledManagementToolInputSchema = z
  .object({
    action: z.enum(["list", "pause", "resume", "stop", "delete"]),
    taskId: target.taskId.optional(),
    expectedVersion: target.expectedVersion.optional(),
    runId: z.string().uuid().optional(),
  })
  .strict();
/** Management is deliberately narrower than the renderer's full editor API. */
export const scheduledManagementParamsSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("pause"), ...target }).strict(),
  z.object({ action: z.literal("resume"), ...target }).strict(),
  z.object({ action: z.literal("delete"), ...target }).strict(),
  z
    .object({ action: z.literal("stop"), ...target, runId: z.string().uuid() })
    .strict(),
]);
export type ScheduledManagementParams = z.infer<
  typeof scheduledManagementParamsSchema
>;
