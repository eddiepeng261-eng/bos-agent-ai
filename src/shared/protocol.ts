import type { ApplicationDiagnosticsBridge } from "./application-diagnostics";
import type { SiteIconBridge } from "./site-icons";
import type { AccountQuotaRequest, AccountQuotaSnapshot } from "./account-quota";
import type { UsageRead, UsageResult } from "./usage";
import type { HtmlPreviewCommand, HtmlPreviewResult } from "./html-preview.js";
import type { WorkspaceFileBridge } from "./workspace-files.js";
import type { FolderTrustCommand, FolderTrustResult } from "./folder-trust";
import type { FigmaCommand, FigmaResult } from "./figma";
import type { ProxyCommand, ProxyTestResult } from "./proxy";
import type { ChatAttachmentOwner } from "./chat";
import type {
  ConversationSearchRequest,
  ConversationSearchResponse,
} from "./conversation-search";
import type { SkillCommand, SkillResult } from "./skills";
import type {
  DoctorCommand,
  DoctorCommandResult,
  DoctorRead,
  DoctorReadResult,
} from "./doctor";
import type {
  DoctorWorkflowCommand,
  DoctorWorkflowCommandResult,
  DoctorWorkflowRead,
  DoctorWorkflowReadResult,
} from "./doctor-workflow";
import type { DoctorAgentTaskProjection } from "./doctor-agent";
import type {
  DoctorAgentCommand,
  DoctorAgentCommandResult,
  DoctorAgentReportRead,
  DoctorAgentReportReadResult,
} from "./doctor-agent-bridge";
import { z } from "zod";
import { SUPPORTED_LOCALES, localePreferenceSchema } from "./locale";
import type {
  AgentCommand,
  AgentResult,
  AppEvent,
} from "./agent";
import type {
  AuthCommand,
  AuthSnapshot,
} from "./auth-types";
import type {
  Workspace,
  WorkspaceCommand,
} from "./workspace";
import type {
  AttachmentPreview,
  AttachmentPreviewRequest,
  DropItemsResult,
  FileAttachment,
  PendingAttachmentPreviewRequest,
} from "./attachments";
import type {
  GeneratedImagePreview,
  GeneratedImagePreviewRequest,
  GeneratedImageSaveResult,
} from "./generated-image";
import type {
  OrchestrationCommand,
  OrchestrationResult,
} from "./orchestration";
import type {
  FileSuggestion,
  ProjectFilePreview,
  ReviewCommand,
  ReviewResult,
} from "./review";
import type { ComputerUseUiCommand, ComputerUseUiResult } from "./computer-use";
import type {
  ScheduledTaskCommand,
  ScheduledTaskResult,
} from "./scheduled";

export const healthSchema = z
  .object({
    status: z.literal("ready"),
    workerPid: z.number().int().positive(),
    capabilities: z.array(z.enum(["diagnostics", "sessions"])),
  })
  .strict();
/** Locale bootstrap: stored preference, resolved UI locale and OS locale.
 *  Read-only channel; switching goes through the workspace setLocale command
 *  so the change flows through the same desktop.json write chain as themes. */
export const localeSchema = z
  .object({
    preference: localePreferenceSchema,
    resolved: z.enum(SUPPORTED_LOCALES),
    systemLocale: z.string(),
  })
  .strict();
