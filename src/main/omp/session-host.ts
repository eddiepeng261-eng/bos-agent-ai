import { modelOperationContext, recordModelOperationFailure } from "../diagnostics/model-operation.js";
import { forkOwnedSession } from "./session-fork";
import { currentModelImageSelector, isImageGeneratorModel } from "../../shared/image-model.js";
import { prepareRuntimeWorkspace } from "./runtime-workspace";
import { ApprovalReviewModel, type ApprovalReviewRuntime } from "./approval-review-model";
import type { ToolCard } from "../../shared/agent";
import { availableWorkspaceDirectory, requireWorkspaceDirectory } from "./workspace-directory";
import { isBuiltInProvider, requireSavedSessionModel, resolveSessionCredentials } from "./session-credentials.js";
import type { BrowserContextCommand } from "../../../scripts/omp-browser-transport.mjs";
import { configInputSchema, type ConfigInput } from "../../shared/agent.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  type CredentialStore,
} from "../credential-store.js";
import type { OmpDataPaths } from "./data-paths.js";
import type { OmpSandboxMode, OmpSessionOptions } from "./process-manager.js";
import { resolveSandboxMode } from "./sandbox-mode.js";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";
import { deliverRuntimeEvent, publishRuntimeEventDetached, runtimeInterruption, subscribeRuntimeEvents, type RuntimeEventProjector, type RuntimeEventSubscription } from "./runtime-event-delivery.js";
import type {
  OmpExtensionUiResponse,
  OmpRpcCommand,
} from "../../shared/omp-protocol.js";
import type { OmpHistoryReply } from "../../shared/omp-events.js";
import { hasOmpConversationContext, nativeRecordedWorkspace, readOmpSessionHistory } from "./session-queries.js";
import { OmpSessionIndexStore } from "./session-index.js";
import { readGitStatus, readWorkspaceDiff } from "../git-status.js";
import type { GitStatus, WorkspaceDiff } from "../../shared/review.js";
import {
  ManagedOmpWorktreeService,
  type ManagedOmpWorktree,
} from "../managed-worktree.js";
import type { CustomOpenAiCompatibleConnectionService } from "./custom-openai-compatible-service.js";
import type { OmpImageInput } from "../file-recognition.js";
import { OMP_RPC_FRAME_LIMIT_BYTES } from "../../shared/omp-protocol.js";
import { UserFacingError } from "../../shared/user-error.js";
import { ompImageInput } from "./session-input.js";
import { prepareChatRuntime } from "./chat-runtime.js";
import type { OmpModelGateway } from "./model-gateway.js";
import { sessionSandbox } from "./session-sandbox.js";
import type { OmpOriginContext, OmpRuntimeOrigin } from "../../shared/omp-provenance.js";
import type { OmpRpcRequestOptions } from "../../transport/omp-rpc-client.js";
import type { DiagnosticLiveSample, DiagnosticsScope } from "../../shared/diagnostics.js";
import { diagnosticsReference, diagnosticsOperationReference, diagnosticsRunReference, diagnosticsSessionReference } from "../diagnostics/omp-adapter.js";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter.js";
import type { OmpCapabilitiesAdapter } from "./capabilities-adapter.js";

import {
  BOS_OFFICIAL_PROVIDER,
  ompModelSelectionSchema,
  type OmpModelSelection,
  type OmpSavedModelSelection,
} from "../../shared/omp-connections.js";

type PermissionProfile = "default" | "ask" | "plan";
type SessionSummary = { sessionId: string };
export type OmpSessionListItem = {
  sessionId: string;
  title: string;
  permissionProfile: PermissionProfile;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  modelSelection?: OmpSavedModelSelection;
};
type SessionHostOptions = {
  approvalReviewRuntime?: ApprovalReviewRuntime;
  paths: OmpDataPaths;
  manager: {
    start(sessionId: string, options: OmpSessionOptions): Promise<void>;
    needsScheduledRestart?(sessionId: string): boolean;
    needsProjectMemoryRestart?(sessionId: string): Promise<boolean>;
    request<T = unknown>(
      sessionId: string,
      command: OmpRpcCommand,
      options?: OmpRpcRequestOptions,
    ): Promise<T>;
    respondUiRequest(
      sessionId: string,
      requestId: string,
      response: OmpExtensionUiResponse,
      otherText?: string,
    ): Promise<void>;
    subscribe(
      sessionId: string,
      handler: (event: BosagentRuntimeEvent) => void,
    ): () => void;
    stop(sessionId: string): Promise<void>;
    shutdown(): Promise<void>;
    sessionIds?(): string[];
    sampleDiagnostics?(sessionId: string): Promise<DiagnosticLiveSample>;
  };
  credentialStore: Pick<CredentialStore, "get">;
  modelGateway?: OmpModelGateway;
  canAutoApproveSandboxed?: () => Promise<boolean>;
  worktreeService: ManagedOmpWorktreeService;
  getCustomConnectionService?: () => Promise<
    Pick<
      CustomOpenAiCompatibleConnectionService,
      "resolveForSession" | "resolveChatModelDefinition" | "imageModelSelector"
    >
  >;
  chooseWorkspace: () => Promise<string | null>;
  authorizeWorkspace: (canonicalPath: string) => Promise<boolean> | boolean;
  promptEnabled?: boolean;
  autoTitleEnabled?: () => boolean;
  onRuntimeEvent?: RuntimeEventProjector;
  hasOAuthCredential?: (provider: string) => Promise<boolean>;
  oauthEnvironment?: (
    sessionId: string,
    provider: string,
  ) => Promise<Record<string, string> | null>;
  mcpConfig?: Pick<OmpCapabilitiesAdapter, "runtimeGeneration" | "withRuntimeConfig">;
  mcpEnvironment?: (
    sessionId: string,
    modelEnvironment: Record<string, string>,
  ) => Promise<Record<string, string>>;
  projectSourceFolders?: (sessionId: string) => Promise<string[]>;
  sandboxPaths?: () => Promise<{
    readPaths?: string[];
    writePaths?: string[];
  }>;
  sandboxMode?: (
    sessionId: string,
    permissionProfile: PermissionProfile,
  ) => Promise<OmpSandboxMode>;
  detachOAuth?: (sessionId: string) => Promise<void>;
  onStopCleanupFailure?: (detail: {
    sessionId: string;
    phase: "beforeStopSession" | "detachOAuth";
    error: Error;
  }) => void;
  clearSessionToolApprovals?: (sessionId: string) => void;
  beforeStopSession?: (sessionId: string) => Promise<void>;
  expertContext?: (
    sessionId: string,
  ) => Promise<OmpSessionOptions["expertContext"]>;
  skillRuntime?: (
    sessionId: string,
    executionCwd: string,
    directory: string,
    /** The same conditions that decide whether the Cua `computer` tool is bound. */
    access?: { permissionProfile: "default" | "ask" | "plan"; canAct: boolean },
  ) => Promise<import("../../shared/skills").SkillRuntime>;
  hostDiagnostics?: HostDiagnosticsAdapter;
};
type OwnedSession = {
  cwd: string;
  executionCwd: string;
  workspaceMissing: boolean;
  directory: string;
  modelSelection: OmpModelSelection;
  permissionProfile: PermissionProfile;
  sandboxMode: OmpSandboxMode;
  available: boolean;
  listeners: Set<(event: BosagentRuntimeEvent) => void>;
  unsubscribeRuntime: () => void;
  origin?: OmpRuntimeOrigin;
  mcpGeneration?: number;
};

function isSafeSessionId(sessionId: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(sessionId);
}

export class OmpSessionHost {
  private readonly approvalReviews: ApprovalReviewModel;
  private readonly skillRevisions = new Map<string, string>();
  private readonly boundedSessions = new Set<string>();
  private readonly approvalMaintenance = new Set<string>();
  private readonly sessions = new Map<string, OwnedSession>();
  private readonly oauthSessions = new Set<string>();
  private readonly startingSessions = new Map<
    string,
    { provider: string; kind?: "oauth" | "api_key"; revoked: boolean; mcpGeneration?: number }
  >();
  private readonly sessionIndex: OmpSessionIndexStore;
  private shuttingDown = false;

