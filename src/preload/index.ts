import { applicationDiagnosticsBridge } from "./application-diagnostics";
import { observePreloadFailures } from "./failure-observer";
import { siteIconBridge } from "./site-icons";
import { ACCOUNT_QUOTA_CHANNEL, accountQuotaRequestSchema, accountQuotaSnapshotSchema } from "../shared/account-quota";
import { USAGE_CHANGED_CHANNEL, USAGE_READ_CHANNEL, usageReadSchema } from "../shared/usage";
import { encodeAgentCommand } from "./agent-command";
import { workspaceFileCommandSchema, workspaceFileResultSchema } from "../shared/workspace-files.js";
import { figmaCommandSchema, figmaResultSchema } from "../shared/figma";
import { proxyCommandSchema, proxyTestResultSchema } from "../shared/proxy";
import {
  notificationCommandSchema,
  notificationResultSchema,
} from "../shared/notifications";
import { skillCommandSchema, skillResultSchema } from "../shared/skills";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import { IPC_CHANNELS } from "../shared/channels";
import { agentDeliveryIdSchema } from "../shared/agent-delivery";
import type { DesktopBridge } from "../shared/protocol";
import { UserFacingError } from "../shared/user-error";
import { agentIpcResultSchema, appEventSchema, type AppEvent } from "../shared/agent";
import { authCommandSchema } from "../shared/auth-types";
import { workspaceCommandSchema } from "../shared/workspace";
import { keepAwakeStatusSchema } from "../shared/settings";
import { htmlPreview } from "./html-preview";
import {
  conversationSearchRequestSchema,
  conversationSearchCancelSchema,
  conversationSearchResponseSchema,
} from "../shared/conversation-search";
import {
  reviewCommandSchema,
  projectFilePreviewSchema,
  reviewResultSchema,
  suggestFilesResultSchema,
} from "../shared/review";
import {
  pasteAttachmentsResultSchema,
  dropItemsResultSchema,
  attachmentPreviewRequestSchema,
  pendingAttachmentPreviewRequestSchema,
} from "../shared/attachments";
import {
  generatedImagePreviewRequestSchema,
  generatedImagePreviewSchema,
  generatedImageSaveResultSchema,
} from "../shared/generated-image";
import { orchestrationCommandSchema, orchestrationResultSchema } from "../shared/orchestration";
import { computerUseUiCommandSchema, computerUseUiResultSchema } from "../shared/computer-use";
import { scheduledTaskCommandSchema } from "../shared/scheduled";
import { HEALTH_CHECK_CHANNEL } from "../shared/channels";
import type { DesktopHealthReply } from "../shared/protocol";
import { folderTrustCommandSchema, folderTrustResultSchema } from "../shared/folder-trust";
import { sharedDiagnosticsReadSchema, sharedDiagnosticsResultSchema, diagnosticsClearSessionSchema, diagnosticsClearSessionResultSchema } from "../shared/diagnostics-ui";
import { doctorReadSchema, doctorReadResultSchema, doctorCommandSchema, doctorCommandResultSchema } from "../shared/doctor";
import { doctorWorkflowReadSchema, doctorWorkflowReadResultSchema, doctorWorkflowCommandSchema, doctorWorkflowCommandResultSchema } from "../shared/doctor-workflow";
import { doctorAgentTaskProjectionSchema } from "../shared/doctor-agent";
import { doctorAgentCommandSchema, doctorAgentCommandResultSchema, doctorAgentReportReadSchema, doctorAgentReportReadResultSchema } from "../shared/doctor-agent-bridge";
import { rendererQueueInteractionSchema, rendererReceiptSchema, type RendererReceiptInput } from "../shared/diagnostics-publication";

const debugPanelEnabled = __BOSAGENT_DEBUG_PANEL__;
const sourceInstanceId = globalThis.crypto.randomUUID();
// The separate diagnostics viewer does not consume business Agent publications.
const sourceReady = process.argv.includes("--bosagent-diagnostics-viewer")
  ? Promise.resolve(false)
  : ipcRenderer.invoke(IPC_CHANNELS.diagnosticsRendererHello, { sourceInstanceId }).then(() => true, () => false);
