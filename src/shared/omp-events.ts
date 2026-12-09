import { z } from "zod";
import { turnPartSchema } from "./agent";
import { ompModelSelectionSchema, ompSavedModelSelectionSchema } from "./omp-connections";
import { ompMessageBlockSchema } from "./omp-message-block";

export const ompPermissionProfileSchema = z.enum(["default", "ask", "plan"]);
export const ompCreateSessionRequestSchema = z.object({ permissionProfile: ompPermissionProfileSchema, modelSelection: ompModelSelectionSchema }).strict();
export const ompPromptRequestSchema = z.object({
  sessionId: z.string().uuid(),
  message: z.string().min(1).max(900_000),
}).strict();
export const ompStopSessionRequestSchema = z.object({ sessionId: z.string().uuid() }).strict();
export const ompResumeSessionRequestSchema = z.object({ sessionId: z.string().uuid(), modelSelection: ompModelSelectionSchema.optional() }).strict();
export const ompRenameSessionRequestSchema = z.object({ sessionId: z.string().uuid(), title: z.string().trim().min(1).max(120) }).strict();
export const ompArchiveSessionRequestSchema = z.object({ sessionId: z.string().uuid(), archived: z.boolean() }).strict();
export const ompUiResponseRequestSchema = z.discriminatedUnion("method", [
  z.object({ sessionId: z.string().uuid(), requestId: z.string().min(1).max(200), method: z.literal("confirm"), confirmed: z.boolean() }).strict(),
  z.object({ sessionId: z.string().uuid(), requestId: z.string().min(1).max(200), method: z.literal("select"), value: z.string().max(10_000) }).strict(),
  z.object({ sessionId: z.string().uuid(), requestId: z.string().min(1).max(200), method: z.literal("input"), value: z.string().max(100_000) }).strict(),
  z.object({ sessionId: z.string().uuid(), requestId: z.string().min(1).max(200), method: z.literal("cancel") }).strict(),
]);
export const ompHistoryRequestSchema = z.object({ sessionId: z.string().uuid() }).strict();
export const ompBranchRequestSchema = z.object({ sessionId: z.string().uuid(), entryId: z.string().min(1).max(200) }).strict();
export const ompSessionSummarySchema = z.object({
  sessionId: z.string().uuid(),
  title: z.string().min(1).max(120),
  permissionProfile: ompPermissionProfileSchema,
  modelSelection: ompSavedModelSelectionSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  archivedAt: z.string().datetime().optional(),
}).strict();
export const ompHistoryMessageSchema = z.object({
  entryId: z.string().min(1).max(200).optional(),
  role: z.enum(["user", "assistant"]),
  text: z.string().max(100_000),
  timestamp: z.number().finite().optional(),
}).strict();
export const ompHistoryReplySchema = z.object({
  leafId: z.string().max(200).nullable(),
  messages: z.array(ompHistoryMessageSchema).max(100),
}).strict();

