import { sdkRuntimeResultSchema } from "./sdk-runtime-result";
import { sdkReadWindowSchema } from "./sdk-message-read";
import { SIDEBAR_PAGE_SIZE } from "./sdk-directory";
import { projectFolderCommandSchemas } from "./project-folder-commands";
import { historyEntrySchema } from "./conversation-history";
export { historyEntrySchema } from "./conversation-history";
import { sdkFeedChangeSchema, sdkConversationListSchema } from "./sdk-conversations";
import { z } from "zod";
import { ProjectLoadStatus, ProjectSource } from "./enums/main";
import { configInputSchema } from "./agent";
import { fileAttachmentSchema, folderAttachmentSchema } from "./attachments";
import { expertIdSchema, expertSnapshotSchema } from "./experts";
import { localePreferenceSchema } from "./locale";
import { executionStrategySchema } from "./orchestration";
import {
  sessionKindSchema,
  chatGroupSchema,
  chatWorkspaceCommands,
} from "./chat";

import {
  localPreferencesSchema,
  localPreferencesPatchSchema,
} from "./settings";
import { READ_TOOL_SET } from "./permissions";

const sessionId = z.string().uuid();
export const themePreferenceSchema = z.enum(["light", "dark", "system"]);
export type ThemePreference = z.infer<typeof themePreferenceSchema>;
export const defaultThemePreference: ThemePreference = "system";
export const linkOpenTargetSchema = z.enum(["browser", "external"]);
export type LinkOpenTarget = z.infer<typeof linkOpenTargetSchema>;
export const defaultLinkOpenTarget: LinkOpenTarget = "browser";
export function resolveLinkOpenTarget(
  value: string | null | undefined,
  href?: string,
): LinkOpenTarget {
  if (href) {
    try {
      const url = new URL(href);
      if (
        url.protocol === "https:" &&
        (url.hostname === "open.feishu.cn" ||
          url.hostname === "open.larksuite.com") &&
        url.pathname === "/page/cli" &&
        url.searchParams.has("user_code")
      )
        return "external";
    } catch {
      // Invalid links are rejected by the selected opener.
    }
  }
  return value === "external" ? "external" : "browser";
}
export const pinTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), sessionId }).strict(),
  z
    .object({
      kind: z.literal("project"),
      projectId: z.string().min(1).max(64),
    })
    .strict(),
  z
    .object({ kind: z.literal("folder"), cwd: z.string().min(1).max(4096) })
    .strict(),
]);
export type PinTarget = z.infer<typeof pinTargetSchema>;
export function pinTargetKey(target: PinTarget): string {
  return target.kind === "session"
    ? `session:${target.sessionId}`
    : target.kind === "project"
      ? `project:${target.projectId}`
      : `folder:${target.cwd}`;
}
export const workspaceCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("selectUiMode"), chatWork: z.union([z.literal(1), z.literal(2)]) }).strict(),
  z
    .object({
      action: z.literal("revokeToolApprovals"),
      sessionId,
      scope: z.enum(["session", "workspace"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("setPreferences"),
      preferences: localPreferencesPatchSchema,
    })
    .strict(),
  z
    .object({ action: z.literal("clearHistory"), confirmed: z.literal(true) })
    .strict(),
  ...chatWorkspaceCommands,
  z
    .object({
      action: z.literal("setPinned"),
      target: pinTargetSchema,
      pinned: z.boolean(),
    })
    .strict(),
  z.object({action:z.literal("openSdkFeed"),feedId:z.string().regex(/^[1-9]\d*$/)}).strict(),
  z.object({action:z.literal("updateSdkFeed"),feedId:z.string().regex(/^[1-9]\d*$/),change:sdkFeedChangeSchema}).strict(),
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("sdkHistoryBefore"), sessionId, cursor: z.string().min(1).max(200) }).strict(),
  z.object({ action: z.literal("refreshProjects") }).strict(),
  z
    .object({
      action: z.literal("clearPendingPrompt"),
      sessionId,
      requestId: z.string().uuid(),
    })
    .strict(),
  // cwd === null 创建「最近」会话：工作目录是应用公共目录（userData/workspace），
  // 与选了文件夹的会话同一套文件工具和审批，只是不升格成项目。
  // unbound: true 且带 cwd：授权给「最近」对话，不升格成项目。
  z
    .object({
      action: z.literal("create"),
      cwd: z.string().min(1).max(4096).nullable(),
      // 命名项目里的会话由 projectId 归组；项目若已绑定文件夹，cwd
      // 可以为 null（继承项目目录）或与项目目录一致。
      projectId: z.string().min(1).max(64).optional(),
      unbound: z.boolean().optional(),
      /** A recoverable configuration Work, not a separate runtime or permission tier. */
      purpose: z.literal("computer-use-setup").optional(),
    })
    .strict(),
  // 给「最近」对话授权一个工作文件夹，不升格成项目。
  z
    .object({
      action: z.literal("grantFolder"),
      sessionId,
      cwd: z.string().min(1).max(4096),
    })
    .strict(),
  // 把「最近」对话切换到某个命名项目：会话 cwd 跟随项目目录并归组到项目。
  z
    .object({
      action: z.literal("grantProjectFolder"),
      sessionId,
      projectId: z.string().min(1).max(64),
    })
    .strict(),
  z
    .object({
      action: z.literal("addProject"),
      cwd: z.string().min(1).max(4096),
    })
    .strict(),
  // 命名项目：可选手动选择源文件夹；名称留空则绑定所选/当前目录，
  // 填写名称则在所选目录（未选则在应用 projects 目录）下创建文件夹。
  z
    .object({
      action: z.literal("createProject"),
      name: z.string().trim().max(120),
      cwd: z.string().min(1).max(4096).optional(),
      chatWork: z.union([z.literal(1), z.literal(2)]).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("renameProject"),
      projectId: z.string().min(1).max(64),
      name: z.string().trim().min(1).max(120),
    })
    .strict(),
  z.object({ action: z.literal("moveWorkProject"), source: z.string().min(1).max(4104), target: z.string().min(1).max(4104), position: z.enum(["before", "after"]) }).strict(),
  z.object({
    action: z.literal("reorderSdkWorkProjects"),
    chatWork: z.literal(2),
    token: z.string().uuid(),
    orderedProjectIds: z.array(z.string().regex(/^[1-9]\d*$/)).min(2).max(SIDEBAR_PAGE_SIZE),
  }).strict(),
  z
    .object({
      action: z.literal("removeNamedProject"),
      projectId: z.string().min(1).max(64),
    })
    .strict(),
  ...projectFolderCommandSchemas,
  z.object({ action: z.literal("discard"), sessionId }).strict(),
  z.object({ action: z.literal("open"), sessionId }).strict(),
  z
    .object({
      action: z.literal("rename"),
      sessionId,
      name: z.string().trim().min(1).max(120),
    })
    .strict(),
  z.object({ action: z.literal("archive"), sessionId }).strict(),
  z.object({ action: z.literal("unarchive"), sessionId }).strict(),
  z.object({ action: z.literal("deleteArchived"), sessionId }).strict(),
  z.object({ action: z.literal("deleteWork"), sessionId }).strict(),
  z.object({ action: z.literal("deleteSdkWork"), feedId: z.string().regex(/^[1-9]\d*$/).max(64) }).strict(),
  z.object({ action: z.literal("deleteSdkArchived"), feedId: z.string().regex(/^[1-9]\d*$/).max(64) }).strict(),
  z
    .object({
      action: z.literal("preview"),
      sessionId,
      entryId: z.string().min(1).max(128).nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("setDefaultCwd"),
      cwd: z.string().min(1).max(4096).nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("setTheme"),
      theme: themePreferenceSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("setLinkOpenTarget"),
      target: linkOpenTargetSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("setLocale"),
      locale: localePreferenceSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("setOnboarding"),
      onboarding: z
        .object({
          completed: z.boolean().optional(),
          step: z.enum(["welcome", "ai", "done"]).optional(),
          firstTask: z.enum(["pending", "active", "skipped", "started"]).optional(),
          firstTaskReplay: z.boolean().optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      action: z.literal("removeProject"),
      cwd: z.string().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      action: z.literal("setExpert"),
      sessionId,
      expertId: expertIdSchema.nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("applyWorktree"),
      sessionId,
    })
    .strict(),
  z
    .object({
      action: z.literal("discardWorktree"),
      sessionId,
    })
    .strict(),
]);
/**
 * `account` and its local mock fields existed in an earlier onboarding flow.
 * Accept them while reading old profiles, then expose only the remaining steps.
 */