function reportReceipt(receipt: RendererReceiptInput): void {
  const parsed = rendererReceiptSchema.safeParse(receipt);
  if (parsed.success) void sourceReady.then(ready => {
    if (ready) void ipcRenderer.invoke(IPC_CHANNELS.diagnosticsReceipt, { sourceInstanceId, receipt: parsed.data }).catch(() => {});
  });
}
function reportQueueInteraction(observation: unknown): void {
  const parsed = rendererQueueInteractionSchema.safeParse(observation);
  if (parsed.success) void sourceReady.then(ready => {
    if (ready) void ipcRenderer.invoke(IPC_CHANNELS.diagnosticsQueueInteraction, {
      sourceInstanceId,
      observation: parsed.data,
    }).catch(() => {});
  });
}
function reportRejectedAgent(raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const packet = raw as Record<string, unknown>;
  const state = packet.state && typeof packet.state === "object" ? packet.state as Record<string, unknown> : null;
  reportReceipt({
    decision: "schema_rejected", transitionKind: "terminal", reasonCode: "schema_mismatch",
    publicationRef: typeof packet.publicationRef === "string" ? packet.publicationRef : undefined,
    sequence: typeof state?.sequence === "number" ? state.sequence : 0,
  });
  if (packet.states && typeof packet.states === "object" && packet.publications && typeof packet.publications === "object") {
    const states = packet.states as Record<string, unknown>, publications = packet.publications as Record<string, unknown>;
    let count = 0;
    for (const id in publications) {
      if (!Object.prototype.hasOwnProperty.call(publications, id)) continue;
      if (++count > 64) break;
      const value = states[id];
      if (!value || typeof value !== "object") continue;
      const sequence = (value as Record<string, unknown>).sequence, reference = publications[id];
      if (typeof sequence === "number" && typeof reference === "string")
        reportReceipt({ decision: "schema_rejected", transitionKind: "terminal", reasonCode: "schema_mismatch", sequence, publicationRef: reference });
    }
  }
}

// Preload owns this single listener for the lifetime of its frame. Keep
// returning transport credit even between React cleanup and resubscription.
const appEventHandlers = new Set<(event: AppEvent) => void>();
ipcRenderer.on(IPC_CHANNELS.event, (_event: unknown, raw: unknown) => {
  try {
    const parsed = appEventSchema.safeParse(raw);
    if (parsed.success) for (const handler of appEventHandlers) handler(parsed.data);
    else if (raw && typeof raw === "object" && "type" in raw && raw.type === "agent") reportRejectedAgent(raw);
  } finally {
    // Credit follows synchronous validation/adoption, with a yield for UI work.
    if (raw && typeof raw === "object" && "type" in raw && raw.type === "agent" && "deliveryId" in raw) {
      const id = agentDeliveryIdSchema.safeParse(raw.deliveryId);
      if (id.success) setTimeout(() => ipcRenderer.send(IPC_CHANNELS.agentDeliveryAck, id.data), 16);
    }
  }
});