  constructor(private readonly options: SessionHostOptions) {
    this.approvalReviews = new ApprovalReviewModel(options);
    this.sessionIndex = new OmpSessionIndexStore(
      join(options.paths.hostRoot, "sessions.json"),
    );
  }

  sessionIds(): string[] {
    return this.options.manager.sessionIds?.() ?? [];
  }

  /** Rebuild memory capabilities through the same browser/credential cleanup as other maintenance. */
  async invalidateMemory(sessions?: readonly string[], retireRun?: (sessionId: string) => (() => boolean) | undefined): Promise<void> {
    const ids = new Set(sessions ?? [...this.sessions.keys(), ...this.startingSessions.keys(), ...this.sessionIds()]);
    await Promise.all([...ids].map(id => this.stopOwnedSession(id, false, false, retireRun?.(id))));
  }

  isActive(sessionId: string): boolean {
    return (
      isSafeSessionId(sessionId) &&
      this.sessions.get(sessionId)?.available === true
    );
  }

  isApprovalMaintenance(sessionId: string): boolean {
    return this.approvalMaintenance.has(sessionId);
  }

  hasBoundedExecution(sessionId: string): boolean {
    // Process-isolated code paths use this stricter signal. Browser-aware
    // Agent commands use hasSandboxedEvalBoundary instead.
    return process.platform !== "darwin" && this.hasSandboxedEvalBoundary(sessionId);
  }
  hasSandboxedEvalBoundary(sessionId: string): boolean {
    // A session enters this set only after its enforced sandbox starts, its
    // model key is behind the gateway, and no MCP servers are configured.
    return this.isActive(sessionId) && this.boundedSessions.has(sessionId);
  }
  hasEnforcedSandbox(sessionId: string): boolean {
    return process.platform === "darwin" && this.isActive(sessionId) && this.sessions.get(sessionId)?.sandboxMode !== "danger-full-access";
  }

  async sampleDiagnostics(sessionId: string): Promise<DiagnosticLiveSample> {
    if (!this.options.manager.sampleDiagnostics) throw new Error("diagnostics_sampling_unsupported");
    return this.options.manager.sampleDiagnostics(sessionId);
  }

  async createSession(
    permissionProfile: PermissionProfile,
    rawSelection?: OmpModelSelection,
  ): Promise<SessionSummary | null> {
    if (this.shuttingDown) throw new Error("OMP session host is shutting down");
    if (!["default", "ask", "plan"].includes(permissionProfile))
      throw new Error("invalid permission profile");
    const hostOperationId = randomUUID();
    const scope: DiagnosticsScope = { hostOperationId };
    const modelSelection = this.requireSelection(rawSelection);
    const environment = await this.credentialsFromVault(modelSelection);
    const selected = await this.options.chooseWorkspace();
    if (!selected) {
      this.options.hostDiagnostics?.recordSessionLifecycle(scope, {
        hostOperationId,
        phase: "workspace_select",
        outcome: "cancelled",
      });
      return null;
    }
    this.options.hostDiagnostics?.recordSessionLifecycle(scope, {
      hostOperationId,
      phase: "workspace_select",
      outcome: "succeeded",
    });
    const cwd = await realpath(selected).catch(() => {
      this.options.hostDiagnostics?.recordSessionLifecycle(scope, {
        hostOperationId,
        phase: "workspace_auth",
        outcome: "failed",
        reasonCode: "unavailable",
      });
      throw new Error("selected workspace is unavailable");
    });
    if (!(await stat(cwd)).isDirectory()) {
      this.options.hostDiagnostics?.recordSessionLifecycle(scope, {
        hostOperationId,
        phase: "workspace_auth",
        outcome: "failed",
        reasonCode: "not_directory",
      });
      throw new Error("selected workspace must be a directory");
    }
    if (!(await this.options.authorizeWorkspace(cwd))) {
      this.options.hostDiagnostics?.recordSessionLifecycle(scope, {
        hostOperationId,
        phase: "workspace_auth",
        outcome: "failed",
        reasonCode: "unauthorized",
      });
      throw new Error("workspace is not authorized");
    }
    this.options.hostDiagnostics?.recordSessionLifecycle(scope, {
      hostOperationId,
      phase: "workspace_auth",
      outcome: "succeeded",
    });
    const sessionId = randomUUID();
    const directory = join(this.options.paths.sessionRoot, sessionId);
    if (
      !isAbsolute(directory) ||
      !this.isWithin(this.options.paths.sessionRoot, directory)
    )
      throw new Error("invalid OMP session directory");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    this.options.hostDiagnostics?.recordSessionLifecycle({ ...scope, sessionId: diagnosticsSessionReference(sessionId) }, {
      hostOperationId,
      phase: "directory_prepare",
      outcome: "succeeded",
    });
    const sessionOptions: OmpSessionOptions = {
      cwd,
      ompConfigDirectory: this.options.paths.ompConfigDirectory,
      sessionDirectory: directory,
      environment,
      permissionProfile,
      modelSelection,
      sandboxMode: await resolveSandboxMode(this.options.sandboxMode, sessionId, permissionProfile),
    };
    let currentStage: "spawn" | "index_commit" = "spawn";
    try {
      currentStage = "spawn";
      await this.startProcess(sessionId, sessionOptions);
      this.options.hostDiagnostics?.recordSessionLifecycle({ ...scope, sessionId: diagnosticsSessionReference(sessionId) }, {
        hostOperationId,
        phase: "spawn",
        outcome: "succeeded",
      });
      currentStage = "index_commit";
      await this.sessionIndex.create({
        sessionId,
        cwd,
        modelSelection,
        title: cwd.split(/[\\/]/).filter(Boolean).at(-1) || "New session",
        permissionProfile,
      });
      this.options.hostDiagnostics?.recordSessionLifecycle({ ...scope, sessionId: diagnosticsSessionReference(sessionId) }, {
        hostOperationId,
        phase: "index_commit",
        outcome: "succeeded",
      });
      this.trackSession(
        sessionId,
        cwd,
        directory,
        modelSelection,
        permissionProfile,
        cwd,
        new Set(),
        sessionOptions.sandboxMode!,
      );
    } catch (error) {
      this.options.hostDiagnostics?.recordSessionLifecycle({ ...scope, sessionId: diagnosticsSessionReference(sessionId) }, {
        hostOperationId,
        phase: currentStage,
        outcome: "failed",
        ...(currentStage === "index_commit" ? { reasonCode: "index_error" as const } : {}),
      });
      if (currentStage === "index_commit" || currentStage === "spawn") {
        try {
          await this.options.manager.stop(sessionId);
          const active = this.options.manager.sessionIds?.();
          const stillActive = !active || active.includes(sessionId);
          this.options.hostDiagnostics?.recordSessionLifecycle({ ...scope, sessionId: diagnosticsSessionReference(sessionId) }, {
            hostOperationId,
            phase: "compensation",
            outcome: stillActive ? "outcome_unknown" : "succeeded",
            reasonCode: stillActive ? "stop_failed" : undefined,
          });
        } catch {
          this.options.hostDiagnostics?.recordSessionLifecycle({ ...scope, sessionId: diagnosticsSessionReference(sessionId) }, {
            hostOperationId,
            phase: "compensation",
            outcome: "failed",
            reasonCode: "stop_failed",
          });
        }
      }
      let rmOk = true;
      await rm(directory, { recursive: true, force: true }).catch(() => { rmOk = false; });
      this.options.hostDiagnostics?.recordSessionLifecycle({ ...scope, sessionId: diagnosticsSessionReference(sessionId) }, {
        hostOperationId,
        phase: "cleanup",
        outcome: rmOk ? "succeeded" : "failed",
        reasonCode: rmOk ? undefined : "cleanup_failed",
      });
      throw error;
    }
    return { sessionId };
  }

  async listSessions(): Promise<OmpSessionListItem[]> {
    return (await this.sessionIndex.list()).map(
      ({
        sessionId,
        title,
        permissionProfile,
        modelSelection,
        createdAt,
        updatedAt,
        archivedAt,
      }) => ({
        sessionId,
        title,
        permissionProfile,
        ...(modelSelection ? { modelSelection } : {}),
        createdAt,
        updatedAt,
        ...(archivedAt ? { archivedAt } : {}),
      }),
    );
  }

