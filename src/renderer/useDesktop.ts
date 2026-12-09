import { loadDesktopStartup } from "./desktop-startup";
import { AuthModel } from "./ai-connections/model";
import { useComposerDrafts } from "./updates/useComposerDrafts";
import { useSdkUiMode } from "./sdk-ui-mode";
import { desktopFileBridge } from "./files/bridge";
import { refreshMcpSettings } from "./settings/mcp-queries";
import { useFolderTrust } from "./projects/useFolderTrust";
import { isLightWorkspaceCommand, isSessionOpenCommand, createdSessionView, reconcileSelectedSessionId, workspaceCurrentForSelection, workspaceWithSessionModelSelection } from "./sessions/workspace-selection";
export { createdSessionView, reconcileSelectedSessionId, workspaceCurrentForSelection } from "./sessions/workspace-selection";
import { conversationSearchQueryKeys } from "./sessions/conversation-search-queries";
import { ProjectModel, detachedProjectDraft } from "./projects/model";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ModelConfigController } from "./model-config";
import { initialWorkspace } from "./initial-workspace";
import type { NotificationCommand } from "../shared/notifications";
import { AgentModel } from "./agent/model";
import { ComputerUseModel } from "./computer-use/model";
import { NotificationModel } from "./notifications/model";
import { createKeepAwakeModel } from "./settings/keep-awake/model";
import { TranscriptReadingModel } from "./chat/models/transcript-reading";
import { ScheduledTaskOperationError } from "../shared/scheduled";
import { DoctorModel } from "./doctor/model";
import { DoctorOperationError } from "../shared/doctor";
import { DoctorWorkflowModel } from "./doctor/models/workflow";
import { DoctorWorkflowError, type DoctorWorkflowCommand, type DoctorWorkflowRead } from "../shared/doctor-workflow";
import { DoctorAgentModel } from "./doctor/models/agent";
import type { DoctorAgentCommand, DoctorAgentReportRead } from "../shared/doctor-agent-bridge";
import type {
  DoctorCommand,
  DoctorRead,
  DoctorSnapshot,
} from "../shared/doctor";
import {
  chatDraftKey,
  type ChatDraft,
  type ChatAttachmentOwner,
  type SessionKind,
} from "../shared/chat";
import {
  canActivateMaterializedChat,
  canRestoreChatDraft,
} from "./chat/chat-state";

import { desktopApi } from "./desktop-api";
import { startTransition, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationError } from "./useApplicationError";
import {
  type AgentCommand,
  type AgentState,
} from "../shared/agent";
import type { DesktopBridge, DesktopHealth } from "../shared/protocol";
import type { ReviewCommand } from "../shared/review";
import {
  draftKey,
  moveKeyedEntry,
  type NamedProject,
  type Workspace,
  type WorkspaceCommand,
} from "../shared/workspace";
import type { ExpertCatalog } from "../shared/experts";
import { refreshSkills } from "./settings/skills-queries";
import {
  type AuthCommand,
} from "../shared/auth-types";
import type {
  AttachmentPreviewRequest,
  PendingAttachmentPreviewRequest,
} from "../shared/attachments";
import type { GeneratedImagePreviewRequest } from "../shared/generated-image";
import { type ComputerUseUiCommand } from "../shared/computer-use";
import type {
  OrchestrationCommand,
  OrchestrationSnapshot,
} from "../shared/orchestration";
import type {
  ScheduledTaskCommand,
  ScheduledTaskResult,
} from "../shared/scheduled";