const desktopBridge: DesktopBridge = {
  ...applicationDiagnosticsBridge,
  ...siteIconBridge,
  accountQuotaRead: async request => accountQuotaSnapshotSchema.parse(await ipcRenderer.invoke(ACCOUNT_QUOTA_CHANNEL, accountQuotaRequestSchema.parse(request))),
  usageRead: command => ipcRenderer.invoke(USAGE_READ_CHANNEL, usageReadSchema.parse(command)),
  subscribeUsage: listener => {
    const handler = () => listener();
    ipcRenderer.on(USAGE_CHANGED_CHANNEL, handler);
    return () => { ipcRenderer.removeListener(USAGE_CHANGED_CHANNEL, handler); };
  },
  figma: async command => figmaResultSchema.parse(await ipcRenderer.invoke(IPC_CHANNELS.figma, figmaCommandSchema.parse(command))),
  proxy: async command => proxyTestResultSchema.parse(await ipcRenderer.invoke(IPC_CHANNELS.proxy, proxyCommandSchema.parse(command))),
  doctorRead: async (command) => doctorReadResultSchema.parse(
    await ipcRenderer.invoke(IPC_CHANNELS.doctorRead, doctorReadSchema.parse(command)),
  ),
  doctorCommand: async (command) => doctorCommandResultSchema.parse(
    await ipcRenderer.invoke(IPC_CHANNELS.doctorCommand, doctorCommandSchema.parse(command)),
  ),
  doctorWorkflowRead: async (command) => doctorWorkflowReadResultSchema.parse(
    await ipcRenderer.invoke(IPC_CHANNELS.doctorWorkflowRead, doctorWorkflowReadSchema.parse(command)),
  ),
  doctorWorkflowCommand: async (command) => doctorWorkflowCommandResultSchema.parse(
    await ipcRenderer.invoke(IPC_CHANNELS.doctorWorkflowCommand, doctorWorkflowCommandSchema.parse(command)),
  ),
  doctorAgentRead: async () => doctorAgentTaskProjectionSchema.parse(await ipcRenderer.invoke(IPC_CHANNELS.doctorAgentRead)),
  doctorAgentReportRead: async (command) => doctorAgentReportReadResultSchema.parse(
    await ipcRenderer.invoke(IPC_CHANNELS.doctorAgentReportRead, doctorAgentReportReadSchema.parse(command))),
  diagnosticsReceipt: reportReceipt,
  diagnosticsQueueInteraction: reportQueueInteraction,
  doctorAgentCommand: async (command) => doctorAgentCommandResultSchema.parse(
    await ipcRenderer.invoke(IPC_CHANNELS.doctorAgentCommand, doctorAgentCommandSchema.parse(command)),
  ),
  notifications: async (command) =>
    notificationResultSchema.parse(
      await ipcRenderer.invoke(
        IPC_CHANNELS.notifications,
        notificationCommandSchema.parse(command),
      ),
    ),
  skills: async (command) => skillResultSchema.parse(await ipcRenderer.invoke(IPC_CHANNELS.skills, skillCommandSchema.parse(command))),
  getHealth: () => ipcRenderer.invoke(IPC_CHANNELS.health),
  reportStartupReady: () => ipcRenderer.invoke(IPC_CHANNELS.startupReady),
  getLocale: () => ipcRenderer.invoke(IPC_CHANNELS.locale),
  workspace: (command) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.workspace,
      workspaceCommandSchema.parse(command),
    ),
  keepAwakeRead: async () => keepAwakeStatusSchema.parse(
    await ipcRenderer.invoke(IPC_CHANNELS.keepAwakeRead),
  ),
  keepAwakeRetry: async () => keepAwakeStatusSchema.parse(
    await ipcRenderer.invoke(IPC_CHANNELS.keepAwakeRetry),
  ),
  cancelConversationSearch: (requestId) => ipcRenderer.invoke(IPC_CHANNELS.conversationSearchCancel, conversationSearchCancelSchema.parse(requestId)),
  searchConversations: async (request) =>
    conversationSearchResponseSchema.parse(
      await ipcRenderer.invoke(
        IPC_CHANNELS.conversationSearch,
        conversationSearchRequestSchema.parse(request),
      ),
    ),
  chooseDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.chooseDirectory),
  folderTrust: async command => folderTrustResultSchema.parse(await ipcRenderer.invoke(IPC_CHANNELS.folderTrust, folderTrustCommandSchema.parse(command))),
  suggestProjectFiles: async (cwd, path) =>
    suggestFilesResultSchema.parse(
      await ipcRenderer.invoke(IPC_CHANNELS.suggestProjectFiles, cwd, path),
    ).suggestions,
  readProjectFilePreview: async (cwd, path) =>
    projectFilePreviewSchema.parse(
      await ipcRenderer.invoke(IPC_CHANNELS.readProjectFilePreview, cwd, path),
    ),
  bindChatAttachments: (draftId, sessionId, ids) =>
    ipcRenderer.invoke(IPC_CHANNELS.bindChatAttachments, {
      draftId,
      sessionId,
      ids,
    }),
  chooseAttachments: (limit, owner) =>
    ipcRenderer.invoke(IPC_CHANNELS.chooseAttachments, limit, owner),
  dropAttachments: (files, limit, owner) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.dropAttachments,
      files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
      limit,
      owner,
    ),
  dropItems: async (files, limit, owner, existingFolderIds) =>
    dropItemsResultSchema.parse(
      await ipcRenderer.invoke(
        IPC_CHANNELS.dropItems,
        files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
        limit,
        owner,
        existingFolderIds,
      ),
    ),
  pasteAttachments: async (files, limit, owner) => {
    const result = pasteAttachmentsResultSchema.parse(
      await ipcRenderer.invoke(
        IPC_CHANNELS.pasteAttachments,
        await Promise.all(
          files.map(async (file) => {
            const path = webUtils.getPathForFile(file);
            return path ? {path} : {name: file.name, mime: file.type, bytes: await file.arrayBuffer()};
          }),
        ),
        limit,
        owner,
      ),
    );
    if (!result.ok) throw new Error(result.error);
    return result.attachments;
  },
  revealAttachment: request => ipcRenderer.invoke(IPC_CHANNELS.revealAttachment, attachmentPreviewRequestSchema.parse(request)),
  previewAttachment: (request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.previewAttachment,
      attachmentPreviewRequestSchema.parse(request),
    ),
  previewPendingAttachment: (request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.previewPendingAttachment,
      pendingAttachmentPreviewRequestSchema.parse(request),
    ),
  previewGeneratedImage: async (request) =>
    generatedImagePreviewSchema.parse(
      await ipcRenderer.invoke(
        IPC_CHANNELS.previewGeneratedImage,
        generatedImagePreviewRequestSchema.parse(request),
      ),
    ),
  saveGeneratedImage: async (request) =>
    generatedImageSaveResultSchema.parse(
      await ipcRenderer.invoke(
        IPC_CHANNELS.saveGeneratedImage,
        generatedImagePreviewRequestSchema.parse(request),
      ),
    ),
  downloadGeneratedImage: async (request) =>
    generatedImageSaveResultSchema.parse(
      await ipcRenderer.invoke(
        IPC_CHANNELS.downloadGeneratedImage,
        generatedImagePreviewRequestSchema.parse(request),
      ),
    ),
  openAgentDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.openAgentDirectory),
  openLogDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.openLogDirectory),
  revealInFolder: (path) =>
    ipcRenderer.invoke(IPC_CHANNELS.revealInFolder, path),
  htmlPreview,
  workspaceFiles: async (command) => workspaceFileResultSchema.parse(await ipcRenderer.invoke(IPC_CHANNELS.workspaceFiles, workspaceFileCommandSchema.parse(command))),
  review: async (command) =>
    reviewResultSchema.parse(
      await ipcRenderer.invoke(
        IPC_CHANNELS.review,
        reviewCommandSchema.parse(command),
      ),
    ),
  openExternal: (url) => ipcRenderer.invoke(IPC_CHANNELS.openExternal, url),
  agent: async (command) => {
    const parsed = encodeAgentCommand(command);
    await sourceReady;
    const raw: unknown = await ipcRenderer.invoke(
      parsed.action === "stop" || parsed.action === "respond" || parsed.action === "cancelAdmission"
        ? IPC_CHANNELS.control : IPC_CHANNELS.agent, parsed);
    const parsedReply = agentIpcResultSchema.safeParse(raw);
    if (!parsedReply.success) { reportRejectedAgent(raw); throw parsedReply.error; }
    const reply = parsedReply.data;
    if ("error" in reply) throw new UserFacingError(reply.error);
    return reply;
  },
  orchestration: async (command) => {
    const parsed = orchestrationCommandSchema.parse(command);
    return orchestrationResultSchema.parse(await ipcRenderer.invoke(
      parsed.action === "stopRoot" ||
      parsed.action === "stopWorkflow" ||
      parsed.action === "stopTask"
        ? IPC_CHANNELS.controlOrchestration
        : IPC_CHANNELS.orchestration,
      parsed,
    ));
  },
  scheduledTasks: (command) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.scheduledTasks,
      scheduledTaskCommandSchema.parse(command),
    ),
  auth: (command) => {
    const parsed = authCommandSchema.parse(command);
    return ipcRenderer.invoke(
      parsed.action === "cancel" ? IPC_CHANNELS.controlAuth : IPC_CHANNELS.auth,
      parsed,
    );
  },
  computerUse: async (command) => computerUseUiResultSchema.parse(
    await ipcRenderer.invoke(IPC_CHANNELS.computerUse, computerUseUiCommandSchema.parse(command)),
  ),
  ...(debugPanelEnabled
    ? {
        diagnosticsRead: async (command) => sharedDiagnosticsResultSchema.parse(
          await ipcRenderer.invoke(IPC_CHANNELS.diagnosticsRead, sharedDiagnosticsReadSchema.parse(command))),
        diagnosticsClearSession: async (command) => diagnosticsClearSessionResultSchema.parse(
          await ipcRenderer.invoke(IPC_CHANNELS.diagnosticsClearSession, diagnosticsClearSessionSchema.parse(command))),
        openDebugTraceWindow: async () => {
          await ipcRenderer.invoke(IPC_CHANNELS.debugTraceOpenWindow);
        },
      }
    : {}),
  restartWorker: () => ipcRenderer.invoke(IPC_CHANNELS.restartWorker),
  subscribe: (handler) => {
    const listener = (event: AppEvent) => handler(event);
    appEventHandlers.add(listener);
    ipcRenderer.send(IPC_CHANNELS.agentDeliveryReady);
    return () => { appEventHandlers.delete(listener); };
  },
};

contextBridge.exposeInMainWorld(
  "bosagent",
  Object.freeze(observePreloadFailures({
    ...desktopBridge,
    health: (): Promise<DesktopHealthReply> =>
      ipcRenderer.invoke(HEALTH_CHECK_CHANNEL),
  })),
);