export type Health = z.infer<typeof healthSchema>;
export type LocaleInfo = z.infer<typeof localeSchema>;
export type DesktopHealth = Health & {
  appVersion: string;
  dataDirectory: string;
  electronVersion: string;
  nodeVersion: string;
  workerStartedAt: string;
  lastError: string | null;
};
import type { NotificationCommand, NotificationResult } from "./notifications";
import type { KeepAwakeStatus } from "./settings";
import type {
  SharedDiagnosticsRead,
  SharedDiagnosticsResult,
  DiagnosticsClearSession,
  DiagnosticsClearSessionResult,
} from "./diagnostics-ui";
import type {
  RendererQueueInteractionInput,
  RendererReceiptInput,
} from "./diagnostics-publication";
export interface DesktopBridge extends WorkspaceFileBridge, SiteIconBridge, ApplicationDiagnosticsBridge {
  htmlPreview(command: HtmlPreviewCommand): Promise<HtmlPreviewResult>;
  accountQuotaRead(request: AccountQuotaRequest): Promise<AccountQuotaSnapshot>;
  usageRead(command: UsageRead): Promise<UsageResult>;
  subscribeUsage(listener: () => void): () => void;
  figma(command: FigmaCommand): Promise<FigmaResult>;
  proxy(command: ProxyCommand): Promise<ProxyTestResult>;
  notifications(command: NotificationCommand): Promise<NotificationResult>;
  doctorRead(command: DoctorRead): Promise<DoctorReadResult>;
  doctorCommand(command: DoctorCommand): Promise<DoctorCommandResult>;
  doctorWorkflowRead(
    command: DoctorWorkflowRead,
  ): Promise<DoctorWorkflowReadResult>;
  doctorWorkflowCommand(
    command: DoctorWorkflowCommand,
  ): Promise<DoctorWorkflowCommandResult>;
  doctorAgentRead(): Promise<DoctorAgentTaskProjection>;
  doctorAgentCommand(
    command: DoctorAgentCommand,
  ): Promise<DoctorAgentCommandResult>;
  doctorAgentReportRead(
    command: DoctorAgentReportRead,
  ): Promise<DoctorAgentReportReadResult>;
  getHealth(): Promise<DesktopHealth>;
  reportStartupReady?(): Promise<void>;
  skills(command: SkillCommand): Promise<SkillResult>;
  getLocale(): Promise<LocaleInfo>;
  workspace(command: WorkspaceCommand): Promise<Workspace>;
  keepAwakeRead(): Promise<KeepAwakeStatus>;
  keepAwakeRetry(): Promise<KeepAwakeStatus>;
  cancelConversationSearch(requestId: string): Promise<void>;
  searchConversations(
    request: ConversationSearchRequest,
  ): Promise<ConversationSearchResponse>;
  chooseDirectory(): Promise<string | null>;
  folderTrust(command: FolderTrustCommand): Promise<FolderTrustResult>;
  suggestProjectFiles?(cwd: string, path?: string): Promise<FileSuggestion[]>;
  readProjectFilePreview?(
    cwd: string,
    path: string,
  ): Promise<ProjectFilePreview>;
  bindChatAttachments(
    draftId: string,
    sessionId: string,
    ids: string[],
  ): Promise<void>;
  chooseAttachments(
    limit?: number,
    owner?: ChatAttachmentOwner,
  ): Promise<FileAttachment[]>;
  dropAttachments(
    files: File[],
    limit?: number,
    owner?: ChatAttachmentOwner,
  ): Promise<FileAttachment[]>;
  dropItems(
    files: File[],
    limit?: number,
    owner?: ChatAttachmentOwner,
    /** Folder references already in the same draft; used for path de-duplication. */
    existingFolderIds?: string[],
  ): Promise<DropItemsResult>;
  pasteAttachments(
    files: File[],
    limit?: number,
    owner?: ChatAttachmentOwner,
  ): Promise<FileAttachment[]>;
  revealAttachment(request: AttachmentPreviewRequest): Promise<void>;
  previewAttachment(
    request: AttachmentPreviewRequest,
  ): Promise<AttachmentPreview>;
  previewPendingAttachment(
    request: PendingAttachmentPreviewRequest,
  ): Promise<AttachmentPreview>;
  previewGeneratedImage(
    request: GeneratedImagePreviewRequest,
  ): Promise<GeneratedImagePreview>;
  saveGeneratedImage(
    request: GeneratedImagePreviewRequest,
  ): Promise<GeneratedImageSaveResult>;
  downloadGeneratedImage(
    request: GeneratedImagePreviewRequest,
  ): Promise<GeneratedImageSaveResult>;
  openAgentDirectory(): Promise<void>;
  openLogDirectory(): Promise<void>;
  revealInFolder(path: string): Promise<void>;
  review(command: ReviewCommand): Promise<ReviewResult>;
  openExternal(url: string): Promise<void>;
  agent(command: AgentCommand): Promise<AgentResult>;
  orchestration(command: OrchestrationCommand): Promise<OrchestrationResult>;
  scheduledTasks(command: ScheduledTaskCommand): Promise<ScheduledTaskResult>;
  auth(command: AuthCommand): Promise<AuthSnapshot>;
  computerUse(command: ComputerUseUiCommand): Promise<ComputerUseUiResult>;
  diagnosticsRead?: (
    command: SharedDiagnosticsRead,
  ) => Promise<SharedDiagnosticsResult>;
  diagnosticsClearSession?: (
    command: DiagnosticsClearSession,
  ) => Promise<DiagnosticsClearSessionResult>;
  diagnosticsReceipt?: (receipt: RendererReceiptInput) => void;
  diagnosticsQueueInteraction?: (
    observation: RendererQueueInteractionInput,
  ) => void;
  openDebugTraceWindow?: () => Promise<void>;
  subscribe(handler: (event: AppEvent) => void): () => void;
  restartWorker(): Promise<void>;
}

/** Temporary OMP health contract retained until the desktop bridge is adapted. */
export const desktopHealthReplySchema = z
  .object({
    desktop: z.literal("ok"),
    omp: z.enum(["not-connected", "ready", "error"]),
  })
  .strict();

export type DesktopHealthReply = z.infer<typeof desktopHealthReplySchema>;
