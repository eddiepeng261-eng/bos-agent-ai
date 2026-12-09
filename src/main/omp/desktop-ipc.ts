import { registerSiteIconIpc } from "../site-icons/ipc";
import { registerDesktopFileIpc } from "./desktop-file-ipc.js";
import {
  skillCommandSchema,
  skillResultSchema,
  type SkillCommand,
  type SkillResult,
} from "../../shared/skills";
import { type ChatAttachmentOwner } from "../../shared/chat.js";
import { parseUserFacingError } from "../../shared/user-error.js";
import {
  conversationSearchRequestSchema,
  conversationSearchCancelSchema,
  conversationSearchResponseSchema,
} from "../../shared/conversation-search.js";
import { guardChatAgentCommand } from "./chat-guards.js";
import { IPC_CHANNELS } from "../../shared/channels.js";
import {
  MAX_ATTACHMENTS,
  type FileAttachment,
  type AttachmentPreview,
  type DropItemsResult,
} from "../../shared/attachments.js";
import {
  agentCommandSchema,
  agentResultSchema,
  type AgentCommand,
  type AgentResult,
} from "../../shared/agent.js";
import {
  authCommandSchema,
  authSnapshotSchema,
  type AuthCommand,
  type AuthSnapshot,
} from "../../shared/auth-types.js";
import {
  computerUseUiCommandSchema,
  computerUseUiResultSchema,
  emptyComputerUseSnapshot,
  type ComputerUseUiCommand,
  type ComputerUseUiResult,
} from "../../shared/computer-use.js";
import { resolveSupportedLocale } from "../../shared/locale.js";
import {
  orchestrationCommandSchema,
  orchestrationResultSchema,
  type OrchestrationCommand,
  type OrchestrationResult,
} from "../../shared/orchestration.js";
import {
  healthSchema,
  localeSchema,
  type DesktopHealth,
} from "../../shared/protocol.js";
import { reviewCommandSchema } from "../../shared/review.js";
import {
  scheduledTaskCommandSchema,
  scheduledTaskResultSchema,
  type ScheduledTaskCommand,
  type ScheduledTaskResult,
} from "../../shared/scheduled.js";
import {
  workspaceCommandSchema,
  workspaceSchema,
  type ThemePreference,
  type Workspace as WorkspaceSnapshot,
} from "../../shared/workspace.js";
import {
  isTrustedOmpIpcSender,
  type OmpIpcInvokeEvent,
  type OmpIpcMain,
  type OmpIpcWindow,
} from "../ipc.js";
import type { OmpDesktopProjection } from "./desktop-projection.js";
import { z } from "zod";
import {
  notificationCommandSchema,
  notificationResultSchema,
  emptyNotificationSnapshot,
  type NotificationCommand,
  type NotificationResult,
} from "../../shared/notifications.js";
import { realpath, stat } from "node:fs/promises";
import type { KeepAwakeService } from "../keep-awake/service";
import {
  proxyCommandSchema,
  proxyTestResultSchema,
  type ProxyCommand,
  type ProxyTestResult,
} from "../../shared/proxy.js";