  /**
   * Stop owned children whose launch-time policy is about to change.
   *
   * `profile` narrows the teardown to sessions actually governed by the edited
   * approval tier. Only `default` sessions resolve `sandboxMode` from
   * `localExecutionAccepted`; `ask`/`plan`/chat sessions are pinned to
   * `read-only` and must keep running across a default-only policy change.
   * Omitting `profile` keeps the legacy stop-everything behaviour.
   */
  async stopActiveSessions(profile?: PermissionProfile): Promise<void> {
    for (const sessionId of [...this.sessions.keys()]) {
      const session = this.sessions.get(sessionId);
      if (!session?.available) continue;
      if (profile && session.permissionProfile !== profile) continue;
      await this.stopSession(sessionId);
    }
  }

  async resumeSession(
    sessionId: string,
    selection?: OmpModelSelection,
    requestedProfile?: PermissionProfile,
  ): Promise<SessionSummary> {
    if (this.shuttingDown) throw new Error("OMP session host is shutting down");
    if (
      requestedProfile &&
      !["default", "ask", "plan"].includes(requestedProfile)
    )
      throw new Error("invalid permission profile");
    const record = await this.sessionIndex.get(sessionId);
    if (!record) throw new Error("OMP session was not found in the host index");
    if (
      record.kind === "chat" &&
      (record.permissionProfile !== "ask" ||
        (requestedProfile && requestedProfile !== "ask") ||
        record.worktree)
    )
      throw new Error("Chat sessions must use Ask without a worktree");
    const directory = join(this.options.paths.sessionRoot, sessionId);
    const workspaceCwd = record.kind === "chat"
      ? await requireWorkspaceDirectory(record.cwd)
      : await availableWorkspaceDirectory(record.cwd);
    const cwd = workspaceCwd ?? record.cwd;
    const fallbackCwd = workspaceCwd ? undefined
      : await prepareRuntimeWorkspace(this.options.paths.sessionRoot, sessionId);
    const owned = this.sessions.get(sessionId);
    const workspaceAvailabilityChanged = !!owned &&
      owned.workspaceMissing !== !workspaceCwd;
    const permissionProfile = requestedProfile ?? record.permissionProfile;
    const sandboxMode = await resolveSandboxMode(
      this.options.sandboxMode, sessionId, permissionProfile,
    );
    // The desktop guide is materialized only for a session that will actually
    // receive the Cua `computer` tool, which needs both facts resolved first.
    const skillRuntime = record.kind === "chat" ? undefined : await this.options.skillRuntime?.(sessionId, fallbackCwd ?? record.worktree?.executionCwd ?? cwd, directory, {
      permissionProfile,
      canAct: sandboxMode !== "read-only",
    });
    const skillsChanged = skillRuntime && this.skillRevisions.get(sessionId) !== skillRuntime.revision;
    const projectMemorySourceChanged = owned?.available &&
      await this.options.manager.needsProjectMemoryRestart?.(sessionId) === true;
    const needsCapabilityRestart = projectMemorySourceChanged ||
      this.options.manager.needsScheduledRestart?.(sessionId) === true;
    const refreshRevokedCapabilities =
      owned?.available === true &&
      owned.permissionProfile === permissionProfile &&
      owned.sandboxMode === sandboxMode &&
      needsCapabilityRestart;
    const modelChanged = !!owned && (
      owned.modelSelection.provider !== record.modelSelection?.provider ||
      owned.modelSelection.modelId !== record.modelSelection?.modelId
    );
    if (
      owned?.available &&
      !skillsChanged &&
      (record.kind === "chat" || owned.mcpGeneration === this.options.mcpConfig?.runtimeGeneration) &&
      !modelChanged &&
      !workspaceAvailabilityChanged &&
      owned.cwd === record.cwd &&
      (!this.options.modelGateway?.has(sessionId) || this.options.modelGateway.matches(sessionId, owned.modelSelection)) &&
      !needsCapabilityRestart &&
      (!requestedProfile || owned.permissionProfile === requestedProfile) &&
      owned.sandboxMode === sandboxMode
    )
      return { sessionId };
    const resumed = await this.resolveResumeSelection(
      record.modelSelection,
      selection,
    );
    const { modelSelection, environment } = resumed;
    const needsCustomDefinition =
      record.kind === "chat" &&
      modelSelection.provider !== BOS_OFFICIAL_PROVIDER &&
      !isBuiltInProvider(modelSelection.provider) &&
      modelSelection.provider !== "openai-codex" &&
      modelSelection.provider !== "xai-oauth";
    const customService = needsCustomDefinition
      ? await this.options.getCustomConnectionService?.()
      : undefined;
    if (needsCustomDefinition && !customService?.resolveChatModelDefinition)
      throw new Error("Chat model definition is unavailable");
    const chatLayout =
      record.kind === "chat"
        ? await prepareChatRuntime({
            sessionRoot: this.options.paths.sessionRoot,
            sessionId,
            selection: modelSelection,
            customConnection: await customService?.resolveChatModelDefinition?.(
              modelSelection.provider,
              modelSelection.modelId,
            ),
          })
        : undefined;
    if (chatLayout && cwd !== chatLayout.cwd)
      throw new Error("Chat private workspace does not match its session");
    if (
      workspaceCwd && !chatLayout && !(await this.options.authorizeWorkspace(workspaceCwd))
    )
      throw new Error("saved OMP workspace is not authorized");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (workspaceCwd && record.worktree?.releasing) {
      if (owned) await this.stopSession(sessionId);
      const recordedCwd = await nativeRecordedWorkspace(directory);
      if (!recordedCwd || (await realpath(recordedCwd)) !== cwd)
        throw new Error(
          "OMP session release has not returned its native workspace to the source",
        );
      const checkout = { sessionId, sourceCwd: cwd, ...record.worktree };
      let removed = false;
      try {
        if (record.worktree.releaseAction === "discard")
          await this.options.worktreeService.discard(
            checkout,
            record.worktree.releaseCommit,
          );
        else await this.options.worktreeService.finishRemoval(checkout);
        removed = true;
      } catch (error) {
        // A source change can make cleanup unsafe after native cwd returned.
        // Keep an existing, verified checkout usable; its source-bound journal
        // is moved back below. Missing/unowned checkouts still fail closed.
        await this.options.worktreeService
          .executionDirectory(checkout)
          .catch(() => {
            throw error;
          });
        await this.sessionIndex.markWorktreeReleasing(sessionId, false);
        delete record.worktree.releasing;
        delete record.worktree.releaseAction;
        delete record.worktree.releaseCommit;
      }
      if (removed) {
        await this.sessionIndex.setWorktree(sessionId, null);
        delete record.worktree;
      }
    }
    const executionCwd = fallbackCwd ?? (record.worktree
      ? await realpath(
          await this.options.worktreeService.executionDirectory({
            sessionId,
            sourceCwd: cwd,
            ...record.worktree,
          }),
        )
      : cwd);
    // Rebuild for deferred configuration changes, revocation or workspace
    // availability changes. Preserve the reserved prompt only when its launch
    // policy and workspace remain valid, and keep remembered approvals in that
    // maintenance case.
    if (owned) {
      const retainForMaintenance = owned.available &&
        !refreshRevokedCapabilities && !workspaceAvailabilityChanged &&
        owned.cwd === cwd && owned.permissionProfile === permissionProfile &&
        owned.sandboxMode === sandboxMode;
      await this.stopForMaintenance(sessionId, retainForMaintenance);
    }
    const sessionOptions: OmpSessionOptions = {
      kind: record.kind,
      autoTitle: this.options.autoTitleEnabled?.() === true && !record.sdkConversation &&
        record.titleSource !== "user" && !isImageGeneratorModel(modelSelection.modelId),
      cwd: executionCwd,
      ompConfigDirectory:
        chatLayout?.configDirectory ?? this.options.paths.ompConfigDirectory,
      sessionDirectory: directory,
      environment,
      modelSelection,
      permissionProfile,
      sandboxSourceCwd: cwd,
      workspaceMissing: !workspaceCwd,
      sandboxMode,
      imageModelSelector: await this.imageModelSelectorFor(modelSelection.provider, modelSelection.modelId),
    };
    if (workspaceCwd && record.worktree) {
      const recordedCwd = await nativeRecordedWorkspace(directory);
      if (recordedCwd) {
        const actual = await realpath(recordedCwd);
        if (actual !== cwd && actual !== executionCwd)
          throw new Error(
            "OMP session workspace does not match its owned index",
          );
        if (actual === cwd && cwd !== executionCwd) {
          // Recover an interrupted relocation using only the indexed source and
          // verified managed checkout. The SDK owns every journal rewrite.
          await this.startProcess(sessionId, { ...sessionOptions, cwd });
          try {
            await this.options.manager.request(sessionId, {
              type: "bosagent_move_cwd",
              cwd: executionCwd,
              sessionDirectory: directory,
            });
          } finally {
            await this.options.manager.stop(sessionId);
          }
        }
      }
    }
    await this.startProcess(sessionId, sessionOptions);
    if (!record.modelSelection || resumed.replacedSavedSelection) {
      try {
        if (resumed.replacedSavedSelection)
          await this.sessionIndex.replaceModel(sessionId, modelSelection);
        else await this.sessionIndex.selectModel(sessionId, modelSelection);
      } catch (error) {
        await this.options.manager.stop(sessionId).catch(() => undefined);
        throw error;
      }
    }
    if (permissionProfile !== record.permissionProfile) {
      try {
        await this.sessionIndex.setPermissionProfile(
          sessionId,
          permissionProfile,
        );
      } catch (error) {
        await this.options.manager.stop(sessionId).catch(() => undefined);
        throw error;
      }
    }
    this.trackSession(
      sessionId,
      cwd,
      directory,
      modelSelection,
      permissionProfile,
      executionCwd,
      undefined,
      sandboxMode,
      !workspaceCwd,
    );
    return { sessionId };
  }