export const onboardingStateSchema = z
  .object({
    completed: z.boolean(),
    step: z
      .enum(["welcome", "account", "ai", "done"])
      .transform((step): "welcome" | "ai" | "done" =>
        step === "account" ? "ai" : step,
      ),
    accountEmail: z.string().email().nullable().optional(),
    accountSignedInAt: z.string().nullable().optional(),
    firstTask: z.enum(["pending", "active", "skipped", "started"]).optional(),
    firstTaskReplay: z.boolean().optional(),
  })
  .transform(({ completed, step, firstTask, firstTaskReplay }) => ({
    completed,
    step,
    ...(firstTask ? { firstTask } : {}),
    ...(firstTaskReplay ? { firstTaskReplay: true } : {}),
  }));
export const namedProjectSchema = z.object({
  sourceFolders: z.array(z.string().min(1).max(4096)).max(32).readonly().optional(),
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  createdAt: z.string().datetime(),
  sdkManaged: z.boolean().optional(),
  pinned: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  chatWork: z.union([z.literal(1), z.literal(2)]).optional(),
  /** 事后绑定的项目工作目录（codex 式：创建零摩擦，绑定是项目属性）。
   * null/缺省表示纯会话容器，不指向任何文件夹。 */
  cwd: z.string().max(4096).nullish(),
});
export type NamedProject = z.infer<typeof namedProjectSchema>;
export const sessionWorktreeSchema = z
  .object({
    branch: z.string().min(1).max(256),
    executionCwd: z.string().min(1).max(4096),
  })
  .strict();