export function registerOmpDesktopIpc(dependencies: {
  ipcMain: OmpIpcMain;
  notifications?: (command: NotificationCommand) => Promise<NotificationResult>;
  notificationTargetsChanged?: () => void;
  getWindow: () => OmpIpcWindow | undefined;
  projection: OmpDesktopProjection;
  getDiagnosticsWindow?: () => OmpIpcWindow | undefined;
  openDebugTraceWindow?: () => void;
  clearHistory?: () => Promise<WorkspaceSnapshot>;
  getHealth: () => DesktopHealth;
  getSystemLocale: () => string;
  skills?: (command: SkillCommand) => Promise<SkillResult>;
  chooseDirectory: () => Promise<string | null>;
  suggestProjectFiles?: (cwd: string, path?: string) => Promise<unknown>;
  readProjectFilePreview?: (cwd: string, path: string) => Promise<unknown>;
  auth: (command: AuthCommand) => Promise<AuthSnapshot>;
  agent: (command: AgentCommand) => Promise<AgentResult>;
  orchestration?: (
    command: OrchestrationCommand,
  ) => Promise<OrchestrationResult>;
  computerUse?: (command: ComputerUseUiCommand) => Promise<ComputerUseUiResult>;
  proxyTest?: (command: ProxyCommand) => Promise<ProxyTestResult>;
  scheduledTasks?: (
    command: ScheduledTaskCommand,
  ) => Promise<ScheduledTaskResult>;
  presentAgent?: (result: AgentResult) => AgentResult;
  presentWorkspace?: (
    result: WorkspaceSnapshot,
  ) => WorkspaceSnapshot | Promise<WorkspaceSnapshot>;
  applyTheme?: (theme: ThemePreference) => void;
  attachments: {
    selectPending(
      limit: number,
      owner?: ChatAttachmentOwner,
    ): Promise<FileAttachment[]>;
    stagePaths(
      paths: string[],
      limit: number,
      owner?: ChatAttachmentOwner,
    ): Promise<FileAttachment[]>;
    stageMixed?(
      paths: string[],
      limit: number,
      owner?: ChatAttachmentOwner,
      existingFolderIds?: string[],
    ): Promise<DropItemsResult>;
    pastePending(
      items: unknown[],
      limit: number,
      owner?: ChatAttachmentOwner,
    ): Promise<FileAttachment[]>;
    bindChatAttachments?(
      draftId: string,
      sessionId: string,
      ids: string[],
    ): void;
    rollbackChatAttachments?(sessionId: string): Promise<void>;
    preview(
      sessionId: string,
      attachment: FileAttachment,
    ): Promise<AttachmentPreview>;
    resolveForReveal?(
      sessionId: string,
      attachment: FileAttachment,
    ): Promise<string>;
    previewStaged?(
      attachment: FileAttachment,
      sessionId?: string,
    ): Promise<AttachmentPreview>;
  };
  nativeHost?: {
    openAgentDirectory(): Promise<void>;
    openLogDirectory(): Promise<void>;
    revealInFolder(path: string): Promise<void>;
    openExternal(url: string): Promise<void>;
    restart(): Promise<void>;
  };
  chooseGeneratedImagePath?: (
    defaultName: string,
    extension: string,
  ) => Promise<string | null>;
  getDesktopDirectory?: () => string;
  keepAwake?: KeepAwakeService;
}): void {
  function trusted(event: OmpIpcInvokeEvent): void {
    if (!isTrustedOmpIpcSender(event, dependencies.getWindow()))
      throw new Error("Unauthorized IPC request");
  }
  dependencies.ipcMain.handle(IPC_CHANNELS.keepAwakeRead, (event) => {
    trusted(event);
    return dependencies.keepAwake?.snapshot() ?? { revision: 0, status: "unsupported" };
  });
  dependencies.ipcMain.handle(IPC_CHANNELS.keepAwakeRetry, (event) => {
    trusted(event);
    return dependencies.keepAwake?.retry() ?? { revision: 0, status: "unsupported" };
  });
  function trustedLocale(event: OmpIpcInvokeEvent): void {
    if (
      !isTrustedOmpIpcSender(event, dependencies.getWindow()) &&
      !isTrustedOmpIpcSender(event, dependencies.getDiagnosticsWindow?.())
    )
      throw new Error("Unauthorized IPC request");
  }
  function unsupported(action: string): never {
    throw new Error(`${action} is not available in the OMP desktop bridge yet`);
  }
  dependencies.ipcMain.handle(
    IPC_CHANNELS.notifications,
    async (event, raw) => {
      trusted(event);
      const command = notificationCommandSchema.parse(raw);
      if (dependencies.notifications)
        return notificationResultSchema.parse(
          await dependencies.notifications(command),
        );
      if (command.action === "snapshot")
        return { snapshot: emptyNotificationSnapshot() };
      return unsupported("Notifications");
    },
  );
  async function agentCommand(raw: unknown): Promise<AgentCommand> {
    const command = agentCommandSchema.parse(raw);
    if ("sessionId" in command && command.sessionId) {
      const record = await dependencies.projection.index.get(command.sessionId);
      if (!record) throw new Error("Session was not found");
      return guardChatAgentCommand(command, record.kind);
    }
    return command;
  }
  async function rejectChatTarget(command: object): Promise<void> {
    if (
      "sessionId" in command &&
      typeof command.sessionId === "string" &&
      (await dependencies.projection.index.get(command.sessionId))?.kind ===
        "chat"
    )
      throw new Error("聊天不支持此工作能力。");
    if (
      "sourceSessionId" in command &&
      typeof command.sourceSessionId === "string" &&
      (await dependencies.projection.index.get(command.sourceSessionId))
        ?.kind === "chat"
    )
      throw new Error("Chat cannot start scheduled work");
    if (
      "rootSessionId" in command &&
      typeof command.rootSessionId === "string" &&
      (await dependencies.projection.index.get(command.rootSessionId))?.kind ===
        "chat"
    )
      throw new Error("聊天不支持此工作能力。");
    if (
      "config" in command &&
      command.config &&
      typeof command.config === "object"
    )
      await rejectChatTarget(command.config);
  }
  async function executeAgent(raw: unknown) {
    const command = await agentCommand(raw);
    try {
      const result = await dependencies.agent(command);
      return agentResultSchema.parse(
        dependencies.presentAgent?.(result) ?? result,
      );
    } catch (error) {
      const detail = parseUserFacingError(error);
      if (detail) return { error: detail };
      throw error;
    }
  }
  dependencies.ipcMain.handle(
    IPC_CHANNELS.bindChatAttachments,
    async (event, raw) => {
      trusted(event);
      const input = z
        .object({
          draftId: z.string().uuid(),
          sessionId: z.string().uuid(),
          ids: z.array(z.string().uuid()).max(MAX_ATTACHMENTS),
        })
        .strict()
        .parse(raw);
      const workspace = await dependencies.projection.workspace({
        action: "list",
      });
      const session = workspace.sessions.find(
        (item) => item.id === input.sessionId,
      );
      if (!session || session.kind !== "chat" || session.messageCount !== 0)
        throw new Error("只能认领到新建的空聊天。");
      if (!dependencies.attachments.bindChatAttachments)
        throw new Error("Chat attachments unavailable");
      dependencies.attachments.bindChatAttachments(
        input.draftId,
        input.sessionId,
        input.ids,
      );
    },
  );

  dependencies.ipcMain.handle(IPC_CHANNELS.skills, async (event, raw) => {
    trusted(event);
    if (!dependencies.skills) throw new Error("Skill management unavailable");
    return skillResultSchema.parse(
      await dependencies.skills(skillCommandSchema.parse(raw)),
    );
  });
  dependencies.ipcMain.handle(IPC_CHANNELS.health, (event) => {
    trusted(event);
    const result = dependencies.getHealth();
    healthSchema.parse({
      status: result.status,
      workerPid: result.workerPid,
      capabilities: result.capabilities,
    });
    return result;
  });
  dependencies.ipcMain.handle(IPC_CHANNELS.locale, async (event) => {
    trustedLocale(event);
    const preference = await dependencies.projection.localePreference();
    const systemLocale = dependencies.getSystemLocale();
    return localeSchema.parse({
      preference,
      resolved: resolveSupportedLocale(preference, systemLocale),
      systemLocale,
    });
  });
  dependencies.ipcMain.handle(IPC_CHANNELS.debugTraceOpenWindow, (event) => {
    trusted(event);
    dependencies.openDebugTraceWindow?.();
  });
  registerSiteIconIpc(dependencies);

  let clearingHistory = false;
  let workspaceCommands = 0;
  dependencies.ipcMain.handle(IPC_CHANNELS.workspace, async (event, raw) => {
    trusted(event);
    const command = workspaceCommandSchema.parse(raw);
    if (clearingHistory || (command.action === "clearHistory" && workspaceCommands))
      throw new Error("仍有任务未结束，请先停止任务后重试");
    if (command.action === "clearHistory") clearingHistory = true;
    workspaceCommands++;
    try {
    const rawSnapshot =
      command.action === "clearHistory"
        ? await (dependencies.clearHistory?.() ??
            Promise.reject(new Error("历史清理不可用。")))
        : await dependencies.projection.workspace(command, {
            skipOutputValidation: true,
          });
    if (
      command.action === "clearHistory" ||
      command.action === "deleteArchived" ||
      command.action === "deleteSdkArchived" ||
      command.action === "deleteWork" ||
      command.action === "deleteSdkWork" ||
      command.action === "deleteChat" ||
      command.action === "deleteSdkChat" ||
      command.action === "deleteChatGroup" ||
      command.action === "discard"
    ) {
      try {
        dependencies.notificationTargetsChanged?.();
      } catch {
        /* Auxiliary notification cleanup cannot fail workspace changes. */
      }
    }
    if (command.action === "discard")
      await dependencies.attachments.rollbackChatAttachments?.(
        command.sessionId,
      );
    const presented = await dependencies.presentWorkspace?.(rawSnapshot);
    const snapshot = workspaceSchema.parse(presented ?? rawSnapshot);
    if (command.action === "setTheme")
      dependencies.applyTheme?.(snapshot.theme);
    if (command.action !== "list" && command.action !== "sdkHistoryBefore") {
      dependencies.getWindow()?.webContents.send(IPC_CHANNELS.event, {
        type: "workspaceChanged",
        sessionId: snapshot.current?.summary.id ?? "",
        generation: 0,
      });
    }
    return snapshot;
    } finally {
      workspaceCommands--;
      if (command.action === "clearHistory") clearingHistory = false;
    }
  });
  dependencies.ipcMain.handle(
    IPC_CHANNELS.conversationSearchCancel,
    (event, raw) => {
      trusted(event);
      dependencies.projection.cancelConversationSearch(
        conversationSearchCancelSchema.parse(raw),
      );
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.conversationSearch,
    async (event, raw) => {
      trusted(event);
      const request = conversationSearchRequestSchema.parse(raw);
      return conversationSearchResponseSchema.parse(
        await dependencies.projection.searchConversations(request),
      );
    },
  );
  for (const channel of [IPC_CHANNELS.agent, IPC_CHANNELS.control])
    dependencies.ipcMain.handle(channel, async (event, raw) => {
      trusted(event);
      return executeAgent(raw);
    });
  for (const channel of [
    IPC_CHANNELS.orchestration,
    IPC_CHANNELS.controlOrchestration,
  ]) {
    dependencies.ipcMain.handle(channel, async (event, raw) => {
      trusted(event);
      const command = orchestrationCommandSchema.parse(raw);
      await rejectChatTarget(command);
      if (dependencies.orchestration)
        return orchestrationResultSchema.parse(
          await dependencies.orchestration(command),
        );
      if (channel === IPC_CHANNELS.orchestration && command.action === "list")
        return orchestrationResultSchema.parse({ snapshots: [] });
      return unsupported(`Orchestration action ${command.action}`);
    });
  }
  dependencies.ipcMain.handle(
    IPC_CHANNELS.scheduledTasks,
    async (event, raw) => {
      trusted(event);
      const command = scheduledTaskCommandSchema.parse(raw);
      await rejectChatTarget(command);
      if (dependencies.scheduledTasks)
        return scheduledTaskResultSchema.parse(
          await dependencies.scheduledTasks(command),
        );
      if (command.action === "list")
        return scheduledTaskResultSchema.parse({
          tasks: [],
          runs: [],
          projects: [],
          undoableDeletes: [],
        });
      return unsupported(`Scheduled task action ${command.action}`);
    },
  );
  for (const channel of [IPC_CHANNELS.auth, IPC_CHANNELS.controlAuth]) {
    dependencies.ipcMain.handle(channel, async (event, raw) => {
      trusted(event);
      const command = authCommandSchema.parse(raw);
      return authSnapshotSchema.parse(await dependencies.auth(command));
    });
  }
  dependencies.ipcMain.handle(IPC_CHANNELS.proxy, async (event, raw) => {
    trusted(event);
    const command = proxyCommandSchema.parse(raw);
    if (!dependencies.proxyTest) return unsupported("Proxy test");
    return proxyTestResultSchema.parse(await dependencies.proxyTest(command));
  });
  registerDesktopFileIpc(dependencies, trusted);
  dependencies.ipcMain.handle(IPC_CHANNELS.computerUse, async (event, raw) => {
    trusted(event);
    const command = computerUseUiCommandSchema.parse(raw);
    await rejectChatTarget(command);
    if (dependencies.computerUse)
      return computerUseUiResultSchema.parse(
        await dependencies.computerUse(command),
      );
    if (command.action === "snapshot")
      return computerUseUiResultSchema.parse({
        kind: "snapshot",
        snapshot: emptyComputerUseSnapshot(command.sessionId),
      });
    if (command.action === "layout" && !command.visible)
      return computerUseUiResultSchema.parse({ kind: "ok" });
    return unsupported("Computer Use");
  });
  dependencies.ipcMain.handle(IPC_CHANNELS.review, async (event, raw) => {
    trusted(event);
    const command = reviewCommandSchema.parse(raw);
    await rejectChatTarget(command);
    return dependencies.projection.review(command);
  });
  for (const [channel, action] of [
    [IPC_CHANNELS.openAgentDirectory, "openAgentDirectory"],
    [IPC_CHANNELS.openLogDirectory, "openLogDirectory"],
    [IPC_CHANNELS.restartWorker, "restart"],
  ] as const) {
    dependencies.ipcMain.handle(channel, async (event, ...args) => {
      trusted(event);
      if (args.length) throw new Error("Invalid directory or restart request");
      if (!dependencies.nativeHost) return unsupported(channel);
      await dependencies.nativeHost[action]();
    });
  }
  dependencies.ipcMain.handle(
    IPC_CHANNELS.openExternal,
    async (event, raw, ...extra) => {
      trusted(event);
      if (
        extra.length ||
        typeof raw !== "string" ||
        raw.length < 1 ||
        raw.length > 2048
      )
        throw new Error("Invalid link request");
      // 非法链接按请求错误处理，避免 URL TypeError 透传到界面。
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        throw new Error("Invalid link request");
      }
      if (!["http:", "https:"].includes(url.protocol))
        throw new Error("Only HTTP links may be opened");
      if (!dependencies.nativeHost) return unsupported("openExternal");
      await dependencies.nativeHost.openExternal(url.toString());
    },
  );
  dependencies.ipcMain.handle(
    IPC_CHANNELS.revealInFolder,
    async (event, raw, ...extra) => {
      trusted(event);
      if (
        extra.length ||
        typeof raw !== "string" ||
        raw.length < 1 ||
        raw.length > 4096
      )
        throw new Error("Invalid directory request");
      const path = await realpath(raw);
      if (!(await stat(path)).isDirectory())
        throw new Error("Workspace directory is unavailable");
      const workspace = await dependencies.projection.workspace({
        action: "list",
      });
      const allowed = [
        ...workspace.sessions,
        ...workspace.archivedSessions,
      ].map((item) => item.cwd);
      allowed.push(
        ...workspace.projects,
        ...workspace.namedProjects.flatMap((item) =>
          item.cwd ? [item.cwd] : [],
        ),
      );
      if (workspace.defaultCwd) allowed.push(workspace.defaultCwd);
      const canonical = await Promise.all(
        allowed.map((item) => realpath(item).catch(() => null)),
      );
      if (!canonical.includes(path))
        throw new Error("Workspace directory was not selected or authorized");
      if (!dependencies.nativeHost) return unsupported("revealInFolder");
      await dependencies.nativeHost.revealInFolder(path);
    },
  );
}
