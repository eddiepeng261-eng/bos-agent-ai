import { shortcutChoiceSchema } from "./composer-shortcuts";
import { liveAgentActivitySchema } from "./live-agent-activity";
import { createAppEventSchema } from "./app-events";
import { uiRequestSchema } from "./ui-request";
export { uiRequestSchema, uiChoiceSchema, UI_REQUEST_NEXT_QUESTION_VALUE } from "./ui-request";
import { z } from "zod";
import { diagnosticsPublicationRefSchema } from "./diagnostics-publication";
import { userErrorSchema } from "./user-error";
import { diagnosticFailureReferenceSchema } from "./application-errors";
import {
  MAX_ATTACHMENTS,
  attachmentPathSchema,
  fileAttachmentSchema,
  folderAttachmentSchema,
} from "./attachments";
import {
  mcpServerInputSchema,
  mcpSnapshotSchema,
  mcpProbeResultSchema,
} from "./mcp";
import {
  expertCatalogSchema,
  expertCommandSchema,
  expertIdSchema,
} from "./experts";
import {
  marketCatalogSchema,
  marketSceneSchema,
  marketSlugSchema,
} from "./market";
import {
  executionStrategySchema,
  orchestrationSnapshotSchema,
} from "./orchestration";
import { localePreferenceSchema } from "./locale";
import { toolPatchSchema } from "./tool-patch";
import { planDraftSchema } from "./plan";
import { MENTION_LIMIT } from "./mentions";
import { thinkingSchema, configInputSchema, configSchema } from "./model-config";
import { ompModelSelectionSchema } from "./omp-connections";
export { thinkingSchema, configInputSchema, configSchema } from "./model-config";
export const interactionModeSchema = z.enum(["agent", "ask", "plan"]);
const baseToolCardSchema = z.object({
  id: z.string(),
  name: z.string(),
  diagnosticToolRef: z.string().min(1).max(64).optional(),
  diagnosticOrigin: z.enum(["history", "live"]).optional(),
  agentActivity: liveAgentActivitySchema.optional(),
  args: z.string(),
  /** Display-only SDK tool summary; never reconstructed arguments. */
  summary: z.string().min(1).refine((text) => text.length <= 2000).optional(),
  mutationPaths: z.array(z.string().min(1).max(4096)).optional(),
  output: z.string(),
  status: z.enum(["pending", "running", "done", "error", "unknown"]),
  startedAt: z.number(),
  elapsedMs: z.number(),
  patch: toolPatchSchema.optional(),
  computerUse: z
    .object({
      sessionId: z.string().uuid().optional(),
      targetId: z.string().uuid().optional(),
      observationId: z.string().uuid().optional(),
      artifactId: z.string().uuid().optional(),
      url: z.string().max(4096).optional(),
      title: z.string().max(300).optional(),
      action: z.string().max(40).optional(),
    })
    .strict()
    .optional(),
});
export const toolCardSchema = baseToolCardSchema.extend({
  subagentTools: z.array(baseToolCardSchema).max(20).optional(),
});
export const turnPartSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    text: z.string(),
    thinking: z.string(),
    messageId: z.string().min(1).max(200).optional(),
    messageKey: z.string().min(1).max(200).optional(),
    /** Original OMP content-array position; stable while this block streams. */
    contentIndex: z.number().int().nonnegative().optional(),
    /** Verified lifecycle boundary that begins this display-only content slice. */
    activitySliceId: z.string().uuid().optional(),
    timestamp: z.string().max(100).optional(),
    diagnosticMessageRef: z.string().min(1).max(64).optional(),
  }),
  z.object({
    type: z.literal("tools"),
    ids: z.array(z.string()),
    // Source tool-call IDs used to match the live boundary against persisted
    // history when projection replaces a native tool with display-only cards.
    historyIds: z.array(z.string()).optional(),
  }),
]);
const promptPreviewSchema = z.object({
  requestId: z.string().uuid(),
  text: z.string().max(100000),
  attachments: z.array(fileAttachmentSchema).max(MAX_ATTACHMENTS),
  folders: z.array(folderAttachmentSchema).max(MAX_ATTACHMENTS),
}).strict();

