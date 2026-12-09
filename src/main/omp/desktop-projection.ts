import { ScheduledProjects } from "./scheduled-projects";
import { createWorkspaceSession } from "./workspace-session-create";
import { deleteStoredSession } from "./archived-session";
import { missingSdkSelection, readWorkspaceHistories, reportHistoryFailure, workspaceHistoryView, type WorkspaceRuntime } from "./workspace-history";
import { chatGroupForRecord, ensureSdkChatGroup, mutateChatGroup } from "../bos-sdk/chat-groups.js";
import { FolderTrust, folderContains } from "./folder-trust";
import { UserFacingError } from "../../shared/user-error";
import { saveSessionModel, type SessionSettingsOrigin } from "./session-settings";
import { projectSourceBindings, resolveProjectSources } from "./project-sources";
import { pinsForProject, removedProjectState } from "./project-folder-state";
import { renameProjectFolder } from "./project-folder-rename";
import type { ProjectFolderRenameParams } from "../../shared/project-folder-rename";
import { availableWorkspaceDirectory, requireWorkspaceDirectory } from "./workspace-directory";
import { replaceProjectFolder, withStoppedProjectSessions, type FolderOptions } from "./project-folders";
import { applySdkWorkProjectOrder, applyWorkProjectMove } from "./work-project-order";
import { readModelConfig, restoreSavedImageModels } from "./desktop-model-config";
import type { DesktopLifecycle } from "./desktop-lifecycle";
import { supportedThinkingLevels } from "../../shared/model-config";
import { resolveFileAccess } from "../workspace-files/access.js";
import type { FileOperationFact, WorkspaceFileCommand } from "../../shared/workspace-files.js";
import { isPrivateDataDirectory } from "./workspace-path-policy";
import { SessionEvalApprovals } from "./eval-approvals";
import { selectSdkDirectoryProjects, synchronizeSdkWorkspace, sdkProjectRow, sdkChatGroup, syncSdkProjectFolders } from "../bos-sdk/project-sync";
import type { SdkConversations } from "../bos-sdk/conversations";
import type { SdkCreatedFeed } from "../bos-sdk/feeds";
import { desktopStateSchema, newSessionPermissions, type DesktopState } from "./desktop-state.js";
import type { SdkProjects, SdkProject } from "../bos-sdk/projects";
import { ProjectLoadStatus, ProjectSource } from "../../shared/enums/main";
import {
  autoApprovesMutations,
  permissionTier,
  permissionTierReduced,
  type LocalToolRiskResult,
  type PermissionTier,
} from "../../shared/permissions.js";
import { ompMutationPaths } from "../../shared/omp-mutation-paths.js";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  realpath,
  rmdir,
  rm,
  stat,
} from "node:fs/promises";
import { readOptionalTextAsync, writeAtomicFileAsync } from "../../infrastructure/atomic-file.js";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import {
  workspaceSchema,
  GENERATED_SESSION_NAMES,
  projectFolderSegment,
  projectName,
  type Workspace,
  type WorkspaceCommand,
  type SessionSummary,
} from "../../shared/workspace.js";
import {
  isDeniedReviewPath,
  sessionNeedsWriteIsolation,
  reviewCommandSchema,
  reviewResultSchema,
  type ReviewCommand,
  type ReviewResult,
} from "../../shared/review.js";
import {
  agentCommandSchema,
  configInputSchema,
  type ConfigInput,
  type InteractionMode,
  type AppConfig,
  type ToolCard,
  type AgentState,
} from "../../shared/agent.js";
import {
  availableModelSchema,
  type AvailableModel,
} from "../../shared/auth-types.js";
import { ompModelSelectionSchema } from "../../shared/omp-connections.js";
import { readGitStatus, readWorkspaceDiff } from "../git-status.js";
import { listWorkspaceDirectory, suggestWorkspaceFiles } from "../../infrastructure/suggest-files.js";
import { ManagedOmpWorktreeService } from "../managed-worktree.js";
import { readWorkspaceFilePreview } from "../workspace-file-preview.js";
import type { OmpDataPaths } from "./data-paths.js";
import {
  durableSessionTitle,
  OmpSessionIndexStore,
  type OmpSessionRecord,
} from "./session-index.js";
import { prepareSessionWorkspace } from "./session-workspace.js";
import {
  branchTo,
  hasOmpConversation,
  readOmpGeneratedImage,
  readOmpProductHistory,
  readOmpProductHistorySummary,
  searchOmpProductHistory,
  type OmpProductHistory,
  type OmpProductHistorySummary,
} from "./history-store.js";
import { TurnCheckpointStore } from "../../infrastructure/turn-checkpoint.js";
import {
  gitPorcelainEntries,
  gitShowHead,
  isGitWorkTree,
} from "../../infrastructure/git-exec.js";
import {
  resolvePathAlias,
  resolveUnderCwd,
} from "../../infrastructure/review-fs.js";
import {
  type ExpertSnapshot,
} from "../../shared/experts.js";
import { classifyLocalTool } from "./approval-policy.js";
import { decideWorkspaceTool } from "./workspace-tool-decision";
import { isCommandTool, isProjectApprovalTarget, ordinaryMutationPath } from "./approval-target.js";
import { ExpertStore } from "../experts/expert-store.js";
import {
  type ScheduledProjectRef,
  type ScheduledProjectOption,
} from "../../shared/scheduled-model.js";
import { setWorkspaceShortcut } from "./workspace-pins";
import {
  conversationSearchRequestSchema,
  conversationSearchResponseSchema,
  type ConversationSearchGroup,
  type ConversationSearchRequest,
  type ConversationSearchResponse,
} from "../../shared/conversation-search.js";


type SessionPermissions = DesktopState["sessionPermissions"][string];

type RememberableToolKind = "write" | "edit" | "bash";

function rememberableToolKind(name: string): RememberableToolKind | null {
  return name === "write" || name === "edit" || name === "bash" ? name : null;
}

function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

/** Projects the new OMP host root into the unchanged desktop product contract. */
export class OmpDesktopProjection {
  readonly folderTrust = new FolderTrust({
    read: async () => (await this.readState()).trustedFolders,
    save: (update, forget) => this.updateState(state => ({
      ...state, trustedFolders: update(state.trustedFolders),
      allowedTools: forget ? Object.fromEntries(Object.entries(state.allowedTools)
        .filter(([path]) => !forget.includes(path))) : state.allowedTools,
    })),
    allowed: path => !this.isPrivateDataDirectory(path),
    observe: fields => { this.lifecycle?.hostDiagnostics?.recordApproval?.({}, fields); },
    revoked: async roots => {
      const state = await this.readState();
      const affected = (await this.index.list()).filter(session =>
        [session.cwd, ...this.sourceBindings(state, session)].some(path =>
          roots.some(root => folderContains(root, path))));
      await Promise.all(affected.map(async session => {
        this.clearSessionToolApprovals(session.sessionId);
        await this.lifecycle?.stopSession(session.sessionId);
      }));
    },
  });
  private sdkProjects?: SdkProjects;
  private sdkConversations?: SdkConversations;
  private sdkRuntimeView?: (sessionId:string)=>WorkspaceRuntime;
  setSdkRuntimeView(query:(sessionId:string)=>WorkspaceRuntime):void{this.sdkRuntimeView=query;}
  private projectQueue: Promise<unknown> = Promise.resolve();
  private projectsStopped = false;
  private projectChanged: () => void = () => {};

  async sdkConversationsSnapshot(): Promise<import("../../shared/sdk-conversations").SdkConversationList> {
    if (!this.sdkConversations) throw new Error("SDK conversations unavailable");
    return this.sdkConversations.snapshotCached(await this.index.list());
  }
  async loadSdkArchives(request: import("../../shared/sdk-conversations").SdkArchiveLoad) {
    if (!this.sdkConversations) throw new Error("SDK conversations unavailable");
    await this.sdkConversations.archives.load(request.mode);
    return this.sdkConversationsSnapshot();
  }

  get sdkTimeline() { return this.sdkConversations; }