  async createManagedWorktree(sessionId: string): Promise<ManagedOmpWorktree> {
    const session = this.sessions.get(sessionId);
    if (!isSafeSessionId(sessionId) || !session?.available)
      throw new Error("OMP session is not owned or available to this host");
    if (session.permissionProfile !== "default")
      throw new Error("read-only sessions do not need a writable worktree");
    const record = await this.sessionIndex.get(sessionId);
    if (!record || record.worktree)
      throw new Error(
        "OMP session already has a managed worktree or is not indexed",
      );
    const modelSelection = this.requireSelection(record.modelSelection);
    const environment = await this.credentialsFromVault(modelSelection);
    const created = await this.options.worktreeService.create(
      sessionId,
      session.cwd,
    );
    try {
      await this.sessionIndex.setWorktree(sessionId, {
        path: created.path,
        executionCwd: created.executionCwd,
        branch: created.branch,
        baseCommit: created.baseCommit,
      });
    } catch (error) {
      await this.options.worktreeService
        .removeClean(created)
        .catch(() => undefined);
      throw error;
    }
    // Keep native history and its artifacts in the same owned directory while
    // moving the SDK's cwd binding. Cached tools are rebuilt by the restart.
    try {
      await this.options.manager.request(sessionId, {
        type: "bosagent_move_cwd",
        cwd: created.executionCwd,
        sessionDirectory: session.directory,
      });
    } catch (error) {
      // A timed-out RPC may still be writing. Stop it before retaining ownership
      // metadata; never remove a checkout whose relocation result is uncertain.
      await this.options.manager.stop(sessionId);
      session.unsubscribeRuntime();
      this.sessions.delete(sessionId);
      throw error;
    }
    await this.withApprovalMaintenance(sessionId, () => this.options.manager.stop(sessionId));
    session.unsubscribeRuntime();
    this.sessions.delete(sessionId);
    try {
      await this.startProcess(sessionId, {
        cwd: created.executionCwd,
        ompConfigDirectory: this.options.paths.ompConfigDirectory,
        sessionDirectory: session.directory,
        environment,
        modelSelection,
        permissionProfile: session.permissionProfile,
        sandboxSourceCwd: session.cwd,
        sandboxMode: await resolveSandboxMode(this.options.sandboxMode, sessionId, session.permissionProfile),
      });
      const binding = z
        .object({
          cwd: z.string().min(1).max(4096),
          processCwd: z.string().min(1).max(4096),
        })
        .passthrough()
        .parse(
          await this.options.manager.request(sessionId, {
            type: "bosagent_workspace_state",
          }),
        );
      const expected = await realpath(created.executionCwd);
      if (
        (await realpath(binding.cwd)) !== expected ||
        (await realpath(binding.processCwd)) !== expected
      )
        throw new Error(
          "OMP workspace binding does not match the managed execution directory",
        );
      this.trackSession(
        sessionId,
        session.cwd,
        session.directory,
        modelSelection,
        session.permissionProfile,
        created.executionCwd,
        session.listeners,
        await resolveSandboxMode(this.options.sandboxMode, sessionId, session.permissionProfile),
      );
    } catch (error) {
      await this.options.manager.stop(sessionId);
      for (const listener of session.listeners)
        listener({
          sessionId,
          type: "runtime.status",
          status: "interrupted",
          reason: "process_failure",
          message: "Managed worktree startup failed",
        });
      session.listeners.clear();
      throw error;
    }
    return created;
  }

  async renameSession(
    sessionId: string,
    title: string,
  ): Promise<OmpSessionListItem> {
    const {
      sessionId: id,
      title: nextTitle,
      permissionProfile,
      modelSelection,
      createdAt,
      updatedAt,
      archivedAt,
    } = await this.sessionIndex.rename(sessionId, title);
    return {
      sessionId: id,
      title: nextTitle,
      permissionProfile,
      modelSelection,
      createdAt,
      updatedAt,
      ...(archivedAt ? { archivedAt } : {}),
    };
  }

  async applyManagedWorktree(sessionId: string): Promise<boolean> {
    const record = await this.sessionIndex.get(sessionId);
    if (!record) throw new Error("OMP session was not found in the host index");
    if (!record.worktree) return false;
    await this.options.worktreeService.apply({
      sessionId,
      sourceCwd: record.cwd,
      ...record.worktree,
    });
    return true;
  }

  async releaseManagedWorktree(sessionId: string): Promise<boolean> {
    return this.removeManagedWorktree(sessionId, "applied");
  }

  async discardManagedWorktree(sessionId: string): Promise<boolean> {
    return this.removeManagedWorktree(sessionId, "discard");
  }

  private async removeManagedWorktree(
    sessionId: string,
    action: "applied" | "discard",
  ): Promise<boolean> {
    const record = await this.sessionIndex.get(sessionId);
    if (!record?.worktree)
      throw new Error("OMP session has no managed worktree");
    const checkout = { sessionId, sourceCwd: record.cwd, ...record.worktree };
    const discardCommit =
      action === "discard"
        ? await this.options.worktreeService.prepareDiscard(checkout)
        : undefined;
    if (action === "applied")
      await this.options.worktreeService.assertApplied(checkout);
    await this.resumeSession(sessionId);
    const session = this.sessions.get(sessionId)!;
    try {
      await this.options.manager.request(sessionId, {
        type: "bosagent_move_cwd",
        cwd: record.cwd,
        sessionDirectory: session.directory,
      });
    } catch (error) {
      await this.stopSession(sessionId);
      throw error;
    }
    await this.stopForMaintenance(sessionId, true);
    // Persist the source binding before deleting a checkout. Restart can finish
    // either side of the disk-removal/index-update interruption window.
    await this.sessionIndex.markWorktreeReleasing(
      sessionId,
      true,
      action,
      discardCommit,
    );
    const retainedBranch =
      action === "discard"
        ? await this.options.worktreeService.discard(checkout, discardCommit)
        : await this.options.worktreeService.removeApplied(checkout);
    await this.sessionIndex.setWorktree(sessionId, null);
    await this.resumeSession(sessionId);
    return retainedBranch;
  }