export const agentStateSchema = z.object({
  generation: z.number(),
  sequence: z.number(),
  sessionId: z.string().nullable(),
  runId: z.string().nullable(),
  runStartedAt: z.number().nullable(),
  /** Retained through settlement to reconcile this run against native history. */
  turnStartedAt: z.number().nullable().default(null),
  status: z.enum([
    "idle",
    "starting",
    "running",
    "waiting_input",
    "stopping",
    "retrying",
    "compacting",
    "failed",
    "stopped",
    "settled",
  ]),
  admission: z
    .object({
      requestId: z.string().uuid(),
      revision: z.number().int().nonnegative(),
      reason: z.enum(["preparing", "recovered"]),
      waiting: z.boolean().default(false),
      text: z.string().max(100000),
      attachments: z.array(fileAttachmentSchema).max(MAX_ATTACHMENTS),
      folders: z.array(folderAttachmentSchema).max(MAX_ATTACHMENTS).default([]),
    })
    .strict()
    .nullable()
    .default(null),
  lastAdmissionRequestId: z.string().uuid().nullable().default(null),
  /** A start rejected before a user message exists. Retires only this request's preview. */
  modelUnavailableRequestId: z.string().uuid().optional(),
  /** The current phone submission while the SDK history catches up. */
  remotePrompt: promptPreviewSchema.optional(),
  /** Local input shown until the SDK history confirms a capacity-rejected turn. */
  capacityPrompt: promptPreviewSchema.optional(),
  busy: z.boolean(),
  // null means this state does not represent a prompt awaiting a final reply.
  finalReplyReceived: z.boolean().nullable(),
  stoppedBeforeExecution: z.boolean().optional(),
  text: z.string(),
  thinkingText: z.string(),
  // 当前思考段开始时间与本轮累计耗时；Renderer 用它们逐秒展示。
  thinkingStartedAt: z.number().nullable(),
  thinkingMs: z.number(),
  tools: z.array(toolCardSchema),
  turnParts: z.array(turnPartSchema),
  /** Last completed reply retained until the workspace history catches up. */
  carryoverParts: z.array(turnPartSchema),
  carryoverRun: z
    .object({
      generation: z.number(),
      startedAt: z.number(),
      endedAt: z.number(),
      stopped: z.boolean().optional(),
    })
    .strict()
    .nullable()
    .default(null),
  /** Assistant messages emitted during one native activity. */
  turnGroups: z.array(z.array(turnPartSchema)),
  /** Queue entries already delivered to OMP, retained until history catches up. */
  deliveredUsers: z
    .array(
      z
        .object({
          messageId: z.string().min(1).max(200),
          queueId: z.string().min(1).optional(),
          messageKey: z.string().min(1).max(200).optional(),
          text: z.string().max(300_000),
          attachments: z.array(fileAttachmentSchema).max(MAX_ATTACHMENTS),
          folders: z
            .array(folderAttachmentSchema)
            .max(MAX_ATTACHMENTS)
            .default([]),
          /** Number of assistant groups that preceded this message at delivery time. */
          afterGroup: z.number().int().nonnegative(),
        })
        .strict(),
    )
    .max(64)
    .default([]),
  inFlightToolCallIds: z.array(z.string()),
  error: z.string().nullable(),
  steering: z.array(z.string()),
  followUp: z.array(z.string()),
  queuedMessages: z.array(
    z.object({
      id: z.string().min(1),
      kind: z.enum(["steer", "followUp"]),
      text: z.string(),
      withdrawable: z.boolean(),
      attachments: z.array(fileAttachmentSchema),
      folders: z.array(folderAttachmentSchema).max(MAX_ATTACHMENTS).default([]),
    }),
  ),
  queuePaused: z.boolean(),
  queueRevision: z.number().int().nonnegative().default(0),
  ui: z.array(uiRequestSchema),
  notices: z.array(z.union([
    z.string(),
    z.object({ message: z.string(), diagnostic: diagnosticFailureReferenceSchema }).strict(),
    z.object({ kind: z.literal("computer_busy"), message: z.string() }).strict(),
  ])),
  model: z.string().nullable(),
  thinking: z.string(),
  editorText: z.string().nullable(),
  mode: interactionModeSchema,
  strategy: executionStrategySchema,
  planDraft: planDraftSchema.nullable(),
});
const target = { sessionId: z.string().uuid() };
const attachments = {
  shortcuts: z.array(shortcutChoiceSchema).max(40).optional(),
  attachmentIds: z.array(z.string().uuid()).max(MAX_ATTACHMENTS).optional(),
  /** Local folder references admitted by Main; display metadata only. */
  folderIds: z.array(z.string().uuid()).max(MAX_ATTACHMENTS).optional(),
  // Filled only by the main process after it resolves a selected-file token.
  attachmentPaths: z
    .array(attachmentPathSchema)
    .max(MAX_ATTACHMENTS)
    .optional(),
  mentionPaths: z
    .array(z.string().min(1).max(4096))
    .max(MENTION_LIMIT)
    .optional(),
};
export const agentCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("state") }).strict(),
  z.object({ action: z.literal("config") }).strict(),
  z.object({
    action: z.literal("setThinking"),
    sessionId: z.string().uuid().optional(),
    provider: z.string().min(1).max(120),
    model: z.string().min(1).max(200),
    thinking: thinkingSchema,
    revision: z.string().min(1).max(128),
  }).strict(),
  z
    .object({ action: z.literal("saveConfig"), config: configInputSchema })
    .strict(),
  z
    .object({
      action: z.literal("savePermissions"),
      sessionId: z.string().uuid(),
      revision: z.string().min(1).max(128),
      tools: configInputSchema.shape.tools,
      localExecutionAccepted: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal("selectModel"),
      ...target,
      provider: z.string().min(1).max(120),
      model: z.string().min(1).max(200),
      revision: z.string().min(1).max(128),
    })
    .strict(),
  z
    .object({
      // A new conversation is a renderer-only draft until its first prompt.
      // It still needs to choose the model that will become its default.
      action: z.literal("setDefaultModel"),
      provider: z.string().min(1).max(120),
      model: z.string().min(1).max(200),
      revision: z.string().min(1).max(128),
    })
    .strict(),
  z
    .object({
      action: z.literal("setImageModel"),
      provider: z.string().min(1).max(120),
      /** `null` clears the image role for this connection. */
      model: z.string().min(1).max(200).nullable(),
      revision: z.string().min(1).max(128),
    })
    .strict(),
  z
    .object({
      action: z.literal("saveKey"),
      provider: z.string().min(1).max(120),
      key: z.string().max(20000),
    })
    .strict(),
  z
    .object({
      action: z.literal("saveRawConfig"),
      file: z.enum(["settings", "models"]),
      text: z.string().max(2_000_000),
      revision: z.string(),
    })
    .strict(),
  z.object({ action: z.literal("mcpConfig") }).strict(),
  z
    .object({
      action: z.literal("saveMcpServer"),
      server: mcpServerInputSchema,
      revision: z.string().min(1).max(128),
    })
    .strict(),
  z
    .object({
      action: z.literal("deleteMcpServer"),
      name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
      revision: z.string().min(1).max(128),
    })
    .strict(),
  z
    .object({
      action: z.literal("setMcpServerEnabled"),
      name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
      enabled: z.boolean(),
      revision: z.string().min(1).max(128),
    })
    .strict(),
  z
    .object({
      action: z.literal("testMcpServer"),
      server: mcpServerInputSchema.optional(),
      name: z
        .string()
        .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
        .optional(),
    })
    .strict()
    .refine((value) => !!value.server || !!value.name, {
      message: "测试连接需要服务器表单或已保存的名称。",
    }),
  z
    .object({
      action: z.literal("mcpOAuthLogin"),
      name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
      /** Resolved UI locale; only localizes the OAuth callback page. */
      locale: localePreferenceSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("mcpOAuthLogout"),
      name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
    })
    .strict(),
  z
    .object({
      action: z.literal("mcpOAuthCancel"),
      name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
    })
    .strict(),
  z.object({ action: z.literal("experts") }).strict(),
  z
    .object({
      action: z.literal("saveExpert"),
      command: expertCommandSchema.refine((value) => value.action !== "list", {
        message: "专家列表请使用 experts 命令。",
      }),
    })
    .strict(),
  // 市场动作在 main 进程拦截执行（网络不进 worker），见 main/ipc.ts。
  z
    .object({
      action: z.literal("marketBrowse"),
      scene: marketSceneSchema.nullable(),
      refresh: z.boolean().optional(),
    })
    .strict(),
  z
    .object({ action: z.literal("marketDetail"), slug: marketSlugSchema })
    .strict(),
  z
    .object({
      action: z.literal("marketInstall"),
      slug: marketSlugSchema,
      confirmedReadOnly: z.literal(true),
    })
    .strict(),
  z
    .object({ action: z.literal("marketUninstall"), id: expertIdSchema })
    .strict(),
  z
    .object({
      action: z.literal("prompt"),
      ...target,
      requestId: z.string().uuid().optional(),
      text: z.string().max(100000),
      mode: interactionModeSchema.optional(),
      strategy: executionStrategySchema.optional(),
      expertId: expertIdSchema.nullable().optional(),
      rejectIfBusy: z.literal(true).optional(),
      queueDisposition: z.enum(["clear", "keep"]).optional(),
      expectedQueueRevision: z.number().int().nonnegative().optional(),
      ...attachments,
    })
    .strict(),
  z
    .object({
      action: z.literal("steer"),
      ...target,
      queueId: z.string().min(1).max(100).optional(),
      text: z.string().max(100000),
      mode: interactionModeSchema.optional(),
      strategy: executionStrategySchema.optional(),
      ...attachments,
    })
    .strict(),
  z
    .object({
      action: z.literal("followUp"),
      ...target,
      queueId: z.string().min(1).max(100).optional(),
      text: z.string().max(100000),
      mode: interactionModeSchema.optional(),
      strategy: executionStrategySchema.optional(),
      ...attachments,
    })
    .strict(),
  z
    .object({
      action: z.literal("interjectQueued"),
      ...target,
      queueId: z.string().min(1).max(100),
      expectedRunId: z.string().uuid(),
      expectedGeneration: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("sendQueued"),
      ...target,
      queueId: z.string().min(1).max(100),
      expectedQueueRevision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("withdrawQueued"),
      ...target,
      queueId: z.string().min(1).max(100),
    })
    .strict(),
  z
    .object({
      action: z.literal("cancelAdmission"),
      ...target,
      requestId: z.string().uuid(),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("stop"),
      sessionId: z.string().uuid(),
      runId: z.string().uuid().nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("navigate"),
      ...target,
      entryId: z.string().min(1),
    })
    .strict(),
  z
    .object({
      action: z.literal("fork"),
      ...target,
      entryId: z.string().min(1),
      position: z.enum(["before", "at"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("respond"),
      sessionId: z.string().uuid().optional(),
      id: z.string().uuid(),
      generation: z.number(),
      value: z.union([z.string(), z.boolean(), z.null()]),
    })
    .strict(),
  z.object({ action: z.literal("compact"), ...target }).strict(),
]).superRefine((command, context) => {
  if (
    (command.action === "prompt" ||
      command.action === "steer" ||
      command.action === "followUp") &&
    !command.text.trim() &&
    !(
      command.attachmentIds?.length ||
      command.attachmentPaths?.length ||
      command.folderIds?.length
    )
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "消息不能为空。",
      path: ["text"],
    });
  }
});
export const agentResultSchema = z.object({
  state: agentStateSchema,
  states: z.record(z.string(), agentStateSchema),
  publicationRef: diagnosticsPublicationRefSchema.optional(),
  publications: z.record(z.string().max(200), diagnosticsPublicationRefSchema).optional(),
  config: configSchema.optional(),
  sessionModelSelection: z.object({
    sessionId: z.string().uuid(),
    modelSelection: ompModelSelectionSchema,
    updatedAt: z.string(),
  }).optional(),
  mcp: mcpSnapshotSchema.optional(),
  mcpProbe: mcpProbeResultSchema.optional(),
  experts: expertCatalogSchema.optional(),
  expertsMarket: marketCatalogSchema.optional(),
  orchestration: orchestrationSnapshotSchema.optional(),
});
/** Invoke transports do not preserve custom Error fields. Keep expected
 * command failures in the typed result instead of Electron's error wrapper. */