export function useDesktop(getApi: () => DesktopBridge = desktopApi) {
  const folderTrust = useFolderTrust(getApi);
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const { draft, setDraft, chatDraft, setChatDraft, workspaceMode, setWorkspaceMode,
    draftEpoch, setDraftEpoch, drafts, getDraft, updateDraft } = useComposerDrafts();
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const modeRef = useRef<SessionKind>(workspaceMode);
  const chatDraftRef = useRef<ChatDraft | null>(chatDraft);
  const chatActiveKey = useRef(chatDraft ? chatDraftKey(chatDraft.id) : "");
  const lastSessions = useRef<Partial<Record<SessionKind, string>>>({});
  const navigation = useRef(0);
  const selectedId = useRef<string | null>(null);
  const agentLifetime = useRef(0);
  const [agentModel] = useState(() => new AgentModel(receipt => getApi().diagnosticsReceipt?.(receipt)));
  const [transcriptReading] = useState(() => new TranscriptReadingModel());
  const [orchestrations, setOrchestrations] = useState<
    Record<string, OrchestrationSnapshot>
  >({});
  const [notificationModel] = useState(() => new NotificationModel());
  const [keepAwakeModel] = useState(createKeepAwakeModel);
  const [projectModel] = useState(() => new ProjectModel());
  useEffect(() => {
    const owners = new Set([
      ...workspace.sessions.map((session) => session.id),
      ...workspace.archivedSessions.map((session) => session.id),
    ]);
    if (draft) {
      owners.add(draftKey(draft.cwd, draft.projectId, draft.unbound));
      owners.add(draftKey(draft.cwd, null, draft.unbound));
    }
    transcriptReading.retainOwners(owners);
  }, [
    transcriptReading,
    workspace.sessions,
    workspace.archivedSessions,
    draft,
  ]);
  const notificationLifetime = useRef(0);
  async function notificationAction(command: NotificationCommand) {
    const lifetime = notificationLifetime.current;
    const result = await getApi().notifications(command);
    if (mounted.current && lifetime === notificationLifetime.current)
      notificationModel.applySnapshot(result.snapshot);
    return result;
  }
  const [doctorModel] = useState(() => new DoctorModel());
  const doctorLifetime = useRef(0);
  const doctorSequence = useRef(0);
  async function doctorAction(command: DoctorCommand): Promise<DoctorSnapshot> {
    const lifetime = doctorLifetime.current;
    const seq = ++doctorSequence.current;
    // A typed value crosses contextBridge; custom Error properties do not.
    const result = await getApi().doctorCommand(command);
    if (!result.ok) throw new DoctorOperationError(result.code, result.diagnostic);
    const snapshot = result.snapshot;
    if (mounted.current && lifetime === doctorLifetime.current)
      doctorModel.applySnapshot(snapshot, seq);
    return snapshot;
  }
  async function refreshDoctorSnapshot(): Promise<void> {
    const lifetime = doctorLifetime.current;
    const seq = ++doctorSequence.current;
    doctorModel.setReadStatus("loading", null, seq);
    try {
      const result = await getApi().doctorRead({ action: "snapshot" });
      if (mounted.current && lifetime === doctorLifetime.current) {
        if (result.type === "snapshot") {
          doctorModel.applySnapshot(result.snapshot, seq);
        } else if (result.type === "unavailable") {
          doctorModel.setReadStatus("unavailable", result.issue, seq);
        }
      }
    } catch {
      if (mounted.current && lifetime === doctorLifetime.current)
        doctorModel.setReadStatus("error", "unavailable", seq);
    }
  }
  const [doctorWorkflowModel] = useState(() => new DoctorWorkflowModel());
  const doctorWorkflowSequence = useRef(0);
  async function doctorWorkflowAction(command: DoctorWorkflowCommand) {
    const lifetime = doctorLifetime.current, sequence = ++doctorWorkflowSequence.current;
    const result = await getApi().doctorWorkflowCommand(command);
    if (!result.ok) throw new DoctorWorkflowError(result.code, result.diagnostic);
    if (mounted.current && lifetime === doctorLifetime.current) doctorWorkflowModel.apply(result.snapshot, sequence);
    return result.snapshot;
  }
  async function refreshDoctorWorkflow() {
    const lifetime = doctorLifetime.current, sequence = ++doctorWorkflowSequence.current;
    try {
      const result = await getApi().doctorWorkflowRead({ action: "snapshot" });
      if (!mounted.current || lifetime !== doctorLifetime.current) return;
      if (result.type === "snapshot") doctorWorkflowModel.apply(result.snapshot, sequence);
      else doctorWorkflowModel.fail(sequence);
    } catch {
      if (mounted.current && lifetime === doctorLifetime.current) doctorWorkflowModel.fail(sequence);
    }
  }
  const [doctorAgentModel] = useState(() => new DoctorAgentModel());
  const doctorAgentSequence = useRef(0);
  async function doctorAgentAction(command: DoctorAgentCommand) {
    const lifetime = doctorLifetime.current, sequence = ++doctorAgentSequence.current;
    const result = await getApi().doctorAgentCommand(command);
    if (!result.ok) throw new DoctorWorkflowError(result.code, result.diagnostic);
    if (mounted.current && lifetime === doctorLifetime.current) doctorAgentModel.apply(result.projection, sequence);
    return result.projection;
  }
  async function refreshDoctorAgent() {
    const lifetime = doctorLifetime.current, sequence = ++doctorAgentSequence.current;
    try {
      const result = await getApi().doctorAgentRead();
      if (mounted.current && lifetime === doctorLifetime.current) doctorAgentModel.apply(result, sequence);
    } catch {
      if (mounted.current && lifetime === doctorLifetime.current) doctorAgentModel.fail(sequence);
    }
  }
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTaskResult>({
    tasks: [],
    runs: [],
    projects: [],
    undoableDeletes: [],
  });
  const [modelConfig] = useState(() => new ModelConfigController(getApi, queryClient));
  const config = useQuery(modelConfig.query).data;
  const [experts, setExperts] = useState<ExpertCatalog>();
  const [authModel] = useState(() => new AuthModel());
  const [health, setHealth] = useState<DesktopHealth>();
  const { error, errorDiagnostic, setError, reportError } = useApplicationError(t, getApi);
  const [busy, setBusy] = useState(false);
  const [crashed, setCrashed] = useState(false);
  const [ready, setReady] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const computerUseModel = useRef(new ComputerUseModel()).current;
  const workspaceSyncTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const mounted = useRef(true);
  const epoch = useRef(0);
  const foregroundWorkspaceReads = useRef(0);
  const workspaceReadRevision = useRef(0);
  const failure = (error: unknown) => {
    if (mounted.current)
      reportError(error);
  };
  useSdkUiMode(ready, workspaceMode, refreshWorkspace, failure);
  async function refreshWorkspace(
    command: WorkspaceCommand = { action: "list" },
    background = command.action === "list",
    urgent = false,
  ) {
    // Event refreshes must never supersede a user's in-flight navigation.
    // Only explicit reads advance the version; background reads share it.
    const version = background
      ? foregroundWorkspaceReads.current > 0
        ? -1
        : epoch.current
      : ++epoch.current;
    const revision = ++workspaceReadRevision.current;
    const nav = navigation.current;
    if (!background) foregroundWorkspaceReads.current++;
    try {
      const snapshot = await getApi().workspace(command);
      if (mounted.current) {
        const previousProjects = projectModel.stateStore.getState().items;
        projectModel.apply(snapshot, revision);
        const nextDraft = detachedProjectDraft(draftRef.current, projectModel.stateStore.getState());
        if (nextDraft !== draftRef.current && nextDraft) switchDraft(nextDraft, false);
        if (projectModel.stateStore.getState().items !== previousProjects)
          void queryClient.invalidateQueries({
            queryKey: conversationSearchQueryKeys.all,
          });
      }
      const {
        sdkConversations: _sdkConversations,
        namedProjects: _projects,
        projectRevision: _revision,
        projectStatus: _status,
        projectSource: _projectSource,
        ...workspaceSnapshot
      } = snapshot;
      if (
        mounted.current &&
        version === epoch.current &&
        nav === navigation.current &&
        (!background || revision === workspaceReadRevision.current)
      ) {
        // A create response identifies the session created by this request.
        // `snapshot.current` is shared last-writer-wins state and may already
        // point at another concurrently-created session, so never use it as the
        // navigation target when the response carries an explicit id.
        const createdId =
          command.action === "create"
            ? (snapshot.createdSessionId ??
              snapshot.current?.summary.id ??
              null)
            : null;
        const createdSummary = createdId
          ? snapshot.sessions.find((session) => session.id === createdId)
          : undefined;
        const createdCurrent = createdId
          ? createdSessionView(snapshot, createdId)
          : snapshot.current;
        if (createdSummary) {
          selectedId.current = createdSummary.id;
          modeRef.current = "work";
          setWorkspaceMode("work");
          setDraft(null);
          lastSessions.current.work = createdSummary.id;
        }
        if (isSessionOpenCommand(command)) {
          const kind = snapshot.current?.summary.kind ?? "work";
          modeRef.current = kind;
          setWorkspaceMode(kind);
          selectedId.current = snapshot.current?.summary.id ?? null;
          if (kind === "chat") {
            chatDraftRef.current = null;
            setChatDraft(null);
            chatActiveKey.current = selectedId.current ?? "";
          } else setDraft(null);
        }
        selectedId.current = reconcileSelectedSessionId(
          snapshot,
          selectedId.current,
        );
        if (snapshot.current && !selectedId.current && !chatDraftRef.current && !draftRef.current) {
          selectedId.current = snapshot.current.summary.id;
          modeRef.current = snapshot.current.summary.kind;
          setWorkspaceMode(modeRef.current);
          chatActiveKey.current =
            modeRef.current === "chat" ? selectedId.current : "";
        }
        if (snapshot.current?.summary.id === selectedId.current)
          lastSessions.current[snapshot.current.summary.kind] =
            snapshot.current.summary.id;
        setWorkspaceReady(true);
        const apply = () =>
          setWorkspace((previous) => {
            // A transition can be replayed after an urgent navigation update.
            if (
              version !== epoch.current ||
              nav !== navigation.current ||
              (background && revision !== workspaceReadRevision.current)
            )
              return previous;
            return {
              ...workspaceSnapshot,
              current:
                createdCurrent?.summary.id === selectedId.current
                  ? createdCurrent
                  : workspaceCurrentForSelection(
                      snapshot,
                      previous.current,
                      selectedId.current,
                    ),
            };
          });
        if (background && !urgent) startTransition(apply);
        else apply();
      } else if (background && mounted.current) {
        // A command overtook this read. Resample its new selection once idle.
        workspaceDirty.current = true;
      }
      return snapshot;
    } finally {
      if (!background) {
        foregroundWorkspaceReads.current--;
      }
      if (workspaceDirty.current) scheduleWorkspaceSync();
    }
  }
  // workspaceChanged 事件会突发连发：运行中每写入一条会话条目（消息、
  // 工具结果）就广播一次，后台会话并行运行时更密集。每次都完整地走
  // IPC → worker 全量快照投影 → 整个 App 重渲染，会把主线程打满，
  // 也直接拖慢会话切换（点击后的渲染排在突发刷新后面排队）。
  // 把事件驱动的刷新合并：进行中只置脏标记，结束后若又有事件再补一次；
  // 带 command 的显式刷新（打开/创建等用户意图）不走这条合并路径。
  const syncingWorkspace = useRef(false);
  const workspaceDirty = useRef(false);
  function runWorkspaceSync() {
    workspaceSyncTimer.current = undefined;
    workspaceDirty.current = false;
    if (!mounted.current) return;
    if (syncingWorkspace.current || foregroundWorkspaceReads.current > 0) {
      workspaceDirty.current = true;
      return;
    }
    syncingWorkspace.current = true;
    void refreshWorkspace({ action: "list" }, true)
      .catch(failure)
      .finally(() => {
        syncingWorkspace.current = false;
        if (workspaceDirty.current) scheduleWorkspaceSync();
      });
  }
  function scheduleWorkspaceSync() {
    workspaceDirty.current = true;
    if (
      !mounted.current ||
      syncingWorkspace.current ||
      foregroundWorkspaceReads.current > 0 ||
      workspaceSyncTimer.current
    )
      return;
    // 同一小段突发只投影一次；持续运行时也最多约每 80ms 刷新一次，
    // 给点击切换、输入与滚动留出主线程时间。
    workspaceSyncTimer.current = setTimeout(runWorkspaceSync, 80);
  }
  function applyAgentPayload(
    state: AgentState,
    states?: Record<string, AgentState>, publicationRef?: string, publications?: Readonly<Record<string, string>>,
  ) {
    agentModel.apply(state, states, publicationRef, publications);
  }
  function applyOrchestration(snapshot: OrchestrationSnapshot) {
    setOrchestrations((previous) => ({
      ...previous,
      [snapshot.workflow.id]: snapshot,
    }));
  }
  async function agentAction(
    command: AgentCommand,
    options?: { restoreDraft?: boolean },
  ) {
    setError("");
    const lifetime = agentLifetime.current;
    const result = await modelConfig.execute(command);
    if (!mounted.current || lifetime !== agentLifetime.current) {
      agentModel.reportLifetimeRejected(result.publicationRef, result.state.sequence);
      for (const [id, state] of Object.entries(result.states))
        agentModel.reportLifetimeRejected(result.publications?.[id], state.sequence);
      return result;
    }
    applyAgentPayload(result.state, result.states, result.publicationRef, result.publications);
    if (result.orchestration) applyOrchestration(result.orchestration);
    if (result.experts) {
      setExperts(result.experts);
      setDraft((current) => {
        if (!current?.expertId) return current;
        return result.experts!.profiles.some(
          (item) => item.id === current.expertId && item.enabled,
        )
          ? current
          : { ...current, expertId: null };
      });
    }
    if (
      command.action === "saveConfig" ||
      command.action === "savePermissions" ||
      command.action === "saveExpert" ||
      command.action === "marketInstall" ||
      command.action === "marketUninstall"
    )
      await refreshWorkspace();
    // Main returns the persisted session selection. Apply it to the existing
    // workspace projection before the picker releases its pending interaction.
    if (command.action === "selectModel") {
      const saved = result.sessionModelSelection;
      if (!saved || saved.sessionId !== command.sessionId)
        throw new Error("Saved model selection is unavailable");
      workspaceReadRevision.current++;
      setWorkspace(previous => ({
        ...previous,
        ...workspaceWithSessionModelSelection(previous, saved),
      }));
    }
    if (command.action === "navigate" || command.action === "fork") {
      if (
        options?.restoreDraft !== false &&
        result.state.editorText !== null &&
        result.state.sessionId
      )
        updateDraft(result.state.sessionId, result.state.editorText, {
          sync: true,
        });
      await refreshWorkspace();
    }
    return result;
  }
  async function orchestrationAction(command: OrchestrationCommand) {
    setError("");
    const result = await getApi().orchestration(command);
    setOrchestrations(
      Object.fromEntries(
        result.snapshots.map((snapshot) => [snapshot.workflow.id, snapshot]),
      ),
    );
    return result;
  }
  async function scheduledTaskAction(command: ScheduledTaskCommand) {
    setError("");
    const result = await getApi().scheduledTasks(command);
    if (mounted.current) setScheduledTasks(result);
    if (result.operation?.error)
      throw new ScheduledTaskOperationError(result.operation.error);
    if (
      command.action === "runNow" ||
      command.action === "retryRun" ||
      command.action === "create"
    )
      void refreshWorkspace().catch(failure);
    return result;
  }
  async function refreshScheduledTasks() {
    const result = await getApi().scheduledTasks({ action: "list" });
    if (mounted.current) setScheduledTasks(result);
  }
  async function authAction(command: AuthCommand) {
    if (command.action !== "list") setError("");
    const snapshot = await authModel.read(command, (value) => getApi().auth(value));
    if (
      command.action === "login" ||
      command.action === "logout" ||
      command.action === "saveCustomProvider" ||
      (command.action === "connectProvider" &&
        snapshot.connectionResult?.status === "connected") ||
      command.action === "refreshProviderModels" ||
      command.action === "deleteCustomProvider"
    )
      void modelConfig.refresh().catch(failure);
    return snapshot;
  }
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      await loadDesktopStartup({
        health: async () => setHealth(await getApi().getHealth()),
        workspace: () => refreshWorkspace({ action: "list" }, false),
        state: () => agentAction({ action: "state" }),
        config: () => modelConfig.refresh(),
        experts: () => agentAction({ action: "experts" }),
        orchestration: () => orchestrationAction({ action: "list" }),
        scheduled: refreshScheduledTasks,
        auth: () => authAction({ action: "list" }),
        notifications: () => notificationAction({ action: "snapshot" }),
        failure,
      });
      setReady(true);
      if (mounted.current) void getApi().reportStartupReady?.().catch(() => undefined);
      void refreshDoctorSnapshot();
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  }
  async function workspaceAction(command: WorkspaceCommand) {
    if (isSessionOpenCommand(command)) {
      navigation.current++;
      epoch.current++;
    }
    // open/list/preview 是高频导航；busy 会锁输入框并多一次整壳重渲染，
    // 长会话切换时体感卡顿更明显。归档/删除等破坏性操作仍用 busy。
    const light = isLightWorkspaceCommand(command);
    if (!light) setBusy(true);
    setError("");
    try {
      return await refreshWorkspace(command);
    } catch (error) {
      if (command.action === "clearHistory") throw error;
      failure(error);
    } finally {
      if (!light) setBusy(false);
    }
  }
  /** Enter the draft composer.
   * - 无参：使用设置里的默认项目。
   * - 传 cwd：直接绑定该文件夹。
   * - 传 true：强制打开系统目录选择器。
   * - 传 null：显式要求不绑定文件夹的普通会话草稿（不回显也不弹选择器），
   *   供「从会话派生新对话」这类明确要未绑定草稿的调用方使用。
   * 换了绑定目标时把未发送的草稿文本带到新 key，避免换文件夹丢字。
   * 显式传入 expertId 时覆盖当前草稿专家。 */
  async function startDraft(
    cwdOrPick?: string | true | null,
    expertId?: string | null,
  ) {
    setError("");
    try {
      let chosen: string | null;
      if (cwdOrPick === true) {
        chosen = await folderTrust.chooseDirectory();
        if (!chosen) return;
      } else if (cwdOrPick === null || typeof cwdOrPick === "string")
        chosen = cwdOrPick;
      else {
        const target = workspace.preferences.defaultProject;
        if (target.kind === "named") {
          const project = projectModel.stateStore.getState().items.find(
            (item) => item.id === target.projectId,
          );
          if (!project)
            throw new Error("默认项目已被移除，请在设置中重新选择。 ");
          await startDraftProject(project.id, project.cwd);
          return;
        }
        chosen = target.kind === "directory" ? target.cwd : null;
      }
      await switchDraft({
        cwd: chosen,
        projectId: null,
        expertId: expertId !== undefined ? expertId : (draft?.expertId ?? null),
        unbound: chosen === null,
      });
    } catch (error) {
      failure(error);
    }
  }
  /** 进入命名项目的草稿：项目已绑定文件夹时草稿继承该目录（发送后
   * 会话落在项目文件夹里且归组到项目），未绑定时为纯容器草稿。
   * 刚创建完的项目可传入 cwd，避免等 React 状态刷新。 */
  async function startDraftProject(projectId: string, cwd?: string | null) {
    setError("");
    try {
      const project = projectModel.stateStore.getState().items.find(
        (item) => item.id === projectId,
      );
      await switchDraft({
        cwd: cwd !== undefined ? cwd : (project?.cwd ?? null),
        projectId,
        expertId: draft?.expertId ?? null,
        unbound: false,
      });
    } catch (error) {
      failure(error);
    }
  }
  /** 草稿换绑定：文本随 key 整体迁移（附件/模式/策略由 useSubmission
   * 的草稿态迁移同步处理，两者构成一次原子换绑）。 */
  function switchDraft(next: {
    cwd: string | null;
    projectId: string | null;
    expertId: string | null;
    unbound: boolean;
  }, navigate = true) {
    setDraftEpoch((value) => value + 1);
    const nextKey = draftKey(next.cwd, next.projectId, next.unbound);
    const previousDraft = draftRef.current;
    const previousKey = previousDraft
      ? draftKey(previousDraft.cwd, previousDraft.projectId, previousDraft.unbound)
      : null;
    if (previousKey && previousKey !== nextKey) {
      // 草稿换绑定时文本整体随草稿迁移。
      drafts.current = moveKeyedEntry(drafts.current, previousKey, nextKey);
      updateDraft(nextKey, drafts.current[nextKey] ?? "", { sync: true });
    }
    if (navigate) {
      navigation.current++;
      epoch.current++;
      modeRef.current = "work";
      setWorkspaceMode("work");
    }
    draftRef.current = next;
    setDraft(next);
  }
  /** 项目事后绑定/换绑工作目录（codex 式：绑定是项目属性，不挡创建）。
   * 打开系统目录选择器，取消则不改动。 */
  async function bindProjectFolder(projectId: string) {
    setBusy(true);
    setError("");
    try {
      const chosen = await folderTrust.chooseDirectory();
      if (!chosen) return;
      await refreshWorkspace({
        action: "bindProjectFolder",
        projectId,
        cwd: chosen,
      });
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  }
  /** 解除项目的工作目录绑定：项目退回纯会话容器。 */
  async function unbindProjectFolder(projectId: string) {
    setError("");
    try {
      await refreshWorkspace({
        action: "bindProjectFolder",
        projectId,
        cwd: null,
      });
    } catch (error) {
      failure(error);
    }
  }
  /** “添加项目”：只把选中的文件夹登记进项目列表，不创建会话。
   * 空项目行提供“开始新对话”入口，发第一条消息后才物化会话。 */
  async function addProject() {
    setError("");
    try {
      const chosen = await folderTrust.chooseDirectory();
      if (chosen) await workspaceAction({ action: "addProject", cwd: chosen });
    } catch (error) {
      failure(error);
    }
  }
  /** “新建项目”：可选源文件夹；名称留空绑定所选/当前目录，填写则创建文件夹。
   * 返回刚创建的项目，便于把当前草稿立刻归入其中。 */
  async function createProject(
    name: string,
    cwd?: string | null,
  ): Promise<NamedProject | undefined> {
    setError("");
    const snapshot = await refreshWorkspace({
      action: "createProject",
      name,
      chatWork: workspaceMode === "chat" ? 1 : 2,
      ...(cwd ? { cwd } : {}),
    });
    return snapshot.namedProjects.find(project => project.id === snapshot.createdProjectId);
  }
  /** 草稿换绑定到指定目标（项目选择器）：projectId 优先（命名项目，
   * 含未绑目录的纯容器），否则绑定目录（unbound: true 不升格成项目）。
   * 两者都空表示清除已选目录，回到未绑定草稿。
   * 文本/附件等草稿态随 key 整体迁移。 */
  function switchDraftBinding(cwd: string | null, projectId: string | null) {
    if (!draft) return;
    if (projectId) {
      const project = projectModel.stateStore.getState().items.find(
        (item) => item.id === projectId,
      );
      switchDraft({
        cwd: project?.cwd ?? cwd ?? null,
        projectId,
        expertId: draft.expertId,
        unbound: false,
      });
    } else if (cwd) {
      switchDraft({
        cwd,
        projectId: null,
        expertId: draft.expertId,
        unbound: true,
      });
    } else {
      switchDraft({
        cwd: null,
        projectId: null,
        expertId: draft.expertId,
        unbound: true,
      });
    }
  }
  /** 给「最近」会话绑定工作文件夹：显式 cwd 走项目选择器，缺省打开
   * 系统目录选择器。 */
  async function grantSessionFolder(sessionId: string, cwd?: string) {
    setBusy(true);
    setError("");
    try {
      let chosen = cwd ?? null;
      if (!chosen) {
        chosen = await folderTrust.chooseDirectory();
        if (!chosen) return;
      }
      await refreshWorkspace({
        action: "grantFolder",
        sessionId,
        cwd: chosen,
      });
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  }
  function resumeDraft(
    cwd: string | null,
    projectId?: string | null,
    expertId?: string | null,
    unbound = cwd === null && !projectId,
  ) {
    // 回滚草稿保留发送时的专家选择：专家冻结随 prompt 命令写在被放弃的
    // 会话上，草稿本身从未丢失这个选择，不应在失败回滚时被重置。
    setDraft({
      cwd,
      projectId: projectId ?? null,
      expertId: expertId ?? null,
      unbound,
    });
  }
  function exitDraft() {
    setDraft(null);
  }
  /** 主动拉取一次最新工作区快照；失败静默（事件驱动的刷新会兜底）。
   * 供「命令已在 worker 改了工作区偏好、但命令结果不携带快照」的场景
   * 使用，例如发送草稿后专家快照已冻结而渲染层还停在 materialize 时刻。 */
  function syncWorkspace() {
    return refreshWorkspace().catch(() => {});
  }
  /** Turn the draft into a real session at send time. cwd 为 null 创建
   * 不绑定文件夹的普通会话；unbound 且带 cwd 时授权给「最近」对话。
   * projectId 指向命名项目。 */
  function materialize(
    cwd: string | null,
    projectId?: string | null,
    unbound?: boolean,
  ) {
    return refreshWorkspace({
      action: "create",
      cwd,
      ...(projectId ? { projectId } : {}),
      ...(unbound && cwd ? { unbound: true } : {}),
    });
  }
  function startChatDraft(groupId: string | null = null) {
    navigation.current++;
    epoch.current++;
    setError("");
    const next = { id: crypto.randomUUID(), groupId };
    chatDraftRef.current = next;
    chatActiveKey.current = chatDraftKey(next.id);
    modeRef.current = "chat";
    setWorkspaceMode("chat");
    setChatDraft(next);
  }
  function restoreChatDraft(next: ChatDraft, sessionId?: string) {
    if (
      modeRef.current !== "chat" ||
      !canRestoreChatDraft(chatActiveKey.current, next.id, sessionId)
    )
      return;
    navigation.current++;
    epoch.current++;
    chatDraftRef.current = next;
    chatActiveKey.current = chatDraftKey(next.id);
    setChatDraft(next);
  }
  function exitChatDraft() {
    chatDraftRef.current = null;
    setChatDraft(null);
  }
  async function materializeChat(
    groupId: string | null = null,
    sourceDraftId = chatDraftRef.current?.id,
    onCreated?: (sessionId: string) => void,
  ): Promise<Workspace> {
    const nav = navigation.current;
    const snapshot = await getApi().workspace({
      action: "createChat",
      ...(groupId ? { groupId } : {}),
    });
    // Identify this caller's own new session explicitly. `snapshot.current`
    // is the shared, last-writer-wins currentSessionId, so two concurrent
    // new-chat requests could otherwise both resolve to the same session.
    const created = snapshot.sessions.find(
      (session) => session.id === snapshot.createdSessionId,
    );
    if (!created) throw new Error("Chat creation failed");
    onCreated?.(created.id);
    if (!mounted.current) return snapshot;
    const activate =
      nav === navigation.current &&
      modeRef.current === "chat" &&
      sourceDraftId &&
      canActivateMaterializedChat(chatActiveKey.current, sourceDraftId);
    if (activate) {
      selectedId.current = created.id;
      chatActiveKey.current = selectedId.current;
      // Exit with the open snapshot; exposing the previous Work session here
      // makes mode readiness hide the Chat page while the read is pending.
      lastSessions.current.chat = selectedId.current;
    }
    // The command snapshot may predate another creation, archive, deletion or
    // preference change. Never merge it into current facts. Resample through
    // the same ordering/navigation gate as every other workspace read.
    if (activate)
      await refreshWorkspace({ action: "open", sessionId: created.id }).catch(
        (error) => {
          if (nav === navigation.current && chatActiveKey.current === created.id)
            exitChatDraft();
          failure(error);
        },
      );
    else await refreshWorkspace().catch(failure);
    return snapshot;
  }
  async function activateWorkspaceMode(kind: SessionKind) {
    if (kind === modeRef.current) return;
    const nav = ++navigation.current;
    epoch.current++;
    modeRef.current = kind;
    setWorkspaceMode(kind);
    if (!mounted.current || nav !== navigation.current) return;
    if (kind === "chat" && chatDraftRef.current) {
      chatActiveKey.current = chatDraftKey(chatDraftRef.current.id);
      return;
    }
    if (kind === "work" && draft) return;
    const id = lastSessions.current[kind];
    if (id && workspace.sessions.some((s) => s.id === id))
      await workspaceAction({ action: "open", sessionId: id });
    else if (kind === "chat") startChatDraft();
    else await startDraft();
  }
  /** Remove a session that never received a message (send failed). */
  function discardSession(sessionId: string) {
    return refreshWorkspace({ action: "discard", sessionId });
  }
  /** Create a session right away; used when attachments are added before any
   * conversation exists: explicit cwd, else the current session's folder,
   * else the default folder, else a directory picker. */
  async function create(cwdOrPick?: string | true) {
    setBusy(true);
    setError("");
    try {
      const pick = cwdOrPick === true;
      const cwd =
        typeof cwdOrPick === "string"
          ? cwdOrPick
          : !pick
            ? (workspace.current?.summary.cwd ?? workspace.defaultCwd)
            : undefined;
      const chosen = cwd ?? (await folderTrust.chooseDirectory());
      if (chosen)
        return await refreshWorkspace({ action: "create", cwd: chosen });
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  }
  async function restart() {
    setBusy(true);
    try {
      agentLifetime.current++;
      agentModel.reset();
      await getApi().restartWorker();
      setCrashed(false);
      await refresh();
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    modelConfig.activate();
    let active = true;
    void getApi().keepAwakeRead().then(snapshot => {
      if (active) keepAwakeModel.applySnapshot(snapshot);
    }, () => undefined);
    notificationLifetime.current++;
    doctorLifetime.current++;
    void refreshDoctorSnapshot();
    void refreshDoctorWorkflow();
    void refreshDoctorAgent();
    void getApi()
      .computerUse({ action: "snapshot", sessionId: null })
      .then((result) => {
        if (active && result.kind === "snapshot")
          computerUseModel.apply(result.snapshot);
      })
      .catch(() => undefined);
    const unsubscribe = projectModel.subscribe(getApi(), (event) => {
      if (
        event.type === "notificationsChanged" ||
        event.type === "notificationActivated"
      )
        void notificationAction({ action: "snapshot" }).catch(failure);
      if (event.type === "doctorChanged") {
        void queryClient.invalidateQueries({ queryKey: ["doctor", "events"] });
        void refreshDoctorSnapshot();
        void refreshDoctorWorkflow();
        void refreshDoctorAgent();
      }
      if (event.type === "agent") applyAgentPayload(event.state, undefined, event.publicationRef);
      if (event.type === "orchestration") applyOrchestration(event.snapshot);
      if (event.type === "agentRemoved") agentModel.remove(event.sessionId);
      if (event.type === "auth") authModel.applySnapshot(event.snapshot);
      if (event.type === "modelConfigChanged") void modelConfig.refresh().catch(failure);
      if (event.type === "mcpConfigChanged") void refreshMcpSettings(queryClient).catch(failure);
      if (event.type === "skillsChanged") void refreshSkills(queryClient).catch(failure);
      if (event.type === "scheduledTasksChanged")
        void refreshScheduledTasks().catch(failure);
      if (event.type === "workspaceChanged") scheduleWorkspaceSync();
      if (event.type === "focusSession")
        void refreshWorkspace({
          action: "open",
          sessionId: event.sessionId,
        }).catch(failure);
      if (event.type === "computerUse") computerUseModel.apply(event.snapshot);
      if (event.type === "keepAwakeChanged") keepAwakeModel.applySnapshot(event.snapshot);
      if (event.type === "workerError") {
        setCrashed(true);
        setError(event.message);
        agentModel.fail(event.message);
      }
    });
    void refresh();
    return () => {
      active = false;
      mounted.current = false;
      modelConfig.dispose();
      authModel.dispose();
      agentLifetime.current++;
      doctorLifetime.current++;
      unsubscribe();
      clearTimeout(workspaceSyncTimer.current);
      workspaceSyncTimer.current = undefined;
      workspaceDirty.current = false;
    };
  }, [keepAwakeModel]);
  const currentId = workspace.current?.summary.id;
  return {
    review: (command: ReviewCommand) => getApi().review(command),
    ...desktopFileBridge(getApi),
    chooseDirectory: folderTrust.chooseDirectory,
    projectFolderAccess: folderTrust.projectFolderAccess,
    folderTrustDialog: folderTrust.dialog,
    bindChatAttachments: (draftId: string, sessionId: string, ids: string[]) =>
      getApi().bindChatAttachments(draftId, sessionId, ids),
    chooseAttachments: (limit?: number, owner?: ChatAttachmentOwner) =>
      getApi().chooseAttachments(limit, owner),
    dropAttachments: (
      files: File[],
      limit?: number,
      owner?: ChatAttachmentOwner,
    ) => getApi().dropAttachments(files, limit, owner),
    dropItems: (
      files: File[],
      limit?: number,
      owner?: ChatAttachmentOwner,
      existingFolderIds?: string[],
    ) => getApi().dropItems(files, limit, owner, existingFolderIds),
    pasteAttachments: (
      files: File[],
      limit?: number,
      owner?: ChatAttachmentOwner,
    ) => getApi().pasteAttachments(files, limit, owner),
    revealAttachment: (request: AttachmentPreviewRequest) => getApi().revealAttachment(request),
    previewAttachment: (request: AttachmentPreviewRequest) =>
      getApi().previewAttachment(request),
    previewPendingAttachment: (request: PendingAttachmentPreviewRequest) =>
      getApi().previewPendingAttachment(request),
    previewGeneratedImage: (request: GeneratedImagePreviewRequest) =>
      getApi().previewGeneratedImage(request),
    saveGeneratedImage: (request: GeneratedImagePreviewRequest) =>
      getApi().saveGeneratedImage(request),
    computerUse: (command: ComputerUseUiCommand) =>
      getApi().computerUse(command),
    diagnosticsQueueInteraction: (observation: Parameters<NonNullable<DesktopBridge["diagnosticsQueueInteraction"]>>[0]) =>
      getApi().diagnosticsQueueInteraction?.(observation),
    computerUseStore: computerUseModel.stateStore,
    openExternal: (url: string) => getApi().openExternal(url),
    openAgentDirectory: () => getApi().openAgentDirectory(),
    openLogDirectory: () => getApi().openLogDirectory(),
    revealInFolder: (path: string) => getApi().revealInFolder(path),
    workspace,
    keepAwakeRetry: () => getApi().keepAwakeRetry(),
    projectStore: projectModel.stateStore,
    agentStore: agentModel.stateStore,
    transcriptReading,
    orchestrations,
    scheduledTasks,
    notificationStore: notificationModel.stateStore,
    keepAwakeStore: keepAwakeModel.stateStore,
    notificationAction,
    doctorStore: doctorModel.stateStore,
    doctorAction,
    doctorRead: (read: DoctorRead) => getApi().doctorRead(read),
    refreshDoctorSnapshot,
    doctorWorkflowStore: doctorWorkflowModel.stateStore,
    doctorWorkflowAction,
    doctorWorkflowRead: (read: DoctorWorkflowRead) => getApi().doctorWorkflowRead(read),
    refreshDoctorWorkflow,
    doctorAgentStore: doctorAgentModel.stateStore,
    doctorAgentAction,
    doctorAgentReportRead: (read: DoctorAgentReportRead) => getApi().doctorAgentReportRead(read),
    refreshDoctorAgent,
    workflow: currentId
      ? (() => {
          const snapshots = Object.values(orchestrations).filter(
            (snapshot) => snapshot.workflow.rootSessionId === currentId,
          );
          return (
            snapshots.find((snapshot) =>
              ["running", "waiting_input", "stopping"].includes(
                snapshot.workflow.status,
              ),
            ) ??
            snapshots.sort((left, right) =>
              right.workflow.updatedAt.localeCompare(left.workflow.updatedAt),
            )[0]
          );
        })()
      : undefined,
    config: config && {
      ...config,
      ...(draft
        ? workspace.newSessionPermissions
        : workspace.current?.summary.permissions),
    },
    experts,
    authStore: authModel.stateStore,
    health,
    error, errorDiagnostic,
    busy,
    crashed,
    ready,
    workspaceReady,
    getDraft,
    draftEpoch,
    updateDraft,
    agentAction,
    orchestrationAction,
    scheduledTaskAction,
    authAction,
    workspaceAction,
    workspaceMode,
    chatDraft,
    startChatDraft,
    restoreChatDraft,
    exitChatDraft,
    materializeChat,
    activateWorkspaceMode,
    getChatActiveKey: () =>
      modeRef.current === "chat" ? chatActiveKey.current : "",
    draft,
    startDraft,
    grantSessionFolder,
    switchDraftBinding,
    setDraftExpert: (expertId: string | null) => {
      setDraft((current) => (current ? { ...current, expertId } : current));
    },
    addProject,
    bindProjectFolder,
    createProject,
    startDraftProject,
    unbindProjectFolder,
    resumeDraft,
    exitDraft,
    syncWorkspace,
    materialize,
    discardSession,
    create,
    restart,
    refresh,
    failure,
  };
}

export type DesktopController = ReturnType<typeof useDesktop>;
