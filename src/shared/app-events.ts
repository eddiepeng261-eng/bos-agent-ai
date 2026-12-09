import { sdkConversationListSchema } from "./sdk-conversations";
import { z } from "zod";
import type { agentStateSchema as AgentStateSchema } from "./agent";
import { diagnosticsPublicationRefSchema } from "./diagnostics-publication";
import { authSnapshotSchema } from "./auth-types";
import { orchestrationSnapshotSchema } from "./orchestration";
import { computerUseSnapshotSchema } from "./computer-use";
import { agentDeliveryIdSchema } from "./agent-delivery";
import { keepAwakeStatusSchema } from "./settings";

/** Event transport boundary, separate from Agent commands and persisted state. */
export function createAppEventSchema(
  agentStateSchema: typeof AgentStateSchema,
) {
  return z.discriminatedUnion("type", [
    z.object({ type: z.literal("memoryChanged") }).strict(),
    z.object({ type: z.literal("notificationsChanged") }).strict(),
    z.object({ type: z.literal("keepAwakeChanged"), snapshot: keepAwakeStatusSchema }).strict(),
    z.object({ type: z.literal("sdkConversationsChanged"), snapshot: sdkConversationListSchema }).strict(),
    z.object({ type: z.literal("resourceDeliveriesChanged"), sessionId: z.string().uuid() }).strict(),
    z.object({ type: z.literal("doctorChanged") }).strict(),
    z
      .object({
        type: z.literal("notificationActivated"),
        activationId: z.string().uuid(),
      })
      .strict(),
    z.object({
      type: z.literal("agent"),
      state: agentStateSchema,
      publicationRef: diagnosticsPublicationRefSchema.optional(),
      deliveryId: agentDeliveryIdSchema.optional(),
    }),
    z.object({
      type: z.literal("orchestration"),
      snapshot: orchestrationSnapshotSchema,
    }),
    z.object({
      type: z.literal("agentRemoved"),
      sessionId: z.string().uuid(),
    }),
    z.object({ type: z.literal("auth"), snapshot: authSnapshotSchema }),
    z.object({ type: z.literal("scheduledTasksChanged") }).strict(),
    z.object({ type: z.literal("modelConfigChanged") }).strict(),
    z.object({ type: z.literal("mcpConfigChanged") }).strict(),
    z.object({ type: z.literal("skillsChanged") }).strict(),
    z.object({type: z.literal("subagentHistoryChanged"), sessionId: z.string().uuid()}).strict(),
    z.object({
      type: z.literal("workspaceChanged"),
      sessionId: z.string(),
      generation: z.number(),
    }),
    z.object({ type: z.literal("workerError"), message: z.string() }),
    z
      .object({
        type: z.literal("computerUse"),
        snapshot: computerUseSnapshotSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("focusSession"),
        sessionId: z.string().uuid(),
      })
      .strict(),
  ]);
}