const sessionIdSchema = z.string().uuid();
const runtimeUiRequestSchema = z.object({
  sessionId: sessionIdSchema,
  type: z.literal("runtime.ui-request"),
  requestId: z.string().min(1).max(200),
  method: z.enum(["confirm", "select", "input", "editor"]),
  title: z.string().max(500),
  message: z.string().max(4000).optional(),
  placeholder: z.string().max(500).optional(),
  prefill: z.string().max(20_000).optional(),
  options: z.array(z.string().max(500)).max(64).optional(),
  selectionMarker: z.enum(["radio", "checkbox"]).optional(),
  checkedIndices: z.array(z.number().int().nonnegative()).max(64).optional(),
  markableCount: z.number().int().nonnegative().max(64).optional(),
  canGoForward: z.boolean().optional(),
  helpText: z.string().max(2000).optional(),
  toolCallId: z.string().min(1).max(200).optional(),
  toolName: z.string().min(1).max(200).optional(),
  providerSafety: z.boolean().optional(),
  nativeSubagentId: z.string().min(1).max(200).optional(),
  approvalArgs: z.string().max(200_000).optional(),
}).strict();
const runtimeMessageSchema = z.object({
  sessionId: sessionIdSchema,
  type: z.literal("runtime.message"),
  phase: z.enum(["start", "update", "end"]),
  messageId: z.string().min(1).max(200),
  messageKey: z.string().min(1).max(200).optional(),
  role: z.enum(["user", "assistant"]),
  text: z.string().max(300_000),
  queueKind: z.enum(["steer", "followUp"]).optional(),
  parts: z.array(turnPartSchema).max(100).optional(),
  blocks: z.array(ompMessageBlockSchema).max(100).optional(),
  contentIndex: z.number().int().nonnegative().optional(),
  textPhase: z.enum(["text_start", "text_delta", "text_end"]).optional(),
  thinkingPhase: z.enum(["thinking_start", "thinking_delta", "thinking_end"]).optional(),
  finalReply: z.boolean().optional(),
  stopReason: z.enum(["error"]).optional(),
  error: z.string().max(2000).optional(),
}).strict();
const runtimeToolSchema = z.object({
  sessionId: sessionIdSchema,
  type: z.literal("runtime.tool"),
  phase: z.enum(["start", "update", "end"]),
  callId: z.string().max(200).optional(),
  name: z.string().max(200).optional(),
  args: z.string().max(100_000).optional(),
  mutationPaths: z.array(z.string().min(1).max(4096)).max(100).optional(),
  output: z.string().max(300_000).optional(),
  isError: z.boolean().optional(),
  detailTruncated: z.boolean().optional(),
  browserImages: z.array(z.object({
    mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
    data: z.string().max(2_000_000),
  }).strict()).max(8).optional(),
}).strict();
const runtimeSubagentSchema = z.object({
  sessionId: sessionIdSchema,
  type: z.literal("runtime.subagent"),
  nativeId: z.string().min(1).max(200),
  index: z.number().int().nonnegative(),
  agent: z.string().min(1).max(120),
  status: z.enum(["started", "pending", "running", "completed", "failed", "aborted"]),
  parentToolCallId: z.string().min(1).max(200).optional(),
  description: z.string().max(180).optional(),
  task: z.string().max(20_000).optional(),
  currentTool: z.string().max(200).optional(),
  output: z.string().max(12_000).optional(),
}).strict();
export const ompRuntimeEventSchema = z.discriminatedUnion("type", [
  runtimeUiRequestSchema,
  z.object({ sessionId: sessionIdSchema, type: z.literal("runtime.ui-cancel"), requestId: z.string().min(1).max(200) }).strict(),
  runtimeMessageSchema,
  z.object({ sessionId: sessionIdSchema, type: z.literal("runtime.command-output"), text: z.string().max(300_000) }).strict(),
  z.object({ sessionId: sessionIdSchema, type: z.literal("runtime.settled") }).strict(),
  z.object({ sessionId: sessionIdSchema, type: z.literal("runtime.prompt-result"), status: z.enum(["completed", "aborted", "error"]), requestId: z.string().optional(), agentInvoked: z.boolean().optional(), sessionSettled: z.boolean().optional(), error: z.string().max(2000).optional() }).strict(),
  z.object({ sessionId: sessionIdSchema, type: z.literal("runtime.activity"), activity: z.enum(["started", "ended"]) }).strict(),
  runtimeToolSchema,
  runtimeSubagentSchema,
  z.object({ sessionId: sessionIdSchema, type: z.literal("runtime.status"), status: z.enum(["ready", "interrupted", "diagnostic", "memory-recall-unavailable"]), reason: z.enum(["user_stop", "process_failure"]).optional(), message: z.string().max(2000).optional() }).strict(),
]);

export type OmpPermissionProfile = z.infer<typeof ompPermissionProfileSchema>;
export type OmpCreateSessionRequest = z.infer<typeof ompCreateSessionRequestSchema>;
export type OmpPromptRequest = z.infer<typeof ompPromptRequestSchema>;
export type OmpStopSessionRequest = z.infer<typeof ompStopSessionRequestSchema>;
export type OmpRenameSessionRequest = z.infer<typeof ompRenameSessionRequestSchema>;
export type OmpArchiveSessionRequest = z.infer<typeof ompArchiveSessionRequestSchema>;
export type OmpUiResponseRequest = z.infer<typeof ompUiResponseRequestSchema>;
export type OmpHistoryMessage = z.infer<typeof ompHistoryMessageSchema>;
export type OmpHistoryReply = z.infer<typeof ompHistoryReplySchema>;
export type OmpSessionSummary = z.infer<typeof ompSessionSummarySchema>;
export type OmpRuntimeEvent = z.infer<typeof ompRuntimeEventSchema>;