  get sdkDirectory() {
    return this.sdkConversations?.directory;
  }
  async sdkDirectoryProjectPage(mode: 1 | 2, page: number, size: 10) {
    if (!this.sdkProjects) throw new Error("SDK projects unavailable");
    const { projects, hasMore } = await this.sdkProjects.listPage(mode, page, size);
    return { ids: projects.map(project => project.id), hasMore };
  }
  async sdkDirectoryProjects(mode: 1 | 2): Promise<readonly string[]> {
    return selectSdkDirectoryProjects(this.sdkProjects, () => this.readState(), mode);
  }
  private projectOperation<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.projectQueue
      .catch(() => undefined)
      .then(async () => {
        if (this.projectsStopped) throw new Error("SDK projects stopped");
        return task();
      });
    this.projectQueue = operation;
    return operation;
  }
  async synchronizeSdkProjects(refreshFeeds = true, restoreMode = false): Promise<void> {
    if (!this.sdkProjects) return;
    return this.projectOperation(() => this.syncSdkProjects(refreshFeeds, restoreMode));
  }
  private syncSdkProjects(refreshFeeds: boolean, restoreMode = false) {
    return synchronizeSdkWorkspace({
      projects: this.sdkProjects!, conversations: this.sdkConversations, refreshFeeds, restoreMode,
      read: () => this.readState(), update: update => this.updateState(update),
      privateRoot: this.paths.userDataRoot,
      requireDirectory: path => this.requireDirectory(path),
      diagnostics: this.lifecycle?.hostDiagnostics, changed: () => this.projectChanged(),
    });
  }
  async projectSourceFolders(sessionId: string, trustedOnly = false): Promise<string[]> {
    return resolveProjectSources(this.sourceBindings(await this.readState(), await this.index.get(sessionId)),
      cwd => this.requireDirectory(cwd), trustedOnly ? path => this.folderTrust.isTrusted(path) : undefined);
  }
  async isSavedProjectSource(path: string): Promise<boolean> {
    return (await this.readState()).namedProjects.some(project => project.sourceFolders?.includes(path));
  }
  private sessionProjectId(record: OmpSessionRecord, state: DesktopState): string | null {
    return record.sdkConversation
      ? this.sdkConversations?.feed(record.sdkConversation.feedId)?.project_id ?? null
      : state.sessionMeta[record.sessionId]?.projectId ?? null;
  }
  private sourceBindings(state: DesktopState, record: OmpSessionRecord | undefined) {
    return projectSourceBindings(state, record, (item, current) => this.sessionProjectId(item, current));
  }
  private projectSessionLifecycle() {
    return {
      stopSession: (id: string) => this.lifecycle?.stopSession(id, true) ?? Promise.resolve(),
      isSessionBusy: (id: string) => this.lifecycle?.isSessionBusy?.(id) ?? false,
      runIdleSession: (id: string, task: () => Promise<void>) => this.lifecycle?.runIdleSession?.(id, task) ?? task(),
    };
  }
  private syncProjectFolderList({ command }: { command: FolderOptions["command"] }) {
    return syncSdkProjectFolders(this.sdkProjects, () => this.readState(), command);
  }
  async disposeSdkProjects(): Promise<void> {
    this.projectsStopped = true;
    await this.projectQueue.catch(() => undefined);
    await this.sdkConversations?.dispose();
  }
  readonly index: OmpSessionIndexStore;
  private readonly statePath: string;
  private searchQueue: Promise<unknown> = Promise.resolve();
  private activeSearch: { id: string; controller: AbortController } | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly previews = new Map<string, string>();
  private readonly activePermissionSnapshots = new Map<string, SessionPermissions>();
  private readonly evalApprovals = new SessionEvalApprovals(
    id => this.lifecycle?.hasEnforcedSandbox?.(id) === true ||
      this.lifecycle?.hasSandboxedEvalBoundary?.(id) === true || this.lifecycle?.hasBoundedExecution?.(id) === true,
    id => this.lifecycle?.hasSandboxedEvalBoundary?.(id) === true || this.lifecycle?.hasBoundedExecution?.(id) === true,
  );
  private readonly checkpoints: TurnCheckpointStore;
  private readonly checkpointQueues = new Map<string, Promise<void>>();
  private readonly scheduledProjectListeners = new Set<() => void>();
  private readonly sessionToolApprovals = new Map<
    string,
    Set<string>
  >();
  private readonly diagnosticHistoryIndexes = new Map<string, {
    entryRefs: Map<string, string>;
    toolRefs: Map<string, string>;
  }>();

  private indexDiagnosticHistory(sessionId: string, history: OmpProductHistory | null): void {
    if (!history) return;
    let map = this.diagnosticHistoryIndexes.get(sessionId);
    if (!map) {
      if (this.diagnosticHistoryIndexes.size >= 8) {
        const oldest = this.diagnosticHistoryIndexes.keys().next().value;
        if (oldest !== undefined) this.diagnosticHistoryIndexes.delete(oldest);
      }
      map = { entryRefs: new Map(), toolRefs: new Map() };
      this.diagnosticHistoryIndexes.set(sessionId, map);
    }
    for (const entry of history.tree) {
      if (entry.id && entry.diagnosticEntryRef) {
        if (map.entryRefs.size < 25000) map.entryRefs.set(entry.id, entry.diagnosticEntryRef);
      }
      if (entry.tool?.id && entry.tool.diagnosticToolRef) {
        if (map.toolRefs.size < 25000) map.toolRefs.set(entry.tool.id, entry.tool.diagnosticToolRef);
      }
    }
  }

  diagnosticHistoryReferences(sessionId: string, kind: 'entries' | 'tool', rawIds: readonly string[]): readonly string[] | null {
    if (!rawIds.length) return [];
    const index = this.diagnosticHistoryIndexes.get(sessionId);
    if (!index) return null;
    const targetMap = kind === 'entries' ? index.entryRefs : index.toolRefs;
    const result: string[] = [];
    for (const rawId of rawIds) {
      const ref = targetMap.get(rawId);
      if (!ref) return null;
      result.push(ref);
    }
    return result;
  }

  verifyDiagnosticHistoryReferences(sessionId: string, kind: 'entries' | 'tool', ids: readonly string[]): boolean {
    return this.diagnosticHistoryReferences(sessionId, kind, ids) !== null;
  }
  constructor(
    private readonly paths: OmpDataPaths,
    private readonly lifecycle: DesktopLifecycle | null = null,
  ) {
    this.index = new OmpSessionIndexStore(
      join(paths.hostRoot, "sessions.json"),
    );
    this.statePath = join(paths.hostRoot, "desktop.json");
    this.checkpoints = new TurnCheckpointStore(paths.hostRoot);
  }

  async preferences() {
    return (await this.readState()).preferences;
  }

  async prepareStartup(): Promise<void> {
    await this.index.rememberWorkspaceIdentities();
    const records = await this.index.list();
    const restoreImages = await restoreSavedImageModels(this.paths);
    await this.updateState(previous => {
      const state = restoreImages(previous);
      const sessionPermissions = { ...state.sessionPermissions };
      for (const record of records) {
        if (record.kind === "work" && record.permissionProfile === "default")
          sessionPermissions[record.sessionId] ??= newSessionPermissions(state);
      }
      return { ...state, sessionPermissions,
        currentSessionId: state.preferences.restoreSession ? state.currentSessionId : null };
    });
  }

  async localePreference(): Promise<DesktopState["locale"]> {
    return (await this.readState()).locale;
  }

  async onboardingState(): Promise<DesktopState["onboarding"]> {
    return (await this.readState()).onboarding;
  }

  /** Resolve the active session without projecting every session's history. */
  async currentSessionId(): Promise<string | null> {
    const sessionId = (await this.readState()).currentSessionId;
    if (!sessionId) return null;
    const record = await this.index.get(sessionId);
    return record && !record.archivedAt ? sessionId : null;
  }

  cancelConversationSearch(requestId: string): void {
    if (this.activeSearch?.id === requestId) this.activeSearch.controller.abort();
  }

  searchConversations(raw: ConversationSearchRequest): Promise<ConversationSearchResponse> {
    const request = conversationSearchRequestSchema.parse(raw);
    this.activeSearch?.controller.abort();
    const controller = new AbortController();
    this.activeSearch = { id: request.requestId ?? randomUUID(), controller };
    const result = this.searchQueue.catch(() => undefined).then(() =>
      this.scanConversations(request, controller.signal),
    );
    this.searchQueue = result.catch(() => undefined);
    return result.finally(() => {
      if (this.activeSearch?.controller === controller) this.activeSearch = null;
    });
  }

  private async scanConversations(
    raw: ConversationSearchRequest,
    signal: AbortSignal,
  ): Promise<ConversationSearchResponse> {
    signal.throwIfAborted();
    const { query } = conversationSearchRequestSchema.parse(raw);
    const needle = normalizeSearchText(query);
    const [records, state] = await Promise.all([
      this.index.list(),
      this.readState(),
    ]);
    const candidates = records.filter((record) => !record.archivedAt);
    const matches: ConversationSearchResponse["results"] = [];
    let incomplete = false;

    // Keep the number of simultaneously projected histories small. A history
    // can be large, and this read is independent from the active workspace.
    for (let offset = 0; offset < candidates.length; offset += 3) {
      const batch = await Promise.all(
        candidates.slice(offset, offset + 3).map(async (record) => {
          const group = this.conversationSearchGroup(record, state);
          let summary: OmpProductHistorySummary & { matched: boolean };
          try {
            summary = await searchOmpProductHistory(
              this.paths.sessionRoot,
              record.sessionId,
              needle,
              this.paths.hostAttachmentDirectory,
              signal,
            );
          } catch {
            if (signal.aborted) return null;
            incomplete = true;
            return null;
          }

          const meta = state.sessionMeta[record.sessionId];
          // An unconfirmed prompt is a draft, never a title; it may be days old.
          const firstMessage = summary.firstMessage || durableSessionTitle(record) || "";
          const groupName =
            "name" in group
              ? group.name
              : group.kind === "recent"
                ? "最近"
                : "不分组";
          const fallbackName =
            record.kind === "chat"
              ? record.title.trim() || GENERATED_SESSION_NAMES.chat
              : record.title.trim() && record.title !== groupName
                ? record.title
                : GENERATED_SESSION_NAMES.newChat;
          const name = meta?.renamed
            ? record.title
            : firstMessage || fallbackName;
          const titleMatch = normalizeSearchText(
            `${meta?.renamed ? record.title : ""}\n${firstMessage}`,
          ).includes(needle);
          const messageMatch = titleMatch || summary.matched;
          if (!messageMatch) return null;

          const updatedAt =
            record.kind === "chat"
              ? (summary.lastMessageAt ?? record.createdAt)
              : summary.lastMessageAt &&
                  summary.lastMessageAt > record.updatedAt
                ? summary.lastMessageAt
                : record.updatedAt;
          return {
            sessionId: record.sessionId,
            kind: record.kind,
            group,
            name: name.slice(0, 120),
            firstMessage: firstMessage.slice(0, 300),
            renamed: Boolean(meta?.renamed),
            updatedAt,
          };
        }),
      );
      signal.throwIfAborted();
      matches.push(
        ...batch.filter(
          (item): item is NonNullable<typeof item> => item !== null,
        ),
      );
    }

    signal.throwIfAborted();
    matches.sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    );
    return conversationSearchResponseSchema.parse({
      results: matches.slice(0, 50),
      incomplete,
    });
  }

  private conversationSearchGroup(
    record: OmpSessionRecord,
    state: DesktopState,
  ): ConversationSearchGroup {
    if (record.kind === "chat") {
      const chatGroup = chatGroupForRecord(state, record,
        record.sdkConversation ? this.sdkConversations?.feed(record.sdkConversation.feedId) : undefined);
      return chatGroup
        ? { kind: "named", name: chatGroup.name }
        : { kind: "ungrouped" };
    }
    const project = state.sessionMeta[record.sessionId]?.projectId
      ? state.namedProjects.find(
          (item) => item.id === state.sessionMeta[record.sessionId]!.projectId,
        )
      : undefined;
    if (project) return { kind: "named", name: project.name.slice(0, 120) };
    const isRecent =
      state.sessionMeta[record.sessionId]?.unbound ??
      resolvePathAlias(record.cwd) ===
        resolvePathAlias(join(this.paths.userDataRoot, "workspace"));
    return isRecent
      ? { kind: "recent" }
      : {
          kind: "folder",
          name: projectName(record.cwd).slice(0, 120) || "工作区",
        };
  }

  private chatGroupOptions() {
    return {
      projects: this.sdkProjects, conversations: this.sdkConversations,
      readState: () => this.readState(),
      updateState: (update: (state: DesktopState) => DesktopState) => this.updateState(update),
      record: (id: string) => this.index.get(id),
    };
  }

  async sdkProjectId(sessionId: string): Promise<string> {
    const state = await this.readState();
    const groupId = state.chatGroupBySession[sessionId];
    if (groupId) return this.projectOperation(async () =>
      (await ensureSdkChatGroup(groupId, this.chatGroupOptions())).sdkProjectId ?? "0");
    const id = state.sessionMeta[sessionId]?.projectId;
    return state.namedProjects.find(project => project.id === id && project.sdkManaged)?.id ?? "0";
  }

  invalidateSdkHistory(feedId: string): void {
    this.sdkConversations?.invalidateHistory(feedId);
  }

  markSdkRun(sessionId:string,runId:string|null|undefined,parent:Promise<string>,deliveryId?:string):void {this.sdkConversations?.markRun(sessionId,runId,parent,deliveryId);}
  observeSdkRun(state: AgentState): void { this.sdkConversations?.observeRun(state); }
  async openSdkRemoteFeed(feedId: string): Promise<string> {
    if (!this.sdkConversations) throw new Error("SDK conversations unavailable");
    return this.sdkConversations.open(feedId, (await this.readState()).namedProjects, false);
  }
  async openCreatedSdkRemoteFeed(feed: SdkCreatedFeed): Promise<string> {
    if (!this.sdkConversations) throw new Error("SDK conversations unavailable");
    const id = await this.sdkConversations.openCreated(feed, (await this.readState()).namedProjects);
    this.publishCreatedSdkFeed(feed);
    return id;
  }
  publishCreatedSdkFeed(feed: SdkCreatedFeed): void {
    this.sdkConversations?.publishCreated(feed);
  }
  async sdkPromptContext(sessionId: string): Promise<string> {
    const record = await this.index.get(sessionId);
    if (!record?.sdkConversation) return "";
    if (!this.sdkConversations)
      throw new Error("SDK conversation history is unavailable");
    return this.sdkConversations.promptContext(record);
  }
  async themePreference(): Promise<DesktopState["theme"]> {
    return (await this.readState()).theme;
  }

  async adoptFork(sourceId: string, targetId: string): Promise<void> {
    const source = await this.index.get(sourceId);
    const target = await this.index.get(targetId);
    if (!source || !target || source.cwd !== target.cwd || target.archivedAt)
      throw new Error("Fork does not belong to the source workspace");
    await this.updateState((state) => ({
      ...state,
      currentSessionId: targetId,
      sessionThinking: { ...state.sessionThinking, [targetId]: state.sessionThinking[sourceId] ?? state.runtimeSettings.thinking },
      sessionPermissions: state.sessionPermissions[sourceId] ? { ...state.sessionPermissions, [targetId]: state.sessionPermissions[sourceId] } : state.sessionPermissions,
      expertSelections: {
        ...state.expertSelections,
        [targetId]: state.expertSelections[sourceId] ?? null,
      },
      expertSnapshots: state.expertSnapshots[sourceId]
        ? {
            ...state.expertSnapshots,
            [targetId]: state.expertSnapshots[sourceId],
          }
        : state.expertSnapshots,
      expertLocked: {
        ...state.expertLocked,
        [targetId]: state.expertLocked[sourceId] ?? false,
      },
      sessionMeta: {
        ...state.sessionMeta,
        [targetId]: {
          ...(state.sessionMeta[sourceId] ?? {
            projectId: null,
            unbound: false,
            renamed: false,
          }),
          renamed: false,
          purpose: undefined,
        },
      },
    }));
  }

  async expertSnapshot(sessionId: string): Promise<ExpertSnapshot | null> {
    return (await this.readState()).expertSnapshots[sessionId] ?? null;
  }

  async cwdForSession(sessionId: string): Promise<string> {
    const record = await this.index.get(sessionId);
    if (!record) throw new Error("定时任务源会话不存在。");
    if (record.kind === "chat")
      throw new Error("Chat cannot start scheduled work");
    return this.requireDirectory(record.cwd);
  }

  subscribeScheduledProjects(handler: () => void): () => void {
    this.scheduledProjectListeners.add(handler);
    return () => {
      this.scheduledProjectListeners.delete(handler);
    };
  }

  private readonly scheduledProjects = new ScheduledProjects({
    readState: () => this.readState(),
    listSessions: () => this.index.list(),
    getSession: id => this.index.get(id),
    isPrivateDirectory: directory => this.isPrivateDataDirectory(directory),
    requireDirectory: directory => this.requireDirectory(directory),
  });

  listScheduledProjects(): Promise<ScheduledProjectOption[]> {
    return this.scheduledProjects.listScheduledProjects();
  }

  resolveScheduledProject(ref: ScheduledProjectRef): Promise<ScheduledProjectOption> {
    return this.scheduledProjects.resolveScheduledProject(ref);
  }

  projectForScheduledSource(sessionId: string): Promise<ScheduledProjectOption> {
    return this.scheduledProjects.projectForScheduledSource(sessionId);
  }

  async scheduledWorkspaceCwd(): Promise<string> {
    const directory = join(this.paths.userDataRoot, "workspace");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    return this.requireDirectory(directory);
  }

  async createScheduledSession(
    directory: string,
    name: string,
    unbound = false,
  ): Promise<{ getSessionId(): string }> {
    const cwd = await this.requireDirectory(directory),
      id = randomUUID();
    await this.index.create({
      sessionId: id,
      cwd,
      title: name,
      permissionProfile: "ask",
    });
    await this.updateState((state) => ({
      ...state,
      hiddenProjects: state.hiddenProjects.filter((path) => path !== cwd),
      sessionMeta: {
        ...state.sessionMeta,
        [id]: {
          projectId: null,
          unbound,
          systemWorkspace:
            resolvePathAlias(cwd) ===
            resolvePathAlias(join(this.paths.userDataRoot, "workspace")),
          renamed: true,
        },
      },
    }));
    return { getSessionId: () => id };
  }

  async scheduledConversationState(
    sessionId: string,
  ): Promise<{ available: boolean; messageCount: number }> {
    const record = await this.index.get(sessionId).catch(() => undefined);
    if (!record || record.archivedAt) return { available: false, messageCount: 0 };
    try {
      const summary = await readOmpProductHistorySummary(
        this.paths.sessionRoot,
        sessionId,
        this.paths.hostAttachmentDirectory,
      );
      return { available: true, messageCount: summary.messageCount };
    } catch {
      return { available: true, messageCount: 0 };
    }
  }

  async freezeExpert(
    sessionId: string,
    selected: string | null | undefined,
    experts: ExpertStore,
  ): Promise<ExpertSnapshot | null> {
    const record = await this.index.get(sessionId);
    if (!record || record.archivedAt) throw new Error("会话不存在或已归档。");
    if (record.kind === "chat") throw new Error("Chat cannot use experts");
    let snapshot: ExpertSnapshot | null = null;
    const history = await readOmpProductHistory(
      this.paths.sessionRoot,
      sessionId,
      this.paths.hostAttachmentDirectory,
    );
    await this.updateState((state) => {
      if (state.expertLocked[sessionId] || history.messageCount > 0) {
        snapshot = state.expertSnapshots[sessionId] ?? null;
        if (selected !== undefined && selected !== (snapshot?.id ?? null))
          throw new Error("专家已在首次发送时冻结，请新建会话后再更换。");
        return state;
      }
      const id =
        selected === undefined ? state.expertSelections[sessionId] : selected;
      snapshot = id ? experts.freeze(id) : null;
      const selections = { ...state.expertSelections };
      delete selections[sessionId];
      return {
        ...state,
        expertSelections: selections,
        expertLocked: { ...state.expertLocked, [sessionId]: true },
        expertSnapshots: snapshot
          ? { ...state.expertSnapshots, [sessionId]: snapshot }
          : state.expertSnapshots,
      };
    });
    return snapshot;
  }

  async clearPendingExpert(id: string): Promise<void> {
    await this.updateState((state) => ({
      ...state,
      expertSelections: Object.fromEntries(
        Object.entries(state.expertSelections).filter(
          ([, value]) => value !== id,
        ),
      ),
    }));
  }

  async authCatalog(
    providerId: string,
  ): Promise<{ models: AvailableModel[]; selectedModel: string | null }> {
    return (
      (await this.readState()).authCatalogs[providerId] ?? {
        models: [],
        selectedModel: null,
      }
    );
  }

  async saveAuthCatalog(
    providerId: string,
    rawModels: AvailableModel[],
    selectedModel: string | null,
    activate: boolean | "preserve-selection" = true,
  ): Promise<void> {
    if (!/^[a-zA-Z0-9-]{1,120}$/.test(providerId))
      throw new Error("Provider id is invalid");
    const models = z.array(availableModelSchema).max(500).parse(rawModels);
    if (selectedModel && !models.some((item) => item.id === selectedModel))
      throw new Error("Selected model is not in the saved catalog");
    const preserveSelection = activate === "preserve-selection";
    await this.updateState((state) => ({
      ...state,
      authCatalogs: {
        ...state.authCatalogs,
        [providerId]: { models, selectedModel: preserveSelection ? state.authCatalogs[providerId]?.selectedModel ?? selectedModel : selectedModel },
      },
      selectedProvider: activate !== false && selectedModel && (!preserveSelection || !state.selectedProvider)
        ? providerId : state.selectedProvider,
      configRevision: randomUUID(),
    }));
  }

  async removeAuthCatalog(providerId: string): Promise<void> {
    await this.updateState((state) => {
      const authCatalogs = { ...state.authCatalogs };
      delete authCatalogs[providerId];
      return {
        ...state,
        authCatalogs,
        selectedProvider:
          state.selectedProvider === providerId ? null : state.selectedProvider,
        configRevision: randomUUID(),
      };
    });
  }

  async selectDefaultModel(
    providerId: string,
    modelId: string,
    revision: string,
    configuredProviders: string[],
  ): Promise<void> {
    const selection = ompModelSelectionSchema.parse({
      provider: providerId,
      modelId,
    });
    await this.updateState((state) => {
      if (state.configRevision !== revision)
        throw new Error("Model configuration revision has changed");
      if (!this.hasCredential(configuredProviders, selection.provider))
        throw new Error("Selected model provider has no saved credential");
      const catalog = state.authCatalogs[selection.provider];
      if (!catalog?.models.some((item) => item.id === selection.modelId))
        throw new Error("Selected model is not in the saved catalog");
      return {
        ...state,
        authCatalogs: {
          ...state.authCatalogs,
          [selection.provider]: {
            ...catalog,
            selectedModel: selection.modelId,
          },
        },
        selectedProvider: selection.provider,
        configRevision: randomUUID(),
      };
    });
  }

  /** Save the next turn's model without touching the active process or run. */
  async selectSessionModel(
    sessionId: string, providerId: string, modelId: string, revision: string,
    configuredProviders: string[], origin: SessionSettingsOrigin = "desktop",
  ): Promise<void> {
    await saveSessionModel({ index: this.index, read: () => this.readState(),
      update: change => this.updateState(change), preview: id => this.previews.has(id),
    }, sessionId, providerId, modelId, revision, configuredProviders, origin);
  }

  async saveConfig(
    raw: ConfigInput,
    configuredProviders: string[],
  ): Promise<void> {
    const config = configInputSchema.parse(raw);
    if (config.custom) throw new Error("请从原自定义供应商表单保存模型。");
    await this.updateState((state) => {
      if (state.configRevision !== config.revision)
        throw new Error("Model configuration revision has changed");
      if (!this.hasCredential(configuredProviders, config.provider))
        throw new Error("Selected model provider has no saved credential");
      const catalog = state.authCatalogs[config.provider];
      if (!catalog?.models.some((item) => item.id === config.model))
        throw new Error("Selected model is not in the saved catalog");
      return {
        ...state,
        authCatalogs: {
          ...state.authCatalogs,
          [config.provider]: { ...catalog, selectedModel: config.model },
        },
        selectedProvider: config.provider,
        runtimeSettings: {
          thinking: config.thinking,
          compaction: config.compaction,
          retry: config.retry,
        },
        sessionPermissions: state.currentSessionId ? { ...state.sessionPermissions, [state.currentSessionId]: { tools: config.tools, localExecutionAccepted: autoApprovesMutations(config.tools) && config.localExecutionAccepted === true } } : state.sessionPermissions,
        localTools: config.tools,
        localExecutionAccepted:
          autoApprovesMutations(config.tools) &&
          config.localExecutionAccepted === true,
        configRevision: randomUUID(),
      };
    });
  }

  async saveSessionPermissions(
    sessionId: string,
    input: {
      revision: string;
      tools: SessionPermissions["tools"];
      localExecutionAccepted: boolean;
    },
    origin: SessionSettingsOrigin = "desktop",
  ): Promise<void> {
    const record = await this.index.get(sessionId);
    if (!record || record.archivedAt || record.kind !== "work" || record.permissionProfile !== "default")
      throw new Error("当前会话不能修改权限设置。");
    let reduced = false;
    await this.updateState((state) => {
      if (origin === "desktop" && state.currentSessionId !== sessionId)
        throw new Error("当前会话已切换，请重试权限设置。");
      if (state.configRevision !== input.revision)
        throw new Error("Model configuration revision has changed");
      const permissions: SessionPermissions = {
        tools: input.tools,
        localExecutionAccepted:
          autoApprovesMutations(input.tools) && input.localExecutionAccepted,
      };
      reduced = permissionTierReduced(this.sessionPermissionsFor(state, sessionId), permissions);
      return {
        ...state,
        sessionPermissions: {
          ...state.sessionPermissions,
          [sessionId]: permissions,
        },
        preferences: origin === "desktop" ? { ...state.preferences,
          composerPermissionTier: permissionTier({ mode: "agent", ...permissions }),
        } : state.preferences,
        configRevision: randomUUID(),
      };
    });
    if (reduced) this.clearSessionToolApprovals(sessionId);
  }

  /** Keep the in-flight run on its original policy while a new tier is saved. */
  async captureActivePermissions(sessionId: string): Promise<boolean> {
    if (this.activePermissionSnapshots.has(sessionId)) return false;
    const state = await this.readState();
    const permissions = this.sessionPermissionsFor(state, sessionId);
    this.activePermissionSnapshots.set(sessionId, {
      ...permissions,
      tools: [...permissions.tools],
    });
    return true;
  }

  clearActivePermissions(sessionId: string): void {
    this.activePermissionSnapshots.delete(sessionId);
  }

  async runtimeSettings(sessionId?: string): Promise<DesktopState["runtimeSettings"]> {
    const state = await this.readState();
    return { ...state.runtimeSettings, thinking: (sessionId ? state.sessionThinking[sessionId] : undefined) ?? state.runtimeSettings.thinking };
  }

  /** Persist only the next turn's effort, without touching permissions or running processes. */
  async setThinking(raw: unknown, configuredProviders: string[], source: "local" | "remote" = "local"): Promise<void> {
    const command = agentCommandSchema.parse(raw);
    if (command.action !== "setThinking") throw new Error("Invalid thinking command");
    const config = await this.modelConfig(configuredProviders);
    if (config.revision !== command.revision) throw new UserFacingError({ kind: "failed", outcome: "not_started", code: "config_changed", reason: "模型配置已更新，请重新选择思考强度。" });
    const model = config.models.find(m => m.provider === command.provider && m.id === command.model);
    if (!model || !supportedThinkingLevels(model).includes(command.thinking)) throw new Error("当前模型不支持此思考强度。");
    const record = command.sessionId ? await this.index.get(command.sessionId) : null;
    const selection = record?.modelSelection ?? { provider: config.provider, modelId: config.model };
    if (selection.provider !== command.provider || selection.modelId !== command.model) throw new Error("模型已变更，请重新选择思考强度。");
    const sessions = command.sessionId ? [] : await this.index.list();
    await this.updateState(state => {
      if (state.configRevision !== command.revision) throw new UserFacingError({ kind: "failed", outcome: "not_started", code: "config_changed", reason: "模型配置已更新，请重新选择思考强度。" });
      if (command.sessionId && (!record || record.archivedAt || (source === "local" && state.currentSessionId !== command.sessionId) || this.previews.has(command.sessionId)))
        throw new Error("请先打开当前会话再修改思考强度。");
      const sessionThinking = { ...state.sessionThinking };
      if (command.sessionId) sessionThinking[command.sessionId] = command.thinking;
      else for (const session of sessions) sessionThinking[session.sessionId] ??= state.runtimeSettings.thinking;
      return { ...state, sessionThinking, configRevision: randomUUID(),
        runtimeSettings: command.sessionId ? state.runtimeSettings : { ...state.runtimeSettings, thinking: command.thinking } };
    });
  }

  /** One Main decision is used for displayed scopes, grant writes and reuse. */
  async toolApprovalDecision(sessionId: string, tool: ToolCard, context: { providerSafety?: boolean } = {}): Promise<LocalToolRiskResult> {
    const classification = classifyLocalTool(tool, context);
    // generate_image is not a workspace mutation; skip cwd/profile gates so Chat
    // (Ask, often unbound) and Work can auto-approve it.
    if (
      classification.risk === "read-only" &&
      (classification.reason === "generate_image" || tool.name === "bash")
    )
      return classification;
    const record = await this.index.get(sessionId);
    if (tool.name === "eval") {
      const decision = record?.permissionProfile === "default" && !record.archivedAt
        ? this.evalApprovals.decision(sessionId, tool, context) : classification;
      const workspacePath = record ? await this.reviewCwd(sessionId, record).catch(() => undefined) : undefined;
      return { ...decision, workspacePath };
    }
    const cwd = await this.approvalCwd(sessionId).catch(() => null);
    if (!record || record.permissionProfile !== "default" || !cwd)
      return { risk: "unclassified", rememberable: false, reasonCode: "invalid-workspace" };
    return decideWorkspaceTool({ sessionId, tool, classification, cwd, lifecycle: this.lifecycle,
      trusted: () => this.isRememberableToolTarget(sessionId, tool, cwd, true),
      target: () => this.isRememberableToolTarget(sessionId, tool, cwd),
    });
  }

  async revokeToolApprovals(sessionId: string, scope: "session" | "workspace"): Promise<void> {
    if (scope === "session") { this.clearSessionToolApprovals(sessionId); return; }
    const retire = await this.projectOperation(async () => {
      const record = await this.index.get(sessionId);
      if (record?.kind !== "work" || this.isPrivateDataDirectory(record.cwd))
        throw new Error("Approval workspace is invalid");
      const sources = this.sourceBindings(await this.readState(), record);
      return this.folderTrust.commitRevocation([record.cwd, ...sources]);
    });
    await retire();
  }

  async rememberToolApproval(
    sessionId: string,
    tool: ToolCard,
    scope: "session" | "workspace",
    context: { providerSafety?: boolean } = {},
  ): Promise<void> {
    const classification = await this.toolApprovalDecision(sessionId, tool, context);
    if (tool.name === "eval" && classification.rememberable) {
      this.evalApprovals.remember(sessionId, tool, scope, context);
      return;
    }
    const kind = rememberableToolKind(tool.name);
    if (!kind || !classification.rememberable) throw new Error("此操作不能保存会话或工作区授权，请重新检查请求。");
    const state = await this.readState();
    // Full access is a configuration signal, not an individual approval.
    // Returning to default must not inherit grants created by automatic ACKs.
    const permissions = this.sessionPermissionsFor(state, sessionId);
    if (permissions.localExecutionAccepted && autoApprovesMutations(permissions.tools))
      return;
    const record = await this.index.get(sessionId);
    if (
      !record ||
      record.permissionProfile !== "default" ||
      this.isPrivateDataDirectory(record.cwd)
    )
      return;
    const cwd = await this.approvalCwd(sessionId).catch(() => null);
    if (!cwd || !(await this.isRememberableToolTarget(sessionId, tool, cwd))) return;
    const kinds: RememberableToolKind[] = kind === "bash" ? [kind] : ["write", "edit"];
    if (scope === "session") {
      if (kind === "bash" && this.evalApprovals.rememberShell(sessionId)) return;
      const approvals = this.sessionToolApprovals.get(sessionId) ?? new Set();
      for (const item of kinds) approvals.add(this.approvalKey(cwd, item));
      this.sessionToolApprovals.set(sessionId, approvals);
      return;
    }
    await this.updateState((current) => ({
      ...current,
      allowedTools: {
        ...current.allowedTools,
        [cwd]: [
          ...new Set<"write" | "edit" | "bash">([
            ...(current.allowedTools[cwd] ?? []),
            ...kinds,
          ]),
        ],
      },
    }));
  }

  async hasToolApproval(
    sessionId: string,
    tool: ToolCard,
    context: { providerSafety?: boolean } = {},
  ): Promise<boolean> {
    const state = await this.readState();
    const record = await this.index.get(sessionId);
    if (
      !record ||
      record.permissionProfile !== "default" ||
      record.archivedAt ||
      (tool.name !== "eval" && this.isPrivateDataDirectory(record.cwd))
    )
      return false;
    const permissions = this.sessionPermissionsFor(state, sessionId);
    const localTools = permissions.tools;
    const fullAccess =
      permissions.localExecutionAccepted && autoApprovesMutations(localTools);
    if (fullAccess) {
      // This explicit tier matches OMP yolo and danger-full-access: no
      // application approval fence remains. OS permissions still apply.
      return true;
    }
    if (tool.name === "eval")
      return this.evalApprovals.has(sessionId, tool, true, context, await this.folderTrust.isTrusted(record.cwd));
    // Work can dispatch in either sandboxed tier. The child's tools are
    // classified and approved separately under the parent session's policy.
    if (tool.name === "task")
      return record.kind === "work" && context.providerSafety !== true;
    const classification = await this.toolApprovalDecision(sessionId, tool, context);
    if (classification.risk === "read-only") return true;
    const kind = rememberableToolKind(tool.name);
    if (!kind) return false;
    const cwd = await this.approvalCwd(sessionId).catch(() => null);
    if (!cwd || !(await this.isRememberableToolTarget(sessionId, tool, cwd))) return false;
    if (classification.rememberable && this.evalApprovals.hasSession(sessionId)) return true;
    // Both tiers permit routine sandboxed workspace work. The middle tier
    // also handles ordinary public network requests without manual consent.
    if (
      (autoApprovesMutations(localTools) || this.lifecycle?.hasEnforcedSandbox?.(sessionId) === true) &&
      classification.risk === "ordinary-mutation" &&
      (classification.reasonCode !== "network" || autoApprovesMutations(localTools)) &&
      (classification.reasonCode !== "inline-code" ||
        this.lifecycle?.hasSandboxedEvalBoundary?.(sessionId) === true ||
        this.lifecycle?.hasBoundedExecution?.(sessionId) === true) &&
      (tool.name === "write" || tool.name === "edit" ||
        (tool.name === "bash" &&
          (this.lifecycle?.hasEnforcedSandbox?.(sessionId) === true ||
            this.lifecycle?.hasSandboxedEvalBoundary?.(sessionId) === true ||
            this.lifecycle?.hasBoundedExecution?.(sessionId) === true))) &&
      context.providerSafety !== true
    )
      return true;
    if (!classification.rememberable) return false;
    if (await this.isRememberableToolTarget(sessionId, tool, cwd, true)) return true;
    if (this.sessionToolApprovals.get(sessionId)?.has(this.approvalKey(cwd, kind)))
      return true;
    return state.allowedTools[cwd]?.includes(kind) ?? false;
  }

  async defaultPermissionTier(): Promise<PermissionTier> {
    const permissions = newSessionPermissions(await this.readState());
    return permissionTier({ mode: "agent", ...permissions });
  }

  async agentPermissionTier(sessionId: string, saved = false): Promise<PermissionTier> {
    const [state, record] = await Promise.all([
      this.readState(),
      this.index.get(sessionId),
    ]);
    const permissions = saved ? state.sessionPermissions[sessionId] ?? { tools: state.localTools, localExecutionAccepted: state.localExecutionAccepted } : this.sessionPermissionsFor(state, sessionId);
    if (record?.permissionProfile !== "default") return "readonly";
    return permissionTier({ mode: "agent", ...permissions });
  }

  async isFullAccess(sessionId: string): Promise<boolean> {
    return (await this.agentPermissionTier(sessionId)) === "auto";
  }

  private sessionPermissionsFor(
    state: DesktopState,
    sessionId: string,
  ): SessionPermissions {
    return (
      this.activePermissionSnapshots.get(sessionId) ??
      state.sessionPermissions[sessionId] ?? {
        tools: state.localTools,
        localExecutionAccepted: state.localExecutionAccepted,
      }
    );
  }

  /**
   * Whether any session is currently allowed to run without an approval gate.
   *
   * `isFullAccess` reads global approval state, so this is the policy-wide
   * answer used to decide whether a config change is a tightening (children
   * carrying the wider policy must be torn down) or a widening (none may be).
   */
  async hasFullAccessSessions(): Promise<boolean> {
    const state = await this.readState();
    return (
      state.localExecutionAccepted && autoApprovesMutations(state.localTools)
    );
  }

  async rememberFolderApproval(sessionId: string, tool: ToolCard): Promise<void> {
    await this.rememberToolApproval(sessionId, tool, "workspace");
  }

  async hasFolderApproval(sessionId: string, tool: ToolCard): Promise<boolean> {
    // Compatibility callers use this name to ask about the old workspace
    // grant, so keep its path-bound behavior even when the active permission
    // tier is Full access. The new runtime path calls hasToolApproval directly
    // and can therefore honor Full access for targets outside the workspace.
    const cwd = await this.approvalCwd(sessionId).catch(() => null);
    if (!cwd || !(await this.isRememberableToolTarget(sessionId, tool, cwd))) return false;
    return this.hasToolApproval(sessionId, tool);
  }

  clearSessionToolApprovals(sessionId: string): void {
    this.evalApprovals.clear(sessionId);
    this.sessionToolApprovals.delete(sessionId);
  }

  private approvalKey(cwd: string, kind: RememberableToolKind): string {
    return `${cwd}\u0000${kind}`;
  }

  private async approvalCwd(sessionId: string): Promise<string> {
    const record = await this.index.get(sessionId);
    if (!record) throw new Error("Approval session was not found");
    const cwd = await realpath(record.cwd);
    if (!(await stat(cwd)).isDirectory() || this.isPrivateDataDirectory(cwd))
      throw new Error("Approval workspace is invalid");
    return cwd;
  }

  private async isRememberableToolTarget(
    sessionId: string, tool: ToolCard, cwd: string, trustedOnly = false,
  ): Promise<boolean> {
    const execution = await this.reviewCwd(sessionId).then(path => realpath(path)).catch(() => null);
    return execution !== null && isProjectApprovalTarget(tool, cwd, execution,
      await this.projectSourceFolders(sessionId), path => this.folderTrust.isTrusted(path), trustedOnly);
  }

  private readonly modelCatalogListeners = new Set<() => void>();
  subscribeModelCatalog(listener: () => void): () => void {
    this.modelCatalogListeners.add(listener);
    return () => { this.modelCatalogListeners.delete(listener); };
  }

  async modelConfig(configuredProviders: string[]): Promise<AppConfig> {
    return readModelConfig(this.paths, () => this.readState(), configuredProviders, this.lifecycle?.modelCapabilities);
  }

  async bumpConfigRevision(): Promise<void> {
    await this.updateState((state) => ({
      ...state,
      configRevision: randomUUID(),
    }));
  }

  private hasCredential(
    configuredProviders: string[],
    providerId: string,
  ): boolean {
    return (
      configuredProviders.includes(providerId) ||
      configuredProviders.includes(`custom.${providerId}`)
    );
  }

  async prepareWriteIsolation(
    sessionId: string,
    mode: InteractionMode,
    agents: Record<string, { busy: boolean; mode: InteractionMode }>,
    release: () => Promise<void>,
  ): Promise<void> {
    if (mode !== "agent") return;
    const workspace = await this.workspace({ action: "list" });
    const session = workspace.sessions.find((item) => item.id === sessionId);
    if (!session) throw new Error("Session is unavailable");
    if (!(await availableWorkspaceDirectory(session.cwd))) return;
    const needed = sessionNeedsWriteIsolation({
      sessionId,
      mode,
      sessions: workspace.sessions,
      agents,
    });
    // Selected folders must retain their local/ignored files. Prompt admission
    // only maintains existing checkouts; it never allocates a new Git worktree.
    if (session.worktree && !needed)
      await this.exitReviewWorkspace(sessionId, release).catch(() => undefined); // Conflicts retain the owned checkout.
  }

  async review(raw: ReviewCommand): Promise<ReviewResult> {
    const command = reviewCommandSchema.parse(raw);
    if (command.action === "restoreTurn" || command.action === "restoreTurnFile") {
      if (this.lifecycle?.isSessionBusy?.(command.sessionId))
        throw new Error("Stop the active turn before restoring files");
      let result!: ReviewResult;
      const restore = () => this.checkpointTask(command.sessionId, async () => {
        const record = await this.index.get(command.sessionId);
        if (!record) throw new Error("Session was not found in the OMP host index");
        if (record.kind === "chat") throw new Error("Chat cannot use review");
        const cwd = await this.reviewCwd(command.sessionId);
        if (this.checkpoints.currentRunId(command.sessionId) !== command.expectedRunId)
          throw new Error("Checkpoint turn has changed; refresh before restoring files");
        if (command.action === "restoreTurnFile" &&
          (isAbsolute(command.path) || isDeniedReviewPath(command.path)))
          throw new Error("Review path is invalid or denied");
        result = reviewResultSchema.parse(await this.checkpoints.restore(
          command.sessionId,
          command.expectedRunId,
          cwd,
          command.action === "restoreTurnFile" ? command.path : undefined,
        ));
      });
      if (this.lifecycle?.runIdleSession)
        await this.lifecycle.runIdleSession(command.sessionId, restore);
      else await restore();
      return result;
    }
    const record = await this.index.get(command.sessionId);
    if (!record) throw new Error("Session was not found in the OMP host index");
    if (record.kind === "chat") throw new Error("Chat cannot use review");
    const cwd = await this.reviewCwd(command.sessionId, record);
    await this.checkpointQueues.get(command.sessionId);
    if (command.action === "turnDiff")
      return reviewResultSchema.parse(
        await this.checkpoints.diff(command.sessionId, command.runId ?? null, cwd),
      );
    if (command.action === "turnHistory")
      return reviewResultSchema.parse({
        runs: await this.checkpoints.listRuns(command.sessionId),
      });
    if (command.action === "gitStatus")
      return reviewResultSchema.parse(await readGitStatus(record.cwd));
    if (command.action === "workspaceDiff")
      return reviewResultSchema.parse(await readWorkspaceDiff(record.cwd));
    if (command.action === "validateWorkspaceFileReferences") {
      const root = await realpath(cwd);
      const paths = await Promise.all(
        command.paths.map(async (path) => {
          const absolute = resolveUnderCwd(cwd, path);
          if (!absolute || isDeniedReviewPath(path)) return null;
          const canonical = await realpath(absolute).catch(() => null);
          if (!canonical) return null;
          const canonicalRelative = relative(root, canonical);
          if (
            !canonicalRelative ||
            canonicalRelative === ".." ||
            canonicalRelative.startsWith(`..${sep}`) ||
            isAbsolute(canonicalRelative) ||
            isDeniedReviewPath(canonicalRelative)
          )
            return null;
          return (await stat(canonical).catch(() => null))?.isFile()
            ? path
            : null;
        }),
      );
      return reviewResultSchema.parse({
        paths: paths.filter((path): path is string => path !== null),
      });
    }
    if (command.action === "suggestFiles")
      return reviewResultSchema.parse({
        suggestions: await suggestWorkspaceFiles(cwd, command.query),
      });
    if (command.action === "listDirectory")
      return reviewResultSchema.parse({
        suggestions: await listWorkspaceDirectory(cwd, command.path),
      });
    if (command.action === "readWorkspaceFile")
      return reviewResultSchema.parse(
        await readWorkspaceFilePreview(cwd, command.path),
      );
    if (command.action === "revealFile") {
      if (!this.lifecycle?.revealFile)
        throw new Error("File opening is unavailable");
      const absolute = resolveUnderCwd(cwd, command.path);
      if (
        !absolute ||
        isDeniedReviewPath(command.path) ||
        !(await stat(absolute).catch(() => null))?.isFile()
      )
        throw new Error("文件路径无效或不允许显示。");
      await this.lifecycle.revealFile(absolute);
      return reviewResultSchema.parse({ revealed: true });
    }
    if (!this.lifecycle?.openFile)
      throw new Error("File opening is unavailable");
    const absolute = resolveUnderCwd(
      command.scope === "turn" ? cwd : record.cwd,
      command.path,
    );
    if (
      !absolute ||
      isDeniedReviewPath(command.path) ||
      !(await stat(absolute).catch(() => null))?.isFile()
    )
      throw new Error("文件路径无效或不允许打开。");
    return reviewResultSchema.parse(await this.lifecycle.openFile(absolute));
  }

  recordFileOperation(fact: FileOperationFact) {
    this.lifecycle?.hostDiagnostics?.recordFile?.({ hostOperationId: fact.operationId }, fact);
  }

  async workspaceFileAccess(command: WorkspaceFileCommand, chosen: ReadonlySet<string>) {
    return resolveFileAccess(command, {
      state: await this.readState(), index: this.index, chosen,
      executionCwd: id => this.reviewCwd(id),
      isPrivate: cwd => this.isPrivateDataDirectory(cwd),
      isDefaultWorkspaceRoot: cwd =>
        resolvePathAlias(cwd) ===
        resolvePathAlias(join(this.paths.userDataRoot, "workspace")),
      isDefaultWorkspaceChild: cwd => {
        const workspaceRoot = resolvePathAlias(
          join(this.paths.userDataRoot, "workspace"),
        );
        const relativePath = relative(workspaceRoot, resolvePathAlias(cwd));
        return Boolean(
          relativePath &&
            relativePath !== ".." &&
            !relativePath.startsWith(`..${sep}`) &&
            !isAbsolute(relativePath),
        );
      },
    });
  }

  private async reviewCwd(sessionId: string, record?: OmpSessionRecord): Promise<string> {
    record ??= await this.index.get(sessionId);
    if (!record) throw new Error("Session was not found in the OMP host index");
    await requireWorkspaceDirectory(record.cwd);
    return record.worktree
      ? new ManagedOmpWorktreeService(
          this.paths.hostWorktreeDirectory,
        ).executionDirectory({
          sessionId: record.sessionId,
          sourceCwd: record.cwd,
          ...record.worktree,
        })
      : record.cwd;
  }

  private checkpointWorkspace(sessionId: string, task: (cwd: string) => Promise<void>): Promise<void> {
    return this.checkpointTask(sessionId, async () => {
      const record = await this.index.get(sessionId);
      if (record && !(await availableWorkspaceDirectory(record.cwd))) {
        await this.checkpoints.clearCurrent(sessionId);
        return;
      }
      await task(await this.reviewCwd(sessionId, record));
    });
  }

  beginReview(sessionId: string, runId: string, prompt?: string): Promise<void> {
    return this.checkpointWorkspace(sessionId, cwd => this.checkpoints.begin(sessionId, runId, cwd, prompt));
  }

  captureBeforeApproval(
    sessionId: string,
    runId: string,
    tools: ToolCard[],
  ): Promise<void> {
    return this.checkpointWorkspace(sessionId, async cwd => {
      for (const tool of tools.filter(
        (item) => item.status === "running" || item.status === "pending",
      )) {
        if (isCommandTool(tool.name)) {
          if (!(await isGitWorkTree(cwd))) {
            this.checkpoints.markBashSkipped(sessionId, runId);
            continue;
          }
          for (const entry of (await gitPorcelainEntries(cwd)).slice(0, 50))
            await this.checkpoints.capture(sessionId, runId, cwd, entry.path);
        } else if (tool.name === "write" || tool.name === "edit") {
          for (const target of tool.mutationPaths ??
            ompMutationPaths(tool.name, tool.args)) {
            const path = ordinaryMutationPath(target, cwd);
            if (!path)
              this.checkpoints.markSkipped(
                sessionId,
                runId,
                target,
                "执行路径包含别名、选择器或目录外目标，未纳入还原。",
              );
            if (path && path !== ".")
              await this.checkpoints.capture(sessionId, runId, cwd, path);
          }
        }
      }
    });
  }

  captureAfterTool(sessionId: string, name: string): Promise<void> {
    if (!isCommandTool(name)) return Promise.resolve();
    return this.checkpointWorkspace(sessionId, async cwd => {
      const runId = this.checkpoints.currentRunId(sessionId);
      if (!runId) return;
      if (!(await isGitWorkTree(cwd))) {
        this.checkpoints.markBashSkipped(sessionId, runId);
        return;
      }
      for (const entry of (await gitPorcelainEntries(cwd)).slice(0, 50)) {
        if (entry.status === "untracked" || entry.status === "added")
          await this.checkpoints.captureCreated(
            sessionId,
            runId,
            cwd,
            entry.path,
          );
        else {
          const head = await gitShowHead(cwd, entry.path);
          if (head !== null)
            await this.checkpoints.captureFromText(
              sessionId,
              runId,
              cwd,
              entry.path,
              head,
            );
          else
            await this.checkpoints.capture(sessionId, runId, cwd, entry.path);
        }
      }
    });
  }

  /** Called inside either an idle operation or the next prompt's start reservation. */
  private exitReviewWorkspace(sessionId: string, operation: () => Promise<void>): Promise<void> {
    return this.checkpointTask(sessionId, async () => {
      await operation();
      if (!(await this.index.get(sessionId))?.worktree)
        await this.checkpoints.clearCurrent(sessionId);
    });
  }

  private checkpointTask(
    sessionId: string,
    task: () => Promise<void>,
  ): Promise<void> {
    const next = (
      this.checkpointQueues.get(sessionId) ?? Promise.resolve()
    ).then(task);
    this.checkpointQueues.set(
      sessionId,
      next.catch(() => undefined),
    );
    return next;
  }

  async ensureSessionOpen(
    sessionId: string,
  ): Promise<NonNullable<Workspace["current"]>> {
    const current = await this.workspace({ action: "list" });
    if (current.current?.summary.id === sessionId) return current.current;
    const opened = await this.workspace({ action: "open", sessionId });
    if (opened.current?.summary.id !== sessionId)
      throw new Error("Session is unavailable");
    return opened.current;
  }

  async prepareSessionWorkspace(sessionId: string, firstMessage?: string): Promise<void> {
    return this.projectOperation(() => prepareSessionWorkspace({
      sessionId,
      firstMessage,
      paths: this.paths,
      index: this.index,
      readState: () => this.readState(),
      workspaceChanged: (id) => this.lifecycle?.workspaceChanged?.(id),
    }));
  }

  async renameProjectFolder(sessionId: string, params: ProjectFolderRenameParams, canCommit = () => true) {
    return this.projectOperation(async () => renameProjectFolder({
      sessionId, params, canCommit, state: await this.readState(), index: this.index,
      protectedRoots: [this.paths.ompRoot, this.paths.hostRoot],
      isBusy: id => this.lifecycle?.isSessionBusy?.(id) ?? false,
      reserveIdle: (id, task) => this.lifecycle?.runIdleSession?.(id, task) ?? task(),
      stopSession: id => this.lifecycle?.stopSession(id, true) ?? Promise.resolve(),
      updateState: update => this.updateState(update), diagnostics: this.lifecycle?.hostDiagnostics,
    }));
  }

  async workspace(
    command: WorkspaceCommand,
    options?: { skipOutputValidation?: boolean },
  ): Promise<Workspace> {
    if (
      "sessionId" in command &&
      [
        "grantFolder",
        "grantProjectFolder",
        "setExpert",
        "applyWorktree",
        "discardWorktree",
      ].includes(command.action) &&
      (await this.index.get(command.sessionId))?.kind === "chat"
    )
      throw new Error("聊天不支持工作目录、专家或工作树。");
    // Per-call, so two concurrent create/createChat requests can never report
    // each other's session. `currentSessionId` in the shared state is
    // last-writer-wins, so it must not identify "the session I just created".
    let createdSessionId: string | null = null;
    let createdProjectId: string | null = null;
    switch (command.action) {
      case "selectUiMode":
        await this.sdkProjects?.selectUiMode(command.chatWork);
        this.sdkConversations?.invalidateHistory();
        if ((await this.readState()).projectStatus !== ProjectLoadStatus.Ready) {
          await this.projectQueue.catch(() => undefined);
          if ((await this.readState()).projectStatus !== ProjectLoadStatus.Ready)
            await this.synchronizeSdkProjects();
        }
        break;
      case "revokeToolApprovals":
        await this.revokeToolApprovals(command.sessionId, command.scope);
        break;
      case "clearPendingPrompt":
        await this.index.clearPendingPrompt(command.sessionId, command.requestId);
        break;
      case "createChat": {
        const state = await this.readState();
        const provider = state.selectedProvider,
          modelId = provider
            ? state.authCatalogs[provider]?.selectedModel
            : null;
        const modelSelection =
          provider && provider !== "openai-codex" && modelId
            ? ompModelSelectionSchema.safeParse({ provider, modelId }).data
            : undefined;
        const id = randomUUID();
        const directory = join(this.paths.sessionRoot, id);
        const cwd = join(directory, "runtime", "workspace");
        await mkdir(cwd, { recursive: true, mode: 0o700 });
        try {
          await this.index.create({
            sessionId: id,
            kind: "chat",
            cwd,
            title: GENERATED_SESSION_NAMES.chat,
            permissionProfile: "ask",
            modelSelection,
          });
          await this.updateState((state) => {
            if (
              command.groupId &&
              !state.chatGroups.some((g) => g.id === command.groupId)
            )
              throw new Error("Chat group was not found");
            return {
              ...state,
              sessionThinking: { ...state.sessionThinking, [id]: state.runtimeSettings.thinking },
              currentSessionId: id,
              chatGroupBySession: command.groupId
                ? { ...state.chatGroupBySession, [id]: command.groupId }
                : state.chatGroupBySession,
            };
          });
          createdSessionId = id;
        } catch (error) {
          await this.index.delete(id).catch(() => undefined);
          await rm(directory, { recursive: true, force: true });
          throw error;
        }
        break;
      }
      case "createChatGroup":
      case "moveChatGroup":
      case "renameChatGroup":
      case "deleteChatGroup":
      case "setChatGroup":
      case "setChatGroupPinned":
        await this.projectOperation(() => mutateChatGroup(command, this.chatGroupOptions()));
        break;
      case "deleteSdkWork":
      case "deleteSdkChat": {
        if (!this.sdkConversations || !this.lifecycle) throw new Error("SDK conversation lifecycle unavailable");
        const records = await this.index.list();
        const existing = records.find(record => record.sdkConversation?.feedId === command.feedId);
        if (existing) return this.workspace({ action: command.action === "deleteSdkWork" ? "deleteWork" : "deleteChat", sessionId: existing.sessionId });
        await this.sdkConversations.deleteConversation(command.feedId, false, command.action === "deleteSdkWork" ? "work" : "chat");
        break;
      }
      case "deleteWork":
      case "deleteChat": {
        await deleteStoredSession(command.sessionId, {
          index: this.index, paths: this.paths, lifecycle: this.lifecycle,
          conversations: this.sdkConversations, deleteSdkFeed: true, chat: command.action === "deleteChat", work: command.action === "deleteWork",
          updateState: update => this.updateState(update),
        });
        break;
      }
      case "setPinned": {
        const target = command.target;
        if (this.sdkProjects && target.kind === "project") {
          await this.projectOperation(async () => {
            const state = await this.readState();
            if (!state.namedProjects.some((project) =>
              project.id === target.projectId && project.sdkManaged && project.chatWork !== 1))
              throw new Error("SDK Work project is unavailable");
            const project = await this.sdkProjects!.update(target.projectId, { pin: command.pinned ? 1 : 0 });
            if (project.chat_work !== 2) throw new Error("SDK Work Project type mismatch");
            await this.updateState((state) => ({
              ...state, namedProjects: state.namedProjects.map(row =>
                row.id === project.id ? sdkProjectRow(project, row) : row),
            }));
            this.sdkDirectory?.invalidatePinnedProjects();
          });
          break;
        }
        await setWorkspaceShortcut(await this.workspace({ action: "list" }), target,
          command.pinned, update => this.updateState(update));
        break;
      }
      case "list":
      case "sdkHistoryBefore":
        break;
      case "setOnboarding":
        await this.updateState((state) => ({
          ...state,
          onboarding: { ...state.onboarding, ...command.onboarding },
        }));
        break;
      case "create": {
        createdSessionId = await createWorkspaceSession({
          command, state: await this.readState(), paths: this.paths, index: this.index,
          requireDirectory: path => this.requireDirectory(path),
          updateState: update => this.updateState(update),
        });
        break;
      }
      case "updateSdkFeed": {
        if(!this.sdkConversations)throw new Error("SDK conversations unavailable");
        if(command.change.archived!==undefined){
          const record=(await this.index.list()).find(row=>row.sdkConversation?.feedId===command.feedId);
          if(record)return this.workspace({action:command.change.archived?"archive":"unarchive",sessionId:record.sessionId});
        }
        await this.sdkConversations.update(command.feedId,command.change);
        break;
      }
      case "openSdkFeed": {
        if(!this.sdkConversations)throw new Error("SDK conversations unavailable");
        const state=await this.readState();
        const id=await this.sdkConversations.open(command.feedId,state.namedProjects);
        await this.updateState(current=>({...current,currentSessionId:id}));
        createdSessionId=id;
        break;
      }
      case "open": {
        const record = await this.index.get(command.sessionId);
        if (!record || record.archivedAt)
          throw new Error("Session is unavailable");
        this.previews.delete(command.sessionId);
        await this.updateState((state) => ({
          ...state,
          currentSessionId: command.sessionId,
        }));
        createdSessionId = command.sessionId;
        break;
      }
      case "setExpert": {
        const record = await this.index.get(command.sessionId);
        if (
          !record ||
          record.archivedAt ||
          this.lifecycle?.isSessionBusy?.(command.sessionId)
        )
          throw new Error("当前会话不能更换专家。");
        const history = await readOmpProductHistory(
          this.paths.sessionRoot,
          command.sessionId,
          this.paths.hostAttachmentDirectory,
        );
        await this.updateState((state) => {
          if (state.expertLocked[command.sessionId] || history.messageCount > 0)
            throw new Error("专家已在首次发送时冻结，请新建会话后再更换。");
          if (command.expertId)
            new ExpertStore(this.paths.hostRoot).enabledProfile(
              command.expertId,
            );
          return {
            ...state,
            expertSelections: {
              ...state.expertSelections,
              [command.sessionId]: command.expertId,
            },
          };
        });
        break;
      }
      case "preview": {
        const state = await this.readState();
        if (state.currentSessionId !== command.sessionId)
          throw new Error("Preview session is not currently open");
        if (command.entryId) {
          const history = await readOmpProductHistory(
            this.paths.sessionRoot,
            command.sessionId,
            this.paths.hostAttachmentDirectory,
          );
          branchTo(history.tree, command.entryId);
          this.previews.set(command.sessionId, command.entryId);
        } else this.previews.delete(command.sessionId);
        break;
      }
      case "rename": {
        const record=await this.index.get(command.sessionId);
        if(this.sdkConversations&&record?.sdkConversation)await this.sdkConversations.update(record.sdkConversation.feedId,{name:command.name});
        await this.index.rename(command.sessionId, command.name);
        await this.updateState((state) => ({
          ...state,
          sessionMeta: {
            ...state.sessionMeta,
            [command.sessionId]: {
              ...(state.sessionMeta[command.sessionId] ?? {
                projectId: null,
                unbound: false,
              }),
              renamed: true,
            },
          },
        }));
        break;
      }
      case "archive":
      case "unarchive":
        if (command.action === "archive") {
          await this.lifecycle?.stopSession(command.sessionId);
          await this.lifecycle?.purgeBrowser?.(command.sessionId);
        }
        if(this.sdkConversations){const record=await this.index.get(command.sessionId);if(record?.sdkConversation)await this.sdkConversations.update(record.sdkConversation.feedId,{archived:command.action==="archive"});}
        await this.index.archive(
          command.sessionId,
          command.action === "archive",
        );
        if (command.action === "archive")
          await this.updateState((state) => ({
            ...state,
            pins: state.pins.filter(
              (item) =>
                item.kind !== "session" || item.sessionId !== command.sessionId,
            ),
            currentSessionId:
              state.currentSessionId === command.sessionId
                ? null
                : state.currentSessionId,
          }));
        break;
      case "discard": {
        const record = await this.index.get(command.sessionId);
        if (!record) throw new Error("Session was not found");
        if (record.sdkConversation) throw new Error("已有 SDK Feed 的会话不能作为空草稿删除。");
        if (record.worktree)
          throw new Error(
            "Resolve the managed worktree before deleting this session",
          );
        const sessionDirectory = join(
          this.paths.sessionRoot,
          command.sessionId,
        );
        if (this.lifecycle?.isSessionBusy?.(command.sessionId))
          throw new Error("Stop the active turn before discarding its draft");
        await this.lifecycle?.stopSession(command.sessionId);
        if (await hasOmpConversation(this.paths.sessionRoot, command.sessionId))
          throw new Error("已有消息的会话不能作为空草稿删除。");
        await this.lifecycle?.purgeBrowser?.(command.sessionId);
        await this.index.delete(command.sessionId);
        await this.updateState((state) => {
          const sessionMeta = { ...state.sessionMeta };
          const sessionPermissions = { ...state.sessionPermissions };
          delete sessionPermissions[command.sessionId];
          const sessionThinking = { ...state.sessionThinking };
          delete sessionThinking[command.sessionId];
          const chatGroupBySession = { ...state.chatGroupBySession };
          delete chatGroupBySession[command.sessionId];
          delete sessionMeta[command.sessionId];
          const expertSelections = { ...state.expertSelections },
            expertSnapshots = { ...state.expertSnapshots },
            expertLocked = { ...state.expertLocked };
          delete expertSelections[command.sessionId];
          delete expertSnapshots[command.sessionId];
          delete expertLocked[command.sessionId];
          return {
            ...state,
            pins: state.pins.filter(
              (item) =>
                item.kind !== "session" || item.sessionId !== command.sessionId,
            ),
            sessionMeta,
            sessionPermissions,
            sessionThinking,
            chatGroupBySession,
            expertSelections,
            expertSnapshots,
            expertLocked,
            currentSessionId:
              state.currentSessionId === command.sessionId
                ? null
                : state.currentSessionId,
          };
        });
        await Promise.all([
          rm(sessionDirectory, { recursive: true, force: true }),
          rm(join(this.paths.hostAttachmentDirectory, command.sessionId), {
            recursive: true,
            force: true,
          }),
        ]);
        break;
      }
      case "deleteSdkArchived": {
        if (!this.sdkConversations) throw new Error("SDK conversations unavailable");
        const list = await this.sdkConversations.snapshot(await this.index.list());
        const feed = list.archived.find(row => row.id === command.feedId);
        if (!feed) throw new Error("SDK archived Feed is unavailable");
        if (feed.runtimeSessionId) {
          await deleteStoredSession(feed.runtimeSessionId, {
            index: this.index, paths: this.paths, lifecycle: this.lifecycle,
            conversations: this.sdkConversations, deleteSdkFeed: true,
            updateState: update => this.updateState(update),
          });
        } else await this.sdkConversations.deleteArchived(command.feedId);
        break;
      }
      case "deleteArchived": {
        await deleteStoredSession(command.sessionId, {
          index: this.index, paths: this.paths, lifecycle: this.lifecycle,
          updateState: update => this.updateState(update),
        });
        break;
      }
      case "grantFolder": {
        if (this.lifecycle?.isSessionBusy?.(command.sessionId))
          throw new Error("Stop the active turn before changing its workspace");
        const cwd = await this.requireDirectory(command.cwd);
        await this.lifecycle?.stopSession(command.sessionId);
        await this.index.setCwd(command.sessionId, cwd);
        await this.updateState((state) => ({
          ...state,
          sessionMeta: {
            ...state.sessionMeta,
            [command.sessionId]: {
              ...(state.sessionMeta[command.sessionId] ?? {
                projectId: null,
                renamed: false,
              }),
              unbound: true,
              systemWorkspace: false,
            },
          },
        }));
        break;
      }
      case "grantProjectFolder": {
        if (this.lifecycle?.isSessionBusy?.(command.sessionId))
          throw new Error("Stop the active turn before changing its workspace");
        const state = await this.readState();
        const project = state.namedProjects.find(
          (item) => item.id === command.projectId,
        );
        if (!project) throw new Error("Project was not found");
        const cwd = project.cwd
          ? await this.requireDirectory(project.cwd)
          : null;
        await this.lifecycle?.stopSession(command.sessionId);
        if (cwd) await this.index.setCwd(command.sessionId, cwd);
        await this.updateState((current) => ({
          ...current,
          sessionMeta: {
            ...current.sessionMeta,
            [command.sessionId]: {
              ...(current.sessionMeta[command.sessionId] ?? {
                projectId: null,
                renamed: false,
              }),
              projectId: project.id,
              unbound: false,
              systemWorkspace: false,
            },
          },
        }));
        break;
      }
      case "addProject": {
        const cwd = await this.requireDirectory(command.cwd);
        await this.updateState((state) => ({
          ...state,
          projects: [cwd, ...state.projects.filter((item) => item !== cwd)],
          hiddenProjects: state.hiddenProjects.filter((item) => item !== cwd),
        }));
        break;
      }
      case "removeProject": {
        const cwd = await this.requireDirectory(command.cwd);
        await this.updateState((state) => ({
          ...state,
          pins: state.pins.filter(
            (item) => item.kind !== "folder" || item.cwd !== cwd,
          ),
          hiddenProjects: [...new Set([...state.hiddenProjects, cwd])],
        }));
        break;
      }
      case "refreshProjects":
        if (this.sdkProjects) {
          await this.synchronizeSdkProjects();
          try {
            await this.sdkProjects.refresh();
          } catch (error) {
            await this.updateState((state) => ({
              ...state,
              projectStatus: ProjectLoadStatus.Error,
            }));
            this.projectChanged();
            throw error;
          }
        }
        break;
      case "createProject": {
        await this.projectOperation(async () => {
          const rawName = command.name.trim();
          const name = rawName ? projectFolderSegment(rawName) : null;
          if (rawName && !name)
            throw new Error(
              "Project name contains a path or invalid character",
            );
          const state = await this.readState();
          if (!name && !command.cwd && !state.defaultCwd)
            throw new Error("Choose a folder or enter a valid project name");
          const parent = command.cwd
            ? await this.requireDirectory(command.cwd)
            : name
              ? join(this.paths.userDataRoot, "projects")
              : await this.requireDirectory(state.defaultCwd!);
          let directory = command.cwd
            ? parent
            : name
              ? join(parent, name)
              : parent;
          const displayName = name ?? basename(directory);
          if (this.sdkProjects && [...displayName].length > 50)
            throw new Error("Project name must contain at most 50 characters");
          let createdDirectory = false;
          if (name && !command.cwd) {
            await mkdir(parent, { recursive: true, mode: 0o700 });
            for (let index = 1; ; index += 1) {
              const candidateName = index === 1 ? name : `${name} (${index})`;
              if (this.sdkProjects && [...candidateName].length > 50)
                throw new Error("Project name must contain at most 50 characters");
              directory = join(parent, candidateName);
              try {
                await mkdir(directory, { mode: 0o700 });
                createdDirectory = true;
                break;
              } catch (error) {
                if (
                  typeof error === "object" &&
                  error !== null &&
                  "code" in error &&
                  error.code === "EEXIST"
                )
                  continue;
                throw error;
              }
            }
          }
          const cwd = await this.requireDirectory(directory);
          let native: SdkProject | undefined;
          try {
            native = await this.sdkProjects?.createAtTop(displayName, command.chatWork ?? 2, [cwd]);
          } catch (error) {
            if (createdDirectory) await rmdir(directory).catch(() => {});
            throw error;
          }
          const project = native
            ? {
                ...sdkProjectRow(
                  native,
                  state.namedProjects.find((p) => p.id === native.id),
                ),
                cwd,
              }
            : {
                id: randomUUID(),
                name: displayName,
                cwd,
                createdAt: new Date().toISOString(),
              };
          createdProjectId = project.id;
          await this.updateState((state) => ({
            ...state,
            chatGroups: native?.chat_work === 1
              ? [sdkChatGroup(native, state.chatGroups.find(g => g.sdkProjectId === native.id)),
                  ...state.chatGroups.filter(g => g.sdkProjectId !== native.id)]
              : state.chatGroups,
            pins: pinsForProject(state.pins, project.id, cwd),
            namedProjects: [
              project,
              ...state.namedProjects.filter((p) => p.id !== project.id),
            ],
          }));
        });
        break;
      }
      case "renameProject": {
        await this.projectOperation(async () => {
          const state = await this.readState();
          const project = state.namedProjects.find(
            (p) => p.id === command.projectId,
          );
          if (!project) throw new Error("Project was not found");
          const native = project.sdkManaged
            ? await this.sdkProjects?.rename(project.id, command.name)
            : undefined;
          if (project.sdkManaged && !native)
            throw new Error("SDK Project service unavailable");
          await this.updateState((state) => ({
            ...state,
            namedProjects: state.namedProjects.map((p) =>
              p.id === command.projectId
                ? {
                    ...p,
                    name: native?.name ?? command.name,
                    ...(native ? { sortOrder: native.sort_order } : {}),
                  }
                : p,
            ),
          }));
        });
        break;
      }
      case "moveWorkProject": {
        if (this.sdkProjects) throw new Error("SDK projects require a first-page order");
        await this.projectOperation(async () => applyWorkProjectMove({
          command, state: await this.readState(),
          snapshot: () => this.workspace({ action: "list" }),
          updateState: update => this.updateState(update),
        }));
        break;
      }
      case "reorderSdkWorkProjects": {
        await this.projectOperation(() => applySdkWorkProjectOrder({
          command, sdk: this.sdkProjects, view: () => this.sdkDirectory?.snapshot(),
          updateState: update => this.updateState(update), changed: this.projectChanged,
          reconcile: () => this.syncSdkProjects(false),
          diagnostics: this.lifecycle?.hostDiagnostics,
        }));
        break;
      }
      case "removeNamedProject": {
        await this.projectOperation(async () => {
          const state = await this.readState();
          const project = state.namedProjects.find(
            (p) => p.id === command.projectId,
          );
          if (!project) throw new Error("Project was not found");
          const affected = (await this.index.list()).filter(record =>
            record.kind === "work" && this.sessionProjectId(record, state) === project.id);
          await withStoppedProjectSessions(affected, this.projectSessionLifecycle(), async () => {
            if (project.sdkManaged) {
              if (!this.sdkProjects) throw new Error("SDK Project service unavailable");
              await this.sdkProjects.remove(project.id);
            }
            await this.updateState(current => removedProjectState(current, project.id));
          });
        });
        break;
      }
      case "editProjectSources":
      case "bindProjectFolder":
      case "replaceProjectFolder": {
        await this.projectOperation(async () => {
          const state = await this.readState();
          const options: FolderOptions = {
            command, state, index: this.index, trust: this.folderTrust,
            diagnostics: this.lifecycle?.hostDiagnostics,
            sessionProjectId: record => this.sessionProjectId(record, state),
            requireDirectory: cwd => this.requireDirectory(cwd),
            ...this.projectSessionLifecycle(),
            updateState: update => this.updateState(update),
            syncEdit: (next, name) => syncSdkProjectFolders(this.sdkProjects, async () => next, command, name),
          };
          createdProjectId = await replaceProjectFolder(options) ?? null;
          if (command.action !== "editProjectSources") await this.syncProjectFolderList(options);
        });
        break;
      }
      case "setDefaultCwd": {
        const cwd =
          command.cwd === null
            ? null
            : await this.requireDirectory(command.cwd);
        await this.updateState((state) => ({ ...state, defaultCwd: cwd }));
        break;
      }
      case "setPreferences": {
        const project = command.preferences.defaultProject;
        if (project?.kind === "directory") await this.requireDirectory(project.cwd);
        await this.updateState(state => {
          if (project?.kind === "named" && !state.namedProjects.some(item => item.id === project.projectId))
            throw new Error("默认项目已被移除，请重新选择。 ");
          const preferences = { ...state.preferences, ...command.preferences };
          if (command.preferences.defaultApproval)
            preferences.composerPermissionTier = command.preferences.defaultApproval === "automatic" ? "ask" : "readonly";
          return { ...state, preferences };
        });
        break;
      }
      case "clearHistory": {
        if (!this.lifecycle?.clearTaskHistory) throw new Error("历史清理不可用。 ");
        const records = await this.index.list();
        try {
          await this.lifecycle.clearTaskHistory(async () => {
            for (const record of records) {
              if (!record.archivedAt) await this.index.archive(record.sessionId, true);
              await rm(join(this.paths.hostCheckpointDirectory, record.sessionId), { recursive: true, force: true });
              await deleteStoredSession(record.sessionId, {
                index: this.index, paths: this.paths, lifecycle: this.lifecycle,
                preserveAttachments: true, preserveWorktree: true, updateState: update => this.updateState(update),
              });
            }
          });
        } finally {
          this.sdkConversations?.resetAfterDataClear();
        }
        this.previews.clear();
        break;
      }
      case "setTheme":
        await this.updateState((state) => ({ ...state, theme: command.theme }));
        break;
      case "setLocale":
        await this.updateState((state) => ({
          ...state,
          locale: command.locale,
        }));
        break;
      case "setLinkOpenTarget":
        await this.updateState((state) => ({
          ...state,
          linkOpenTarget: command.target,
        }));
        break;
      case "applyWorktree":
      case "discardWorktree": {
        const action = command.action;
        const change = async () => {
          const record = await this.index.get(command.sessionId);
          if (!record?.worktree) throw new Error("当前会话没有隔离检出。");
          const operation = this.lifecycle?.[action];
          if (!operation) throw new Error("OMP worktree lifecycle is unavailable");
          await this.exitReviewWorkspace(command.sessionId, () => operation(command.sessionId));
        };
        if (this.lifecycle?.isSessionBusy?.(command.sessionId))
          throw new Error("Stop the active turn before changing its worktree");
        if (this.lifecycle?.runIdleSession)
          await this.lifecycle.runIdleSession(command.sessionId, change);
        else await change();
        break;
      }
      default:
        throw new Error(
          "Workspace action is not available in the OMP desktop bridge yet",
        );
    }
    const [records, initialState] = await Promise.all([
      this.index.list(),
      this.readState(),
    ]);
    let state = initialState;
    const sdkConversations=await this.sdkConversations?.snapshot(records, state.currentSessionId);
    if (sdkConversations) state = await this.readState();
    if (state.currentSessionId === initialState.currentSessionId &&
        missingSdkSelection(records, state.currentSessionId, sdkConversations)) {
      const selected = state.currentSessionId;
      await this.updateState(current => current.currentSessionId === selected ? { ...current, currentSessionId: null } : current);
      state = await this.readState();
    }
    const historyResults = await readWorkspaceHistories({
      records, command, currentSessionId: state.currentSessionId, paths: this.paths,
      conversations: this.sdkConversations, runtime: this.sdkRuntimeView,
      phoneDiagnostics: this.lifecycle?.hostDiagnostics?.recordPhoneTurn?.bind(this.lifecycle.hostDiagnostics),
      indexDiagnostics: (id, history) => this.indexDiagnosticHistory(id, history),
      historyFailure: (id, error) => reportHistoryFailure(this.lifecycle?.hostDiagnostics, id, error),
    });
    const currentIndex = records.findIndex(
      (item) => item.sessionId === state.currentSessionId && !item.archivedAt,
    );
    const currentHistory = historyResults[currentIndex]?.history;
    if (currentHistory && currentIndex >= 0) {
      const id = records[currentIndex]!.sessionId;
      for (const node of currentHistory.tree) {
        if (node.tool?.name !== "eval" && node.tool?.name !== "computer") continue;
        const artifactId = this.lifecycle?.browserArtifact?.(id, node.sdkToolCallId ?? node.tool.id, node.sdkTurnId, node.sdkRunId);
        if (artifactId)
          node.tool = {
            ...node.tool,
            computerUse: { sessionId: id, artifactId, action: "screenshot" },
          };
      }
    }
    const summaries = await Promise.all(
      records.map(async (record, index) => {
        const summary = this.summary(
          record,
          state,
          historyResults[index]!.summary,
          historyResults[index]!.unavailable,
        );
        const cwd = await this.approvalCwd(record.sessionId).catch(() => null);
        if (!cwd || record.permissionProfile !== "default") return summary;
        return {
          ...summary,
          rememberedApprovals: {
            workspacePath: cwd,
            session: (["bash", "write", "edit", "eval"] as const).filter((kind) => this.evalApprovals.hasSession(record.sessionId) || kind !== "eval" &&
              this.sessionToolApprovals
                .get(record.sessionId)
                ?.has(this.approvalKey(cwd, kind)),
            ),
            workspace: await this.folderTrust.isTrusted(cwd, state.trustedFolders) ? ["write", "edit", "bash"] : state.allowedTools[cwd] ?? [],
          },
        };
      }),
    );
    const currentSummary = summaries.find(
      (item) => item.id === state.currentSessionId && !item.archivedAt,
    );
    const previewId = currentSummary
      ? (this.previews.get(currentSummary.id) ?? null)
      : null;
    const snapshot = {
      sdkConversations,
      newSessionPermissions: newSessionPermissions(state),
      preferences: state.preferences,
      chatGroups: state.chatGroups,
      sessions: summaries.filter((item) => !item.archivedAt),
      archivedSessions: summaries.filter((item) => item.archivedAt),
      current: workspaceHistoryView(currentSummary, historyResults[currentIndex], previewId),
      defaultCwd: state.defaultCwd,
      namedProjects: this.sdkProjects
        ? state.namedProjects.filter(project => project.sdkManaged && project.chatWork !== 1)
        : state.namedProjects,
      projectRevision: state.projectRevision,
      projectStatus: state.projectStatus,
      projectSource: this.sdkProjects ? ProjectSource.Sdk : ProjectSource.Local,
      hiddenProjects: state.hiddenProjects,
      projects: state.projects,
      projectOrder: state.projectOrder,
      pins: this.sdkProjects ? state.pins.filter((pin) => pin.kind !== "project") : state.pins,
      onboarding: state.onboarding,
      theme: state.theme,
      locale: state.locale,
      linkOpenTarget: state.linkOpenTarget,
      createdSessionId,
      createdProjectId,
    };
    return options?.skipOutputValidation
      ? (snapshot as unknown as Workspace)
      : workspaceSchema.parse(snapshot);
  }
  private isPrivateDataDirectory(cwd: string): boolean {
    return isPrivateDataDirectory(this.paths.userDataRoot, cwd);
  }

  private summary(
    record: OmpSessionRecord,
    state: DesktopState,
    history: OmpProductHistorySummary,
    historyUnavailable = false,
  ): SessionSummary {
    const meta = state.sessionMeta[record.sessionId];
    const feed=record.sdkConversation && this.sdkConversations?.feed(record.sdkConversation.feedId);
    const isChat = record.kind === "chat";
    const systemWorkspace =
      meta?.systemWorkspace ??
      resolvePathAlias(record.cwd) ===
        resolvePathAlias(join(this.paths.userDataRoot, "workspace"));
    return {
      ...(record.sdkConversation ? {sdkFeedId:feed?.id??record.sdkConversation.feedId} : {}),
      kind: record.kind,
      ...(!isChat && meta?.purpose ? { purpose: meta.purpose } : {}),
      permissions: state.sessionPermissions[record.sessionId] ?? { tools: state.localTools, localExecutionAccepted: state.localExecutionAccepted },
      modelSelection: record.modelSelection,
      chatGroupId: isChat
        ? (chatGroupForRecord(state, record, feed || undefined)?.id ?? null)
        : null,
      id: record.sessionId,
      name: feed?.name ?? record.title,
      cwd: record.cwd,
      unbound: isChat || (meta?.unbound ?? systemWorkspace),
      hasWorkspace: !isChat && !this.isPrivateDataDirectory(record.cwd),
      systemWorkspace: !isChat && systemWorkspace,
      worktree:
        !isChat && record.worktree
          ? {
              branch: record.worktree.branch,
              executionCwd: record.worktree.executionCwd,
            }
          : null,
      projectId: isChat ? null : feed ? (feed.project_id === "0" ? null : feed.project_id) : (meta?.projectId ?? null),
      renamed: feed ? true : (meta?.renamed ?? false),
      createdAt: record.createdAt,
      updatedAt: isChat
        ? (history.lastMessageAt ?? record.createdAt)
        : record.updatedAt,
      messageCount: history.messageCount,
      ...(historyUnavailable ? { historyUnavailable: true } : {}),
      firstMessage: history.firstMessage || durableSessionTitle(record) || "",
      ...(record.pendingPrompt ? { pendingPrompt: record.pendingPrompt } : {}),
      persisted: true,
      sourceId: null,
      sourceName: null,
      archivedAt: record.archivedAt ?? null,
      pendingExpertId:
        isChat ||
        state.expertLocked[record.sessionId] ||
        history.messageCount > 0
          ? null
          : (state.expertSelections[record.sessionId] ?? null),
      expertSnapshot: isChat
        ? null
        : (state.expertSnapshots[record.sessionId] ?? null),
      expertFrozen:
        !!state.expertLocked[record.sessionId] || history.messageCount > 0,
    };
  }

  private requireDirectory(path: string): Promise<string> {
    return requireWorkspaceDirectory(path, this.paths.userDataRoot);
  }

  private async readStateEntry(): Promise<{ state: DesktopState; exists: boolean }> {
    const text = await readOptionalTextAsync(this.statePath);
    if (text === undefined) {
      return {
        state: desktopStateSchema.parse({
          version: 1,
          onboarding: { completed: false, step: "welcome" },
        }),
        exists: false,
      };
    }
    return {
      state: desktopStateSchema.parse(JSON.parse(text) as unknown),
      exists: true,
    };
  }

  private async readState(): Promise<DesktopState> {
    return (await this.readStateEntry()).state;
  }

  private async updateState(
    update: (state: DesktopState) => DesktopState | Promise<DesktopState>,
  ): Promise<void> {
    const action = this.writeQueue.then(async () => {
      const { state: previous, exists } = await this.readStateEntry();
      const before = exists ? `${JSON.stringify(previous, null, 2)}\n` : undefined;
      const next = await update(previous);
      const changedProjects =
        JSON.stringify([previous.namedProjects, previous.projectStatus]) !==
        JSON.stringify([next.namedProjects, next.projectStatus]);
      const state = desktopStateSchema.parse({
        ...next,
        projectRevision: previous.projectRevision + (changedProjects ? 1 : 0),
      });
      const after = `${JSON.stringify(state, null, 2)}\n`;
      if (before === after) return;
      await writeAtomicFileAsync(this.statePath, after, { encoding: "utf8" });
      // Keep power requests in commit order, independent of workspace reads/replies.
      if (previous.preferences.keepAwake !== state.preferences.keepAwake) {
        try { this.lifecycle?.keepAwakeChanged?.(state.preferences.keepAwake); } catch { /* An observer cannot roll back committed preferences. */ }
      }
      if (JSON.stringify(previous.preferences.proxy) !== JSON.stringify(state.preferences.proxy)) {
        try { this.lifecycle?.proxyChanged?.(state.preferences.proxy); } catch { /* An observer cannot roll back committed preferences. */ }
      }
      if (previous.configRevision !== state.configRevision) {
        try { this.lifecycle?.configChanged?.(); } catch { /* Notification cannot roll back a committed configuration. */ }
      }
      if (JSON.stringify([previous.authCatalogs, previous.selectedProvider, previous.localTools, previous.localExecutionAccepted, previous.runtimeSettings.thinking, previous.preferences.composerPermissionTier, previous.preferences.defaultApproval]) !==
          JSON.stringify([state.authCatalogs, state.selectedProvider, state.localTools, state.localExecutionAccepted, state.runtimeSettings.thinking, state.preferences.composerPermissionTier, state.preferences.defaultApproval])) {
        for (const listener of this.modelCatalogListeners) {
          try { listener(); } catch { /* An observer cannot roll back a committed catalog. */ }
        }
      }
      if (
        JSON.stringify([
          previous.projects,
          previous.namedProjects,
          previous.hiddenProjects,
          previous.sessionMeta,
        ]) !==
        JSON.stringify([
          state.projects,
          state.namedProjects,
          state.hiddenProjects,
          state.sessionMeta,
        ])
      ) {
        for (const handler of this.scheduledProjectListeners) handler();
      }
    });
    this.writeQueue = action.then(
      () => undefined,
      () => undefined,
    );
    await action;
  }

  async readSessionGeneratedImage(sessionId: string, entryId: string, index: number) {
    if (!(await this.index.get(sessionId))) return null;
    return readOmpGeneratedImage(this.paths.sessionRoot, sessionId, entryId, index);
  }
}