export const agentIpcResultSchema = z.union([
  agentResultSchema,
  z.object({ error: userErrorSchema }).strict(),
]);

export const appEventSchema = createAppEventSchema(agentStateSchema);
export type AgentCommand = z.infer<typeof agentCommandSchema>;
export type AgentState = z.infer<typeof agentStateSchema>;
export type AgentResult = z.infer<typeof agentResultSchema>;
export type ConfigInput = z.infer<typeof configInputSchema>;
export type AppConfig = z.infer<typeof configSchema>;
export type InteractionMode = z.infer<typeof interactionModeSchema>;
/** New chats and restored idle runners start in Agent with mutations gated by
 *  the composer chip (请求批准). Ask/Plan remain explicit read-only choices. */
export const DEFAULT_INTERACTION_MODE: InteractionMode = "agent";

/** Composer mode: keep an in-session choice; restore Plan from the last run;
 *  do not keep Ask just because that used to be the product default. */
export function resolveInteractionMode(
  local: InteractionMode | undefined,
  restored: InteractionMode | undefined,
): InteractionMode {
  if (local) return local;
  if (restored === "plan") return "plan";
  return DEFAULT_INTERACTION_MODE;
}
export type AppEvent = z.infer<typeof appEventSchema>;
export type UiRequest = z.infer<typeof uiRequestSchema>;
export type ToolCard = z.infer<typeof toolCardSchema>;
export type TurnPart = z.infer<typeof turnPartSchema>;

