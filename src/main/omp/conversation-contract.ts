import type { AgentCommand, AgentState, InteractionMode } from "../../shared/agent.js";
import type { OmpModelSelection } from "../../shared/omp-connections.js";
import type { OmpPermissionProfile } from "../../shared/omp-events.js";
import type { OmpOriginContext } from "../../shared/omp-provenance.js";
import type { ExecutionStrategy } from "../../shared/orchestration.js";
import type { FileAttachment } from "../../shared/attachments.js";
import type { OmpImageInput } from "../file-recognition.js";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter.js";
import type { OmpAgentProjection } from "./agent-adapter.js";

export type ConversationCommand =
  | (Extract<AgentCommand, { action: "prompt" | "followUp" }> & { fromPhone?: true })
  | (Extract<AgentCommand, { action: "steer" }> & {
      /** Main-only guard after resolving a remote SDK run to the OMP identity. */
      expectedRunId?: string;
      expectedGeneration?: number;
    });

export interface OmpConversationOptions {
  host: {
    preflightCredentials?(selection: OmpModelSelection): Promise<void>;
    resumeSession(
      sessionId: string,
      selection?: OmpModelSelection,
      profile?: OmpPermissionProfile,
    ): Promise<{ sessionId: string }>;
    prompt(
      sessionId: string,
      message: string,
      images?: OmpImageInput[],
      runId?: string,
      originContext?: OmpOriginContext,
    ): Promise<unknown>;
    steer(
      sessionId: string,
      message: string,
      images?: OmpImageInput[],
      originContext?: OmpOriginContext,
    ): Promise<unknown>;
    steerGuard?(sessionId: string): () => void;
    followUp(
      sessionId: string,
      message: string,
      images?: OmpImageInput[],
      originContext?: OmpOriginContext,
    ): Promise<unknown>;
    stopSession?(sessionId: string): Promise<void>;
    /** Release an idle process without publishing a user cancellation. */
    releaseScheduledSession?(sessionId: string): Promise<void>;
    compactSession?(sessionId: string): Promise<unknown>;
    navigateSession?(
      sessionId: string,
      entryId: string,
    ): Promise<{
      cancelled: boolean;
      aborted: boolean;
      editorText: string | null;
    }>;
    forkSession?(
      sessionId: string,
      entryId: string,
      position: "before" | "at",
    ): Promise<{ sessionId: string }>;
    abortSession?(sessionId: string, runId?: string): Promise<void>;
  };
  projection: OmpAgentProjection;
  selectionFor(sessionId: string): Promise<OmpModelSelection>;
  normalizeCommand?: (
    command: ConversationCommand,
  ) => Promise<ConversationCommand>;
  prepareInput?: (
    command: ConversationCommand,
  ) => Promise<{ message: string; images: OmpImageInput[] }>;
  authorizePrompt?: (command: ConversationCommand) => Promise<void>;
  beforeDispatch?: (
    command: ConversationCommand,
    deliveryId: string,
    checkCurrent: () => void,
    resourceSubmissionStarted?: () => void,
    capacityRejection?: Pick<AgentState, "error" | "generation">,
  ) => Promise<void>;
  canRestoreStoppedPrompt?: (sessionId: string, deliveryId: string) => Promise<boolean>;
  publishModelUnavailable?: (sessionId: string, requestId: string, error: Error, checkCurrent: () => void) => Promise<boolean>;
  flushReplyPersistence?: (sessionId?: string) => Promise<void>;
  afterAccepted?: (command: ConversationCommand) => Promise<void>;
  taskAccepted?: (requestId: string, trigger: 1 | 2) => void;
  persistPendingPrompt?: (
    sessionId: string,
    input: {
      requestId: string;
      text: string;
      attachments: FileAttachment[];
      folders: import("../../shared/attachments.js").FolderAttachment[];
      mode: InteractionMode;
      strategy: ExecutionStrategy;
    },
  ) => Promise<void>;
  clearPendingPrompt?: (sessionId: string, requestId: string) => Promise<void>;
  describeQueuedAttachments?: (
    sessionId: string,
    ids: string[],
  ) => Promise<FileAttachment[]>;
  /** Resolves display metadata for queued folder references; never a path. */
  describeQueuedFolders?: (
    sessionId: string,
    ids: string[],
  ) => Promise<import("../../shared/attachments.js").FolderAttachment[]>;
  beforePrompt?: (
    sessionId: string,
    runId: string,
    originContext?: OmpOriginContext,
    /** First user prompt text of the run; never enters OmpOriginContext (DTO forbids bodies). */
    prompt?: string,
  ) => Promise<void>;
  flushRuntimeEvents?: (sessionId: string) => Promise<void>;
  prepareExpert?: (
    command: Extract<ConversationCommand, { action: "prompt" }>,
  ) => Promise<void>;
  logFailure?: (detail: {
    sessionId: string;
    operation: "prompt" | "navigate" | "fork" | "compact";
    error: unknown;
    stage?: string;
    runId?: string;
    requestId?: string;
    cancelled?: boolean;
    cleanupError?: unknown;
    cleanupStage?: string;
  }) => void;
  hostDiagnostics?: HostDiagnosticsAdapter;
}