  async archiveSession(
    sessionId: string,
    archived: boolean,
  ): Promise<OmpSessionListItem> {
    if (archived) this.options.clearSessionToolApprovals?.(sessionId);
    const {
      sessionId: id,
      title,
      permissionProfile,
      modelSelection,
      createdAt,
      updatedAt,
      archivedAt,
    } = await this.sessionIndex.archive(sessionId, archived);
    return {
      sessionId: id,
      title,
      permissionProfile,
      ...(modelSelection ? { modelSelection } : {}),
      createdAt,
      updatedAt,
      ...(archivedAt ? { archivedAt } : {}),
    };
  }

  async prompt(
    sessionId: string,
    message: string,
    signal?: AbortSignal,
    images?: OmpImageInput[],
    runId?: string,
    originContext?: OmpOriginContext,
  ): Promise<unknown> {
    if (!isSafeSessionId(sessionId))
      throw new Error("OMP session is not owned by this host");
    const session = this.sessions.get(sessionId);
    if (!session?.available)
      throw new Error("OMP session is not owned by this host");
    if (!this.options.promptEnabled)
      throw new Error(
        "OMP prompts are disabled until permission and approval UI is connected",
      );
    if (
      typeof message !== "string" ||
      message.trim().length === 0 ||
      Buffer.byteLength(message, "utf8") > 900_000
    ) {
      throw new Error("prompt message is invalid or too large");
    }
    const command = { type: "prompt", message, ...ompImageInput(images) };
    const wire = `${JSON.stringify({ ...command, id: "00000000-0000-4000-8000-000000000000" })}\n`;
    if (Buffer.byteLength(wire, "utf8") > OMP_RPC_FRAME_LIMIT_BYTES)
      throw new UserFacingError({
        kind: "failed",
        outcome: "not_started",
        reason: "消息和附件内容超过单次发送上限，请减少附件或拆分发送。",
      });
    return this.options.manager.request(
      sessionId,
      command,
      { signal, originContext: { ...originContext, ...(runId ? { runId } : {}) } },
    );
  }

  async steer(
    sessionId: string,
    message: string,
    images?: OmpImageInput[],
    originContext?: OmpOriginContext,
  ): Promise<unknown> {
    const checkCurrent = this.steerGuard(sessionId);
    checkCurrent();
    if ((await this.sessionIndex.get(sessionId))?.kind === "chat")
      throw new Error("Chat does not queue work prompts");
    checkCurrent();
    return this.queueMessage(sessionId, message, "steer", images, originContext);
  }

  /** Bind a steering attempt to the owned process before any asynchronous preparation. */
  steerGuard(sessionId: string): () => void {
    const session = this.sessions.get(sessionId);
    return () => {
      if (!isSafeSessionId(sessionId) || !session?.available || this.sessions.get(sessionId) !== session)
        throw new UserFacingError({
          kind: "unavailable", outcome: "not_started",
          reason: "当前任务的运行进程已退出或已更换，消息未交给模型。",
        });
    };
  }

  async followUp(
    sessionId: string,
    message: string,
    images?: OmpImageInput[],
    originContext?: OmpOriginContext,
  ): Promise<unknown> {
    if ((await this.sessionIndex.get(sessionId))?.kind === "chat")
      throw new Error("Chat does not queue work prompts");
    return this.queueMessage(sessionId, message, "follow_up", images, originContext);
  }

  private async queueMessage(
    sessionId: string,
    message: string,
    type: "steer" | "follow_up",
    images?: OmpImageInput[],
    originContext?: OmpOriginContext,
  ): Promise<unknown> {
    if (!isSafeSessionId(sessionId) || !this.sessions.get(sessionId)?.available)
      throw new Error("OMP session is not owned by this host");
    if (!this.options.promptEnabled)
      throw new Error(
        "OMP prompts are disabled until permission and approval UI is connected",
      );
    if (
      typeof message !== "string" ||
      message.trim().length === 0 ||
      Buffer.byteLength(message, "utf8") > 900_000
    )
      throw new Error("prompt message is invalid or too large");
    return this.options.manager.request(sessionId, {
      type,
      message,
      ...ompImageInput(images),
    }, { originContext });
  }

  async compactSession(sessionId: string): Promise<unknown> {
    if (!isSafeSessionId(sessionId) || !this.sessions.get(sessionId)?.available)
      throw new Error("OMP session is not owned or available to this host");
    return this.options.manager.request(sessionId, { type: "compact" });
  }

  async navigateSession(
    sessionId: string,
    entryId: string,
  ): Promise<{
    cancelled: boolean;
    aborted: boolean;
    editorText: string | null;
  }> {
    if ((await this.sessionIndex.get(sessionId))?.kind === "chat")
      throw new Error("Chat cannot use this work capability");
    if (!isSafeSessionId(sessionId) || !this.sessions.get(sessionId)?.available)
      throw new Error("OMP session is not owned or available to this host");
    if (typeof entryId !== "string" || !entryId.length || entryId.length > 200)
      throw new Error("OMP history entry id is invalid");
    const result = await this.options.manager.request(sessionId, {
      type: "bosagent_navigate",
      entryId,
    });
    return z
      .object({
        cancelled: z.boolean(),
        aborted: z.boolean(),
        editorText: z.string().max(900_000).nullable(),
      })
      .strict()
      .parse(result);
  }

  async forkSession(
    sessionId: string,
    entryId: string,
    position: "before" | "at",
  ): Promise<SessionSummary> {
    if (!isSafeSessionId(sessionId) || !this.sessions.get(sessionId)?.available)
      throw new Error("OMP session is not owned or available to this host");
    if (
      typeof entryId !== "string" ||
      !entryId.length ||
      entryId.length > 200 ||
      !["before", "at"].includes(position)
    )
      throw new Error("OMP fork position is invalid");
    const record = await this.sessionIndex.get(sessionId);
    if (!record || record.archivedAt)
      throw new Error("OMP source session is unavailable");
    if (record.kind === "chat")
      throw new Error("普通聊天请使用 New Chat 创建全新对话。");
    if (record.worktree)
      throw new Error("请先处理当前会话的隔离检出，再复制分支。");
    return forkOwnedSession({ paths: this.options.paths, manager: this.options.manager,
      index: this.sessionIndex, record, sessionId, entryId, position,
      stop: () => this.stopSession(sessionId) });
  }

  async computerCommand(
    sessionId: string,
    command: { type: string; [key: string]: unknown },
  ): Promise<unknown> {
    if (!isSafeSessionId(sessionId) || !this.sessions.get(sessionId)?.available)
      throw new Error("Computer session is not owned by this host");
    if (
      command.type !== "bosagent_computer_context" &&
      command.type !== "bosagent_computer_status" &&
      command.type !== "bosagent_computer_probe" &&
      command.type !== "bosagent_computer_preview"
    )
      throw new Error("Computer command is not available");
    return this.options.manager.request(sessionId, command, {
      timeoutMs: command.type === "bosagent_computer_probe" ? 30_000 : 8000,
    });
  }

  async browserContext(command: BrowserContextCommand): Promise<void> {
    const id = command.identity.sessionId,
      session = this.sessions.get(id);
    if (!isSafeSessionId(id) || !session?.available)
      throw new Error("Browser session is not owned by this host");
    if (
      (command.action === "begin" || command.action === "resume") &&
      session.permissionProfile !== "default"
    )
      throw new Error("Read-only sessions cannot execute browser actions");
    if (
      command.identity.executionCwd !== null &&
      command.identity.executionCwd !== (await this.workspaceDirectory(id))
    )
      throw new Error("Browser execution workspace is stale");
    if (
      command.identity.sourceCwd !== null &&
      command.identity.sourceCwd !== session.cwd
    )
      throw new Error("Browser source workspace is stale");
    try {
      await this.options.manager.request(
        id,
        { type: "bosagent_browser_context", ...command },
        { timeoutMs: 5000 },
      );
    } catch (error) {
      session.available = false;
      await this.options.manager.stop(id).catch(() => {});
      throw error;
    }
  }