/** Renderer views only: Main's schema-inferred JSON DTOs remain writable. */
type AgentJsonView<T> = T extends object
  ? { readonly [Key in keyof T]: AgentJsonView<T[Key]> }
  : T;
export type AgentStateView = AgentJsonView<AgentState>;
export type ToolCardView = AgentJsonView<ToolCard>;
export type TurnPartView = AgentJsonView<TurnPart>;
export type UiRequestView = AgentJsonView<UiRequest>;
export function summarizeToolArgs(args: string): string {
  if (!args.trim()) return "";
  try {
    const parsed: unknown = JSON.parse(args);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.entries(parsed as Record<string, unknown>)
        .filter(([key]) => key !== "__parseError" && key !== "__rawJson")
        .slice(0, 3)
        .map(([key, value]) => {
          const text =
            typeof value === "string"
              ? value
              : (JSON.stringify(value) ?? String(value));
          return `${key}: ${text.replace(/\s+/g, " ").slice(0, 48)}`;
        })
        .join(" · ");
    }
  } catch {
    /* keep a short fallback */
  }
  return args.replace(/\s+/g, " ").slice(0, 80);
}
export function initialAgentState(): AgentState {
  return {
    generation: 0,
    sequence: 0,
    sessionId: null,
    runId: null,
    runStartedAt: null,
    turnStartedAt: null,
    status: "idle",
    busy: false,
    finalReplyReceived: null,
    text: "",
    thinkingText: "",
    thinkingStartedAt: null,
    thinkingMs: 0,
    tools: [],
    turnParts: [],
    carryoverParts: [],
    carryoverRun: null,
    turnGroups: [],
    deliveredUsers: [],
    inFlightToolCallIds: [],
    error: null,
    steering: [],
    followUp: [],
    queuedMessages: [],
    admission: null,
    lastAdmissionRequestId: null,
    queuePaused: false,
    queueRevision: 0,
    ui: [],
    notices: [],
    model: null,
    thinking: "off",
    editorText: null,
    mode: DEFAULT_INTERACTION_MODE,
    strategy: "single",
    planDraft: null,
  };
}
export function idleForSession(sessionId: string | null): AgentState {
  return { ...initialAgentState(), sessionId };
}