export type SessionWorktree = z.infer<typeof sessionWorktreeSchema>;
export const sessionSummarySchema = z.object({
  sdkFeedId: z.string().optional(),
  rememberedApprovals: z
    .object({
      workspacePath: z.string(),
      session: z.array(z.enum(["bash", "write", "edit", "eval"])),
      workspace: z.array(z.enum(["bash", "write", "edit"])),
    })
    .optional(),
  permissions: z
    .object({
      tools: configInputSchema.shape.tools,
      localExecutionAccepted: z.boolean(),
    })
    .optional(),
  kind: sessionKindSchema.default("work"),
  purpose: z.literal("computer-use-setup").optional(),
  chatGroupId: z.string().uuid().nullable().default(null),
  modelSelection: z
    .object({ provider: z.string(), modelId: z.string() })
    .optional(),
  id: sessionId,
  name: z.string(),
  cwd: z.string(),
  /** 不绑定项目的普通会话：侧栏按「最近」平铺。 */
  unbound: z.boolean(),
  /** 已授权本地工作文件夹。未绑定项目也可以为 true；应用私有 agent 目录为 false。 */
  hasWorkspace: z.boolean(),
  /** 「最近」会话落在应用公共目录（不是用户选的文件夹）。 */
  systemWorkspace: z.boolean().optional(),
  /** 并行可写会话的独立 git 检出；cwd 仍是项目源目录。 */
  worktree: sessionWorktreeSchema.nullable().optional(),
  /** Durable user submission not yet accepted by the OMP runtime. */
  pendingPrompt: z
    .object({
      requestId: z.string().uuid(),
      text: z.string().max(100000),
      attachments: z.array(fileAttachmentSchema),
      // Optional so workspace records written before folder support keep
      // loading; folder references never reach the upload pipeline.
      folders: z.array(folderAttachmentSchema).default([]),
      mode: z.enum(["agent", "ask", "plan"]),
      strategy: executionStrategySchema,
    })
    .strict()
    .superRefine((prompt, context) => {
      if (
        !prompt.text.trim() &&
        !prompt.attachments.length &&
        !prompt.folders.length
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "待发送内容不能为空。",
          path: ["text"],
        });
      }
    })
    .optional(),
  /** True when this session's history could not be read in the latest snapshot. */
  historyUnavailable: z.boolean().optional(),
  /** 所属命名项目（只起名、不选文件夹的项目）；文件夹项目为 null。 */
  projectId: z.string().nullable(),
  /** 用户是否显式重命名过：重命名后标题以自定义名称优先。 */
  renamed: z.boolean(),
  /** Creation time; the earliest one in a folder anchors the folder's order. */
  createdAt: z.string(),
  updatedAt: z.string(),
  messageCount: z.number(),
  firstMessage: z.string(),
  persisted: z.boolean(),
  sourceId: z.string().nullable(),
  sourceName: z.string().nullable(),
  archivedAt: z.string().datetime().nullable(),
  pendingExpertId: expertIdSchema.nullable(),
  expertSnapshot: expertSnapshotSchema.nullable(),
  /** 首次发送后专家选择锁定；更换需新建会话。 */
  expertFrozen: z.boolean(),
});
export const sessionViewSchema = z.object({
  summary: sessionSummarySchema,
  leafId: z.string().nullable(),
  previewId: z.string().nullable(),
  sdkRunResult: sdkRuntimeResultSchema.optional(),
  sdkHistoryBefore: z.string().optional(),
  sdkHistoryScope: z.string().optional(),
  sdkReadWindow: sdkReadWindowSchema.optional(),
  sdkTimelineRevision: z.number().int().nonnegative().optional(),
  branch: z.array(historyEntrySchema),
  tree: z.array(historyEntrySchema),
});
export const workspaceSchema = z.object({
  sdkConversations: sdkConversationListSchema.optional(),
  /** 创建新的 Work 会话时实际采用的默认权限。 */
  newSessionPermissions: sessionSummarySchema.shape.permissions
    .unwrap()
    .default(() => ({ tools: [...READ_TOOL_SET], localExecutionAccepted: false })),
  preferences: localPreferencesSchema.default(() =>
    localPreferencesSchema.parse({}),
  ),
  chatGroups: z.array(chatGroupSchema).default([]),
  pins: z.array(pinTargetSchema).default([]),
  sessions: z.array(sessionSummarySchema),
  archivedSessions: z.array(sessionSummarySchema),
  /** 已登记但还没有任何会话的项目目录；有会话后由会话的 cwd 分组接管。 */
  projects: z.array(z.string().min(1).max(4096)).default([]),
  projectOrder: z.array(z.string().min(1).max(4104)).default([]),
  /** 命名项目；空项目也展示，会话按 projectId 归组。 */
  namedProjects: z.array(namedProjectSchema).default([]),
  projectRevision: z.number().int().nonnegative().optional(),
  projectStatus: z.enum(ProjectLoadStatus).optional(),
  projectSource: z.enum(ProjectSource).optional(),
  createdProjectId: z.string().nullable().optional(),
  current: sessionViewSchema.nullable(),
  /**
   * Session id this call created (or opened). Concurrent create/createChat
   * requests each mutate the shared `current`, so a caller must identify its
   * own new session by this field and never by `current`.
   */
  createdSessionId: z.string().uuid().nullable().default(null),
  defaultCwd: z.string().nullable(),
  hiddenProjects: z.array(z.string().min(1).max(4096)),
  onboarding: onboardingStateSchema,
  theme: themePreferenceSchema.default("system"),
  locale: localePreferenceSchema.default("system"),
  linkOpenTarget: linkOpenTargetSchema.default("browser"),
});
export type WorkspaceCommand = z.infer<typeof workspaceCommandSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type OnboardingState = z.infer<typeof onboardingStateSchema>;
export type SessionSummary = z.infer<typeof sessionSummarySchema>;
export type SessionView = z.infer<typeof sessionViewSchema>;
export type HistoryEntry = z.infer<typeof historyEntrySchema>;
export function splitMessageContent(content: unknown): {
  text: string;
  thinking: string;
  toolCallIds: string[];
} {
  if (typeof content === "string")
    return { text: content, thinking: "", toolCallIds: [] };
  if (!Array.isArray(content))
    return { text: "", thinking: "", toolCallIds: [] };
  const texts: string[] = [];
  const thoughts: string[] = [];
  const toolCallIds: string[] = [];
  for (const raw of content) {
    const block = raw as {
      type?: string;
      id?: string;
      text?: string;
      name?: string;
      thinking?: string;
      redacted?: boolean;
    };
    if (block.type === "text") texts.push(block.text ?? "");
    else if (block.type === "thinking") {
      if (block.redacted) thoughts.push("思考内容已被安全过滤。");
      else thoughts.push(block.thinking ?? "");
    } else if (block.type === "toolCall") {
      if (block.id) toolCallIds.push(block.id);
    } else if (block.type === "image") texts.push("[截图已随会话 JSONL 保存]");
    else texts.push(`[${block.type ?? "未知"} 内容暂不支持预览]`);
  }
  return {
    text: texts.filter(Boolean).join("\n"),
    thinking: thoughts.filter(Boolean).join("\n\n"),
    toolCallIds,
  };
}
export type SessionGroup = "今天" | "最近" | "更早";
export type SessionProject = {
  /** 文件夹项目的真实目录；命名项目为 null（key 用 projectId）。 */
  cwd: string | null;
  projectId: string | null;
  name: string;
  sessions: SessionSummary[];
};
export const defaultOnboarding = (): OnboardingState => ({
  completed: false,
  step: "welcome",
  firstTask: "pending",
});
export function sessionGroup(
  updatedAt: string,
  now = new Date(),
): SessionGroup {
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return "更早";
  const startOfToday = Date.UTC(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  );
  const startOfDate = Date.UTC(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  );
  const diffDays = Math.round((startOfToday - startOfDate) / 86_400_000);
  if (diffDays <= 0) return "今天";
  if (diffDays <= 7) return "最近";
  return "更早";
}
export function projectName(cwd: string): string {
  const segments = cwd.replace(/\\/g, "/").split("/").filter(Boolean);
  return decodeURIComponent(segments.at(-1) || cwd);
}
/** 用作新建文件夹名的一段：拒绝空值、相对路径和路径分隔符。 */
export function projectFolderSegment(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return null;
  if (/[\\/:*?"<>|]/.test(trimmed)) return null;
  return trimmed;
}
/** Key under which the renderer stores unsent draft state for a folder. */
export function draftKey(
  cwd: string | null,
  projectId?: string | null,
  unbound?: boolean,
): string {
  if (projectId) return `draft:project:${projectId}`;
  if (unbound) return cwd ? `draft:recent:${cwd}` : "draft:unbound";
  return cwd === null ? "draft:unbound" : `draft:${cwd}`;
}
/**
 * 草稿换绑定时按 key 整体迁移一条草稿态记录（文本/附件/交互模式/执行策略
 * 共用）：源条目移动到目标 key，目标原有内容被覆盖；源不存在时目标保持
 * 不变。纯函数，供 useDesktop（文本）与 useSubmission（其余草稿态）共用。
 */
export function moveKeyedEntry<T>(
  values: Record<string, T>,
  from: string,
  to: string,
): Record<string, T> {
  if (from === to || !(from in values)) return values;
  const next = { ...values, [to]: values[from]! };
  delete next[from];
  return next;
}
/** Session-less placeholders (e.g. the default directory) always sort last. */
const noAddTime = "";
/**
 * A folder joins the project when its earliest session was created. Sorting by
 * this time keeps the folder order fixed; new messages never reorder folders.
 */
function folderAddedAt(sessions: SessionSummary[]): string {
  let earliest: string | null = null;
  for (const session of sessions)
    if (earliest === null || session.createdAt < earliest)
      earliest = session.createdAt;
  return earliest ?? noAddTime;
}
export function groupSessionsByCwd(
  sessions: SessionSummary[],
  extraCwds: (string | null | undefined)[] = [],
  hiddenCwds: (string | null | undefined)[] = [],
  /** 置顶项目（用户显式登记、尚无会话的目录），按调用方给出的顺序展示。 */
  pinnedCwds: (string | null | undefined)[] = [],
): SessionProject[] {
  const hidden = new Set(
    hiddenCwds.filter((cwd): cwd is string => Boolean(cwd)),
  );
  const map = new Map<string, SessionSummary[]>();
  for (const session of sessions) {
    if (hidden.has(session.cwd)) continue;
    const items = map.get(session.cwd) ?? [];
    items.push(session);
    map.set(session.cwd, items);
  }
  for (const cwd of [...extraCwds, ...pinnedCwds]) {
    if (cwd && !map.has(cwd) && !hidden.has(cwd)) map.set(cwd, []);
  }
  const pinIndex = new Map<string, number>();
  pinnedCwds.forEach((cwd, index) => {
    if (cwd && !hidden.has(cwd) && !pinIndex.has(cwd)) pinIndex.set(cwd, index);
  });
  return [...map.entries()]
    .map(
      ([cwd, items]): SessionProject => ({
        cwd,
        projectId: null,
        name: projectName(cwd),
        sessions: items,
      }),
    )
    .sort((left, right) => {
      const leftPin = pinIndex.get(left.cwd as string);
      const rightPin = pinIndex.get(right.cwd as string);
      if (leftPin !== undefined || rightPin !== undefined) {
        // 置顶项目始终在最上面，彼此之间保持登记时的先后顺序。
        if (leftPin !== undefined && rightPin !== undefined)
          return leftPin - rightPin;
        return leftPin !== undefined ? -1 : 1;
      }
      const leftTime = folderAddedAt(left.sessions);
      const rightTime = folderAddedAt(right.sessions);
      if (leftTime !== rightTime) return rightTime.localeCompare(leftTime);
      return left.name.localeCompare(right.name, "zh");
    });
}
export type SessionSidebar = {
  /** 未绑定文件夹的普通会话：平铺展示，不进入任何项目分组。 */
  loose: SessionSummary[];
  projects: SessionProject[];
};
/** Split conversations into unbound sessions and folder-bound projects.
 * 命名项目按 projectId 归组，空项目也保留展示，排在文件夹项目之前
 * （新创建的在前）。 */
export function splitSessionsByProject(
  sessions: SessionSummary[],
  extraCwds: (string | null | undefined)[] = [],
  hiddenCwds: (string | null | undefined)[] = [],
  pinnedCwds: (string | null | undefined)[] = [],
  namedProjects: readonly Readonly<NamedProject>[] = [],
  source: (typeof ProjectSource)[keyof typeof ProjectSource] = ProjectSource.Local,
): SessionSidebar {
  if (source === ProjectSource.Sdk) {
    const ids = new Set(namedProjects.map(project => project.id));
    // Directories and old session associations are not SDK Project records.
    // Keep those sessions accessible in Recent without synthesizing projects.
    const hasProject = (session: SessionSummary) => Boolean(session.projectId && ids.has(session.projectId));
    const grouped = splitSessionsByProject(sessions.filter(hasProject), [], [], [], namedProjects);
    return {
      ...grouped,
      loose: sessions.filter(session => !hasProject(session)).sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || right.createdAt.localeCompare(left.createdAt)),
    };
  }
  const namedById = new Map(namedProjects.map((item) => [item.id, item]));
  const loose = sessions
    .filter((item) => item.unbound && !item.projectId)
    .sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) ||
        right.createdAt.localeCompare(left.createdAt),
    );
  // 「最近」会话的 cwd（公共目录或事后授权的用户文件夹）绝不能借
  // extraCwds 补位成空项目占位。
  const unboundCwds = new Set(loose.map((item) => item.cwd));
  // 已绑定文件夹的命名项目同时按目录收编会话：目录等于项目绑定目录、
  // 且未被其他命名项目认领的会话归入该项目，否则同一目录会出现
  // 「命名项目 + 文件夹分组」两行重复（如绑定文件夹之前创建的旧会话）。
  const cwdOwner = new Map<string, string>();
  for (const project of namedProjects)
    if (project.cwd && !cwdOwner.has(project.cwd))
      cwdOwner.set(project.cwd, project.id);
  const eligiblePinnedCwds = pinnedCwds.filter(
    (cwd) => !cwd || (!unboundCwds.has(cwd) && !cwdOwner.has(cwd)),
  );
  // 命名项目的会话由 projectId 归组，不进「最近」平铺；项目记录已删除
  // 的孤儿会话回退：若其目录恰好是某个命名项目的绑定目录则并入该项目，
  // 否则作为普通未绑定会话。
  const namedSessions = new Map<string, SessionSummary[]>();
  for (const session of sessions) {
    const owner =
      session.projectId && namedById.has(session.projectId)
        ? session.projectId
        : session.unbound
          ? undefined
          : cwdOwner.get(session.cwd);
    if (!owner) continue;
    const items = namedSessions.get(owner) ?? [];
    items.push(session);
    namedSessions.set(owner, items);
  }
  // 已归入命名分组（显式 projectId 或按目录收编）的会话必须从文件夹
  // 分组中排除，否则同一会话会同时出现在两个项目行。
  const folderProjects = groupSessionsByCwd(
    sessions.filter((item) => {
      if (item.unbound) return false;
      if (item.projectId && namedById.has(item.projectId)) return false;
      return !cwdOwner.has(item.cwd);
    }),
    extraCwds.filter(
      (cwd) => !cwd || (!unboundCwds.has(cwd) && !cwdOwner.has(cwd)),
    ),
    hiddenCwds,
    eligiblePinnedCwds,
  );
  const named = namedProjects
    .map(
      (project): SessionProject => ({
        cwd: project.cwd ?? null,
        projectId: project.id,
        name: project.name,
        sessions: namedSessions.get(project.id) ?? [],
      }),
    )
    // 新建的在最前；同一时刻创建时保持登记顺序（稳定排序）。
    .sort((left, right) => {
      const leftProject = namedById.get(left.projectId!);
      const rightProject = namedById.get(right.projectId!);
      if (Boolean(leftProject?.sdkManaged) !== Boolean(rightProject?.sdkManaged))
        return leftProject?.sdkManaged ? -1 : 1;
      if (leftProject?.sdkManaged && rightProject?.sdkManaged)
        return 0;
      const leftAt = leftProject?.createdAt ?? "";
      const rightAt = namedById.get(right.projectId!)?.createdAt ?? "";
      if (leftAt !== rightAt) return rightAt.localeCompare(leftAt);
      return 0;
    });
  return { loose, projects: [...named, ...folderProjects] };
}
export {
  sessionTitle,
  GENERATED_SESSION_NAMES,
  sessionDisplayTitle,
  displaySourceName,
  type SessionDisplayLabels,
} from "./session-display";
