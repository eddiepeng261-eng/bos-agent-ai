import { sdkSubagentEntryLocatorSchema } from "./subagent-sdk-history";
import { sdkMediaSchema } from "./sdk-media";
import { z } from "zod";
import { toolCardSchema, turnPartSchema } from "./agent";
import { fileAttachmentSchema, folderAttachmentSchema } from "./attachments";
import { generatedImageRefSchema } from "./generated-image";
import { processStateSchema } from "./sdk-process-message";
import { conversationReferenceRangesSchema } from "./composer-shortcuts";

export const historyEntrySchema = z.object({
  resourceDelivery: z.enum(["preparing", "sending", "failed", "unknown"]).optional(),
  sdkReadPositions: z.array(z.number().int().nonnegative()).readonly().optional(),
  sdkAttachments: z.array(sdkMediaSchema).optional(),
  sdkResponseIds: z.array(z.string()).optional(),
  sdkMedia: sdkMediaSchema.optional(),
  stopped: z.boolean().optional(),
  stoppedBeforeExecution: z.boolean().optional(),
  /** Process-local run ownership supplied by Main, scoped to this session. */
  runtimeGeneration: z.number().int().nonnegative().optional(),
  sdkToolCallId: z.string().optional(),
  sdkSubagent: sdkSubagentEntryLocatorSchema.optional(),
  sdkThreadId: z.string().optional(),
  sdkReplyTo: z.string().optional(),
  /** Main marks the exact SDK user parent of the current runtime reply. */
  sdkActiveReplyParent: z.literal(true).optional(),
  sdkTurnId: z.string().optional(),
  /** Original runtime run_ref carried by the validated SDK process record. */
  sdkRunId: z.string().optional(),
  sdkPartIndex: z.number().int().nonnegative().optional(),
  sdkBatchIndex: z.number().int().positive().optional(),
  sdkPartId: z.string().optional(),
  sdkResponseId: z.string().optional(),
  processState: processStateSchema.optional(),
  processIncomplete: z.boolean().optional(),
  /** Correlation metadata from the original OMP message, not its RPC counter. */
  messageKey: z.string().min(1).max(200).optional(),
  diagnosticEntryRef: z.string().min(1).max(64).optional(),
  tool: toolCardSchema.optional(),
  toolCallIds: z.array(z.string().min(1)).optional(),
  canContinue: z.boolean().optional(),
  id: z.string(),
  parentId: z.string().nullable(),
  kind: z.string(),
  label: z.string(),
  text: z.string(),
  referenceRanges: conversationReferenceRangesSchema.optional(),
  submissionId: z.string().min(1).max(200).optional(),
  thinking: z.string().optional(),
  /** Ordered OMP assistant content parts; absent on older session histories. */
  turnParts: z.array(turnPartSchema).optional(),
  /** 思考耗时（毫秒），由消息开始→落盘的时间跨度近似；无思考时不携带。 */
  thinkingMs: z.number().optional(),
  attachments: z.array(fileAttachmentSchema).optional(),
  /** Work-only local folder references shown beside the sent message. */
  folders: z.array(folderAttachmentSchema).max(10).optional(),
  /** Folder ids whose private local mapping is gone; the card must say so. */
  unavailableFolders: z.array(z.string()).max(10).optional(),
  /** generate_image 身份。字节留在 OMP 会话记录，不进入投影。 */
  generatedImages: z.array(generatedImageRefSchema.extend({
    /** Native source identity; a SDK display row has a different id. */
    entryId: z.string().min(1).max(200).optional(),
  })).max(8).optional(),
  timestamp: z.string(),
  depth: z.number(),
});