/** Length- and index-paired shallow array comparison; reuses a shared
 * skeleton for all value-equality helpers below (agent + chat reuse). */
export function sameBy<T>(
  a: readonly T[],
  b: readonly T[],
  equal: (x: T, y: T) => boolean,
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++)
    if (!equal(a[index]!, b[index]!)) return false;
  return true;
}

/** Agent JSON only. Equal-sequence presentation updates can change nested
 * metadata without revising the runner state; reject only actual duplicates. */
function sameAgentJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++)
      if (!sameAgentJson(left[index], right[index])) return false;
    return true;
  }
  if (Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  for (const key in a) {
    if (!Object.prototype.hasOwnProperty.call(a, key)) continue;
    if (
      !Object.prototype.hasOwnProperty.call(b, key) ||
      !sameAgentJson(a[key], b[key])
    )
      return false;
  }
  for (const key in b)
    if (
      Object.prototype.hasOwnProperty.call(b, key) &&
      !Object.prototype.hasOwnProperty.call(a, key)
    )
      return false;
  return true;
}

/** IPC clones unchanged cards; include patch, subagent and browser metadata. */
export function sameToolCard(a: ToolCardView, b: ToolCardView): boolean {
  return sameAgentJson(a, b);
}

function sameTurnPart(x: TurnPart, y: TurnPart): boolean {
  if (x.type !== y.type) return false;
  if (x.type === "text" && y.type === "text")
    return (
      x.text === y.text &&
      x.thinking === y.thinking &&
      x.messageId === y.messageId &&
      x.messageKey === y.messageKey &&
      x.contentIndex === y.contentIndex &&
      x.activitySliceId === y.activitySliceId &&
      x.timestamp === y.timestamp &&
      x.diagnosticMessageRef === y.diagnosticMessageRef
    );
  return (
    x.type === "tools" &&
    y.type === "tools" &&
    sameBy(x.ids, y.ids, (m, n) => m === n) &&
    sameAgentJson(x.historyIds, y.historyIds)
  );
}