  async configureSession(
    sessionId: string,
    raw: Pick<ConfigInput, "thinking" | "compaction" | "retry">,
    originContext?: OmpOriginContext,
  ): Promise<void> {
    if (!isSafeSessionId(sessionId) || !this.sessions.get(sessionId)?.available)
      throw new Error("OMP session is not owned or available to this host");
    const settings = configInputSchema
      .pick({ thinking: true, compaction: true, retry: true })
      .parse(raw);
    const hostOperationId = diagnosticsOperationReference(originContext?.hostOperationId ?? randomUUID());
    const scope: DiagnosticsScope = { sessionId: diagnosticsSessionReference(sessionId), hostOperationId,
      ...(originContext?.runId ? { runId: diagnosticsRunReference(originContext.runId) } : {}) };
    const configure = async (item: "thinking" | "compaction" | "retry", request: OmpRpcCommand) => {
      try {
        await this.options.manager.request(sessionId, request, originContext ? { originContext } : undefined);
        this.options.hostDiagnostics?.recordPromptConfig(scope, { hostOperationId, item, outcome: "succeeded" });
      } catch (error) {
        this.options.hostDiagnostics?.recordPromptConfig(scope, { hostOperationId, item, outcome: "failed", reasonCode: "rpc_failed" });
        throw error;
      }
    };
    await configure("thinking", {
      type: "set_thinking_level",
      level: settings.thinking,
    });
    await configure("compaction", {
      type: "set_auto_compaction",
      enabled: settings.compaction,
    });
    await configure("retry", {
      type: "set_auto_retry",
      enabled: settings.retry,
    });
  }

  async abortSession(sessionId: string, runId?: string): Promise<void> {
    if (!isSafeSessionId(sessionId) || !this.sessions.has(sessionId))
      throw new Error("OMP session is not owned by this host");
    this.approvalReviews.cancel(sessionId);
    await this.options.manager.request(
      sessionId,
      { type: "abort" },
      { ...(runId ? { originContext: { runId } } : {}) },
    );
    // Native abort only drains the foreground loop. Background task results
    // can wake it again; retire their owning process before Stop completes.
    await this.stopExecution(sessionId);
  }

  /** User Stop retires the process and run capabilities, not logical consent. */
  async stopExecution(sessionId: string): Promise<void> {
    await this.withApprovalMaintenance(sessionId, () => this.stopOwnedSession(sessionId, true, true));
  }

  async respondUiRequest(
    sessionId: string,
    requestId: string,
    response: OmpExtensionUiResponse,
    otherText?: string,
  ): Promise<void> {
    if (!isSafeSessionId(sessionId) || !this.sessions.has(sessionId))
      throw new Error("OMP session is not owned by this host");
    await this.options.manager.respondUiRequest(sessionId, requestId, response, otherText);
  }

  async hasConversationContext(sessionId: string): Promise<boolean> {
    if (!isSafeSessionId(sessionId) || !this.sessions.has(sessionId))
      throw new Error("OMP session is not owned by this host");
    return hasOmpConversationContext(this.options.manager, sessionId);
  }

  async getHistory(sessionId: string): Promise<OmpHistoryReply> {
    if (!isSafeSessionId(sessionId) || !this.sessions.has(sessionId))
      throw new Error("OMP session is not owned by this host");
    return readOmpSessionHistory(this.options.manager, sessionId);
  }

  async reviewApproval(sessionId: string, runId: string, tool: ToolCard,
    context: { userMessages: readonly string[]; assistantText: string; recentActions?: readonly string[] },
    workspacePath?: string) {
    const session = this.sessions.get(sessionId);
    if (this.shuttingDown || !session?.available || session.permissionProfile !== "default") throw new Error("Review session is unavailable");
    return this.approvalReviews.review(sessionId, runId, session.modelSelection, tool, workspacePath,
      this.hasEnforcedSandbox(sessionId), async () => ({ leafId: null, messages: [
        ...context.userMessages.map(text => ({ role: "user" as const, text })),
        { role: "assistant" as const, text: context.assistantText },
      ] }), context.recentActions ?? []);
  }

  async branchFrom(
    sessionId: string,
    entryId: string,
  ): Promise<{ cancelled: boolean; text?: string }> {
    if ((await this.sessionIndex.get(sessionId))?.kind === "chat")
      throw new Error("Chat cannot use this work capability");
    if (!isSafeSessionId(sessionId) || !this.sessions.has(sessionId))
      throw new Error("OMP session is not owned by this host");
    if (
      typeof entryId !== "string" ||
      entryId.length === 0 ||
      entryId.length > 200
    )
      throw new Error("OMP history entry is invalid");
    const result = await this.options.manager.request<{
      cancelled?: unknown;
      text?: unknown;
    }>(sessionId, { type: "branch", entryId });
    return {
      cancelled: result?.cancelled === true,
      ...(typeof result?.text === "string"
        ? { text: result.text.slice(0, 100_000) }
        : {}),
    };
  }

  async getGitStatus(sessionId: string): Promise<GitStatus> {
    if ((await this.sessionIndex.get(sessionId))?.kind === "chat")
      throw new Error("Chat cannot use this work capability");
    return readGitStatus(this.ownedWorkspace(sessionId));
  }

  async getWorkspaceDiff(sessionId: string): Promise<WorkspaceDiff> {
    if ((await this.sessionIndex.get(sessionId))?.kind === "chat")
      throw new Error("Chat cannot use this work capability");
    return readWorkspaceDiff(this.ownedWorkspace(sessionId));
  }

  private ownedWorkspace(sessionId: string): string {
    const session = this.sessions.get(sessionId);
    if (!isSafeSessionId(sessionId) || !session?.available)
      throw new Error("OMP session is not owned or available to this host");
    return session.cwd;
  }

  async workspaceDirectory(sessionId: string): Promise<string> {
    this.ownedWorkspace(sessionId);
    const session = this.sessions.get(sessionId)!;
    const record = await this.sessionIndex.get(sessionId);
    if (!record || record.cwd !== session.cwd)
      throw new Error("OMP workspace no longer matches its owned index");
    await requireWorkspaceDirectory(record.cwd);
    const cwd = await requireWorkspaceDirectory(
      record.worktree
        ? await this.options.worktreeService.executionDirectory({
            sessionId,
            sourceCwd: record.cwd,
            ...record.worktree,
          })
        : record.cwd,
    );
    if (
      this.sessions.get(sessionId) !== session ||
      !session.available ||
      cwd !== (await realpath(session.executionCwd))
    ) {
      throw new Error("OMP execution workspace changed while preparing input");
    }
    return cwd;
  }

  subscribe(
    sessionId: string,
    handler: (event: BosagentRuntimeEvent) => void,
  ): RuntimeEventSubscription {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error("OMP session is not owned by this host");
    return subscribeRuntimeEvents(session.listeners, handler);
  }

  async stopSession(sessionId: string): Promise<void> {
    await this.stopOwnedSession(sessionId, true);
  }

  private reportStopCleanupFailure(
    sessionId: string,
    phase: "beforeStopSession" | "detachOAuth",
    error: unknown,
  ): void {
    try {
      this.options.onStopCleanupFailure?.({
        sessionId,
        phase,
        error: error instanceof Error ? error : new Error(String(error)),
      });
    } catch {
      // Cleanup diagnostics must never prevent the stop from completing.
    }
  }

  private async imageModelSelectorFor(provider: string, modelId: string): Promise<string | undefined> {
    if (isBuiltInProvider(provider) || provider === "openai-codex" || provider === "xai-oauth")
      return currentModelImageSelector(provider, modelId);
    if (provider === BOS_OFFICIAL_PROVIDER) return undefined;
    const service = await this.options.getCustomConnectionService?.();
    return service?.imageModelSelector?.(provider, modelId);
  }

  /** Release a private scheduled Ask process while keeping its saved session history intact. */
  async releaseScheduledSession(sessionId: string): Promise<void> {
    await this.stopOwnedSession(sessionId, false);
  }

  private emitInterrupted(sessionId: string, reason: "user_stop" | "process_failure", message?: string, origin?: OmpRuntimeOrigin): void {
    publishRuntimeEventDetached(
      runtimeInterruption(sessionId, reason, origin, message),
      this.options.onRuntimeEvent,
    );
  }

