import { z } from "zod";
export const RESOURCE_DELIVERIES_CHANNEL = "bosagent:resource-deliveries";
export const resourceDeliveriesRequestSchema = z.discriminatedUnion("action", [
  z.object({action: z.literal("list"), sessionId: z.string().uuid()}).strict(),
  z.object({action: z.literal("retry"), sessionId: z.string().uuid(), id: z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
]);
export const resourceDeliveriesSchema = z.array(z.object({id: z.string(), phase: z.enum(["preparing", "sending", "complete", "failed", "unknown"]),
  names: z.array(z.string()), updatedAt: z.number()}).strict());
export type ResourceDeliveries = z.infer<typeof resourceDeliveriesSchema>;