function sameTurnGroups(left: TurnPart[][], right: TurnPart[][]): boolean {
  return sameBy(left, right, (a, b) => sameBy(a, b, sameTurnPart));
}

// IPC 每次发布都是 structuredClone 的新对象图。memo 化的消息行按引用比较
// props（parts/approvals 等），若不复用旧引用，每个流式 token 都会击穿全部
// 历史行的 memo。这里对内容未变的数组字段复用 previous 的引用；值变化才
// 换新。只覆盖被 memo 子树消费的字段，其余字段照常取 next。
function stabilizeAgentState(
  previous: AgentState,
  next: AgentState,
): AgentState {
  const ui = sameBy(previous.ui, next.ui, sameAgentJson)
    ? previous.ui
    : next.ui;
  const tools = sameBy(previous.tools, next.tools, sameToolCard)
    ? previous.tools
    : next.tools;
  const turnParts = sameBy(previous.turnParts, next.turnParts, sameTurnPart)
    ? previous.turnParts
    : next.turnParts;
  const turnGroups = sameTurnGroups(previous.turnGroups, next.turnGroups)
    ? previous.turnGroups
    : next.turnGroups;
  const deliveredUsers = sameBy(
    previous.deliveredUsers,
    next.deliveredUsers,
    sameAgentJson,
  )
    ? previous.deliveredUsers
    : next.deliveredUsers;
  const inFlightToolCallIds = sameBy(
    previous.inFlightToolCallIds,
    next.inFlightToolCallIds,
    (p, q) => p === q,
  )
    ? previous.inFlightToolCallIds
    : next.inFlightToolCallIds;
  const queuedMessages = sameBy(
    previous.queuedMessages,
    next.queuedMessages,
    (a, b) =>
      a.id === b.id &&
      a.kind === b.kind &&
      a.text === b.text &&
      a.withdrawable === b.withdrawable &&
      sameBy(
        a.attachments,
        b.attachments,
        (x, y) => x.id === y.id && x.name === y.name && x.size === y.size,
      ) &&
      sameBy(
        a.folders,
        b.folders,
        (x, y) => x.id === y.id && x.name === y.name && x.access === y.access,
      ),
  )
    ? previous.queuedMessages
    : next.queuedMessages;
  if (
    ui === next.ui &&
    tools === next.tools &&
    turnParts === next.turnParts &&
    turnGroups === next.turnGroups &&
    deliveredUsers === next.deliveredUsers &&
    inFlightToolCallIds === next.inFlightToolCallIds &&
    queuedMessages === next.queuedMessages
  )
    return next;
  return {
    ...next,
    ui,
    tools,
    turnParts,
    turnGroups,
    deliveredUsers,
    inFlightToolCallIds,
    queuedMessages,
  };
}

export function mergeAgentState(
  previous: AgentState | undefined,
  next: AgentState,
): AgentState {
  if (!previous) return next;
  if (next.sequence < previous.sequence) return previous;
  if (next.sequence === previous.sequence && sameAgentJson(previous, next))
    return previous;
  return stabilizeAgentState(previous, next);
}
export function failBusyAgents(
  states: Record<string, AgentState>,
  message: string,
): Record<string, AgentState> {
  const next = { ...states };
  for (const [sessionId, state] of Object.entries(next)) {
    if (!state.busy) continue;
    next[sessionId] = {
      ...state,
      busy: false,
      status: "failed",
      ui: [],
      text: "",
      thinkingText: "",
      error: message,
      sequence: state.sequence + 1,
    };
  }
  return next;
}
export function busyAgentStates(
  states: Record<string, AgentState>,
): AgentState[] {
  return Object.values(states).filter((state) => state.busy);
}