  private async stopOwnedSession(
    sessionId: string,
    publishInterruption: boolean,
    preserveConsent = false,
    revokedRun?: () => boolean,
  ): Promise<void> {
    this.approvalReviews.cancel(sessionId);
    this.boundedSessions.delete(sessionId);
    if (!preserveConsent && (publishInterruption || !this.approvalMaintenance.has(sessionId))) this.options.clearSessionToolApprovals?.(sessionId);
    // Start browser/UI cleanup without putting it in front of process
    // termination. Stop must reach SIGTERM even if a browser relay is slow.
    void Promise.resolve()
      .then(() => this.options.beforeStopSession?.(sessionId))
      .catch((error) =>
        this.reportStopCleanupFailure(sessionId, "beforeStopSession", error),
      );
    const session = this.sessions.get(sessionId);
    const starting = this.startingSessions.get(sessionId);
    const listeners = new Set(revokedRun ? session?.listeners : undefined);
    if (starting) starting.revoked = true;
    this.oauthSessions.delete(sessionId);
    this.sessions.delete(sessionId);
    session?.unsubscribeRuntime();
    session?.listeners.clear();
    try {
      if (session || starting) await this.options.manager.stop(sessionId);
      // An idle checkout rebind is expected maintenance. Publishing interruption
      // here would erase the next prompt's already reserved run identity.
      if (session && publishInterruption)
        this.emitInterrupted(sessionId, "user_stop", undefined, session.origin);
    } catch (error) {
      if (session && !publishInterruption && !revokedRun)
        this.emitInterrupted(sessionId, "process_failure", undefined, session.origin);
      throw error;
    } finally {
      if (revokedRun?.())
        deliverRuntimeEvent(runtimeInterruption(sessionId, "process_failure", session?.origin,
          "记忆访问权限已变化，任务已中断。"), listeners, this.options.onRuntimeEvent);
      try {
        await this.options.modelGateway?.detach(sessionId);
        await this.options.detachOAuth?.(sessionId);
      } catch (error) {
        this.reportStopCleanupFailure(sessionId, "detachOAuth", error);
      }
    }
  }

  private async stopForMaintenance(sessionId: string, retain: boolean): Promise<void> {
    if (!retain) return this.stopOwnedSession(sessionId, false);
    return this.withApprovalMaintenance(sessionId, () => this.stopOwnedSession(sessionId, false));
  }

  private async withApprovalMaintenance(sessionId: string, operation: () => Promise<void>): Promise<void> {
    this.approvalMaintenance.add(sessionId);
    try {
      await operation();
    } catch (error) {
      this.options.clearSessionToolApprovals?.(sessionId);
      throw error;
    } finally {
      this.approvalMaintenance.delete(sessionId);
    }
  }

  async stopSubagent(sessionId: string, nativeId: string): Promise<void> {
    if ((await this.sessionIndex.get(sessionId))?.kind === "chat")
      throw new Error("Chat cannot use this work capability");
    const session = this.sessions.get(sessionId);
    if (!isSafeSessionId(sessionId) || !session?.available)
      throw new Error("OMP session is not owned or active");
    if (!nativeId || nativeId.length > 200)
      throw new Error("OMP subagent identity is invalid");
    const result = await this.options.manager.request<{ stopped: boolean }>(
      sessionId,
      { type: "bosagent_stop_subagent", subagentId: nativeId },
      // A child can be stuck inside a long-running tool or provider call. Do
      // not leave Stop waiting for the general 30-second RPC timeout; the
      // orchestration layer will stop the owning process if this RPC stalls.
      { timeoutMs: 2_000 },
    );
    if (result?.stopped !== true)
      throw new Error("OMP did not stop its owned subagent");
  }

  async stopProviderSessions(
    providerId: string,
    credentialKind?: "oauth" | "api_key",
  ): Promise<void> {
    const pending = [...this.startingSessions].filter(
      ([, entry]) =>
        entry.provider === providerId &&
        (!credentialKind || !entry.kind || entry.kind === credentialKind),
    );
    for (const [, entry] of pending) entry.revoked = true;
    for (const [id] of pending) await this.stopSession(id);
    const records = await this.sessionIndex.list();
    for (const record of records)
      if (
        record.modelSelection?.provider === providerId &&
        this.sessions.has(record.sessionId) &&
        (!credentialKind ||
          (credentialKind === "oauth") ===
            this.oauthSessions.has(record.sessionId))
      ) {
        await this.stopSession(record.sessionId);
      }
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    await this.approvalReviews.dispose();
    this.boundedSessions.clear();
    const ids = [
      ...new Set([...this.sessions.keys(), ...this.startingSessions.keys()]),
    ];
    for (const entry of this.startingSessions.values()) entry.revoked = true;
    for (const session of this.sessions.values()) {
      session.unsubscribeRuntime();
      session.listeners.clear();
    }
    this.sessions.clear();
    this.oauthSessions.clear();
    try {
      await this.options.manager.shutdown();
    } finally {
      await this.options.modelGateway?.shutdown();
      for (const id of ids) await this.options.detachOAuth?.(id);
    }
  }

  private requireSelection(raw: unknown): OmpModelSelection {
    const parsed = ompModelSelectionSchema.safeParse(raw);
    if (!parsed.success)
      throw new Error("请明确选择供应商和有效的模型 ID，再创建或恢复会话。");
    return parsed.data;
  }

  private async resolveResumeSelection(
    saved: OmpSavedModelSelection | undefined,
    replacement: unknown,
  ): Promise<{
    modelSelection: OmpModelSelection;
    environment: Record<string, string>;
    replacedSavedSelection: boolean;
  }> {
    if (!saved) {
      const modelSelection = this.requireSelection(replacement);
      return {
        modelSelection,
        environment: await this.credentialsFromVault(modelSelection),
        replacedSavedSelection: false,
      };
    }
    const modelSelection = requireSavedSessionModel(saved);
    try {
      return {
        modelSelection,
        environment: await this.credentialsFromVault(modelSelection),
        replacedSavedSelection: false,
      };
    } catch (error) {
      if (
        isBuiltInProvider(modelSelection.provider) ||
        modelSelection.provider === "openai-codex" ||
        modelSelection.provider === "xai-oauth" ||
        replacement === undefined
      )
        throw error;
      const replacementSelection = this.requireSelection(replacement);
      return {
        modelSelection: replacementSelection,
        environment: await this.credentialsFromVault(replacementSelection),
        replacedSavedSelection: true,
      };
    }
  }

  private credentialsFromVault(selection: OmpModelSelection): Promise<Record<string, string>> {
    return resolveSessionCredentials(selection, this.options);
  }

  async preflightCredentials(selection: OmpModelSelection): Promise<void> {
    await this.credentialsFromVault(selection);
  }

  async setModel(
    sessionId: string,
    provider: OmpModelSelection["provider"],
    modelId: string,
  ): Promise<boolean> {
    const hostOperationId = diagnosticsReference("operation", randomUUID());
    const started = performance.now();
    const context = modelOperationContext("select", { providerId: provider, model: modelId });
    let stage: "resolve" | "retarget" | "rpc" = "resolve";
    let rollback: (() => void) | undefined;
    const sessionRef = diagnosticsSessionReference(sessionId);
    const scope: DiagnosticsScope = { sessionId: sessionRef, hostOperationId };
    if (!this.isActive(sessionId)) {
      this.options.hostDiagnostics?.recordAuthModel(scope, {
        hostOperationId,
        authRoute: "custom",
        action: "check",
        outcome: "noop",
        reasonCode: "inactive",
      });
      return false;
    }
    try {
      const selection = this.requireSelection({ provider, modelId });
      if (provider === BOS_OFFICIAL_PROVIDER || this.sessions.get(sessionId)?.modelSelection.provider === BOS_OFFICIAL_PROVIDER) return false;
      if (this.options.modelGateway?.has(sessionId) && await this.options.hasOAuthCredential?.(provider)) {
        this.options.hostDiagnostics?.recordAuthModel(scope, {
          hostOperationId,
          authRoute: "oauth",
          action: "retarget",
          outcome: "restart_required",
          reasonCode: "oauth_restart",
        });
        return false;
      }
      if (this.options.modelGateway?.has(sessionId)) {
        const credentials = await this.credentialsFromVault(selection);
        stage = "retarget";
        rollback = await this.options.modelGateway.retarget(sessionId, selection, credentials);
      }
      stage = "rpc";
      const selected = await this.options.manager.request<{
        provider: string;
        id: string;
      }>(sessionId, { type: "set_model", provider, modelId });
      if (selected?.provider !== provider || selected.id !== modelId)
        throw new Error("OMP did not select the requested model");
      this.options.hostDiagnostics?.recordAuthModel(scope, {
        hostOperationId,
        authRoute: "api_key",
        action: "bind",
        outcome: "succeeded",
        modelRef: diagnosticsReference("model", JSON.stringify([selected.provider, selected.id])),
      });
      return true;
    } catch (error) {
      recordModelOperationFailure(error, { ...context, stage, elapsedMs: Math.max(0, Math.round(performance.now() - started)) },
        hostOperationId, { host: this.options.hostDiagnostics }, scope);
      let rollbackOk = true;
      try { rollback?.(); } catch { rollbackOk = false; }
      this.options.hostDiagnostics?.recordAuthModel(scope, {
        hostOperationId,
        authRoute: "api_key",
        action: stage === "rpc" ? "rollback" : stage === "retarget" ? "retarget" : "check",
        outcome: stage === "rpc" && rollbackOk ? "succeeded" : "failed",
        ...(stage === "rpc" ? { reasonCode: rollbackOk ? "set_model_failed" as const : "rollback_failed" as const } : {}),
        modelRef: context.modelRef,
      });
      throw error;
    }
  }

  async memoryStatus(sessionId: string): Promise<unknown | null> {
    if (!this.isActive(sessionId)) return null;
    return this.options.manager.request(sessionId, {
      type: "bosagent_memory_status",
    });
  }

  private startProcess(sessionId: string, options: OmpSessionOptions): Promise<void> {
    const mcp = options.kind === "chat" ? undefined : this.options.mcpConfig;
    return mcp
      ? mcp.withRuntimeConfig(() => this.launchProcess(sessionId, options, mcp.runtimeGeneration))
      : this.launchProcess(sessionId, options);
  }

  private async launchProcess(
    sessionId: string,
    options: OmpSessionOptions,
    mcpGeneration?: number,
  ): Promise<void> {
    const sandboxMode =
      options.sandboxMode ??
      (await resolveSandboxMode(this.options.sandboxMode, sessionId, options.permissionProfile));
    options = { ...options, sandboxMode,
      applicationRuntimeDirectory: this.options.paths.ompRoot,
      ...(options.kind !== "chat" && this.options.skillRuntime ? {
        skillRuntime: await this.options.skillRuntime(sessionId, options.cwd, options.sessionDirectory, {
          permissionProfile: options.permissionProfile,
          canAct: sandboxMode !== "read-only",
        }),
      } : {}) };
    this.boundedSessions.delete(sessionId);
    const resolveOAuth = options.modelSelection!.provider !== BOS_OFFICIAL_PROVIDER && this.options.oauthEnvironment;
    const expectedOAuth =
      !!resolveOAuth &&
      (!Object.keys(options.environment ?? {}).length ||
        !!options.environment?.OMP_AUTH_BROKER_URL);
    const starting = {
      provider: options.modelSelection!.provider,
      kind: expectedOAuth ? ("oauth" as const) : ("api_key" as const),
      revoked: false,
      mcpGeneration,
    };
    this.startingSessions.set(sessionId, starting);
    const requireCurrent = () => {
      if (
        this.shuttingDown ||
        starting.revoked ||
        this.startingSessions.get(sessionId) !== starting
      )
        throw new Error("账户授权已变化，会话启动已停止。");
    };
    try {
      const sandboxPaths = await this.options.sandboxPaths?.();
      options = sessionSandbox(options, sandboxMode, this.sessions.get(sessionId)?.cwd,
        this.options.paths.hostExpertDirectory,
        options.kind === "chat" ? [] : await this.options.projectSourceFolders?.(sessionId) ?? [], sandboxPaths);
      requireCurrent();
      if (options.modelSelection && resolveOAuth) {
        const oauth = await resolveOAuth(
          sessionId,
          options.modelSelection.provider,
        );
        requireCurrent();
        if (!!oauth !== expectedOAuth)
          throw new Error("账户授权已变化，会话启动已停止。");
        if (oauth) this.oauthSessions.add(sessionId);
        else this.oauthSessions.delete(sessionId);
        options = {
          ...options,
          environment:
            oauth ?? (await this.credentialsFromVault(options.modelSelection)),
        };
      }
      if (this.options.modelGateway && !options.environment.OMP_AUTH_BROKER_URL) {
        options = { ...options, environment: await this.options.modelGateway.attach(sessionId, options.modelSelection!, options.environment) };
        requireCurrent();
      }
      if (options.kind !== "chat" && this.options.mcpEnvironment) {
        const mcpEnv = await this.options.mcpEnvironment(
          sessionId,
          options.environment ?? {},
        );
        requireCurrent();
        options = {
          ...options,
          environment: { ...options.environment, ...mcpEnv },
        };
      }
      if (options.kind !== "chat" && this.options.expertContext) {
        options = {
          ...options,
          expertContext: await this.options.expertContext(sessionId),
        };
        requireCurrent();
      }
      requireCurrent();
      await this.options.manager.start(sessionId, options);
      if (options.skillRuntime) this.skillRevisions.set(sessionId, options.skillRuntime.revision);
      requireCurrent();
      if (options.executionSandbox?.kind === "macos-seatbelt" && this.options.modelGateway?.has(sessionId) && await this.options.canAutoApproveSandboxed?.()) {
        requireCurrent();
        this.boundedSessions.add(sessionId);
      }
    } catch (error) {
      if (this.startingSessions.get(sessionId) === starting)
        this.startingSessions.delete(sessionId);
      this.oauthSessions.delete(sessionId);
      this.options.clearSessionToolApprovals?.(sessionId);
      try {
        await this.options.manager.stop(sessionId).catch(() => undefined);
      } finally {
        await this.options.modelGateway?.detach(sessionId);
        await this.options.detachOAuth?.(sessionId);
      }
      throw error;
    }
  }

  private trackSession(
    sessionId: string,
    cwd: string,
    directory: string,
    modelSelection: OmpModelSelection,
    permissionProfile: PermissionProfile,
    executionCwd = cwd,
    listeners = new Set<(event: BosagentRuntimeEvent) => void>(),
    sandboxMode: OmpSandboxMode = permissionProfile === "default"
      ? "workspace-write"
      : "read-only",
    workspaceMissing = false,
  ): void {
    const starting = this.startingSessions.get(sessionId);
    if (this.shuttingDown || starting?.revoked)
      throw new Error("账户授权已变化，会话启动已停止。");
    this.startingSessions.delete(sessionId);
    const session: OwnedSession = {
      mcpGeneration: starting?.mcpGeneration,
      cwd,
      executionCwd,
      workspaceMissing,
      directory,
      modelSelection,
      permissionProfile,
      sandboxMode,
      available: true,
      listeners,
      unsubscribeRuntime: () => undefined,
    };
    session.unsubscribeRuntime = this.options.manager.subscribe(
      sessionId,
      (event) => {
        if (event.origin) session.origin = event.origin;
        if (event.type === "runtime.status" && event.status === "interrupted") {
          this.approvalReviews.cancel(sessionId);
          session.available = false;
          this.boundedSessions.delete(sessionId);
          void this.options.modelGateway?.detach(sessionId);
        }
        deliverRuntimeEvent(event, session.listeners, this.options.onRuntimeEvent);
      },
    );
    this.sessions.set(sessionId, session);
    for (const listener of listeners)
      listener({ sessionId, type: "runtime.status", status: "ready" });
  }

  private isWithin(parent: string, child: string): boolean {
    const fromParent = relative(parent, child);
    return (
      fromParent === "" ||
      (!fromParent.startsWith(`..${sep}`) && fromParent !== "..")
    );
  }
}
