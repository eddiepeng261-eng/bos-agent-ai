import { z } from "zod";
import { toolPatchSchema } from "./tool-patch";
import type { InteractionMode } from "./agent";
import { isReadOnlyMode } from "./permissions";

export const REVIEW_TURN_PROMPT =
  "请只读评审本次变更 diff，找出真实缺陷和回归，不要改文件。";

export function reviewFilePrompt(path: string): string {
  return `请只读看 ${path} 的未提交改动，找出真实缺陷和回归，不要改文件。`;
}

export const SAME_CWD_WRITE_PREFIX = "SAME_CWD_WRITE:";
export const SAME_CWD_WRITE_MESSAGE = `${SAME_CWD_WRITE_PREFIX}另一会话正在修改同一工作目录，文件可能互相覆盖。`;

export const CHECKPOINT_FILE_LIMIT = 1024 * 1024;
export const CHECKPOINT_TOTAL_LIMIT = 32 * 1024 * 1024;
export const CHECKPOINT_HISTORY_LIMIT = 50;
export const CHECKPOINT_PROMPT_LIMIT = 200;
export const SUGGEST_FILE_LIMIT = 50;
export const PROJECT_FILE_PREVIEW_LIMIT = 512_000;
export const PROJECT_FILE_BINARY_PREVIEW_LIMIT = 4.5 * 1024 * 1024;
export const PROJECT_FILE_REFERENCE_LIMIT = 32;

const sessionId = z.string().uuid();
const relativePath = z.string().min(1).max(4096);

export interface ProjectFileResource {
  sessionId: string | null;
  cwd: string;
  hasWorkspace: boolean;
}

/** Normalize a chat file reference to a workspace-relative path. Main validates it again. */
export function workspaceRelativeFilePath(
  reference: string,
  workspaceRoot: string | null,
): string | null {
  let path = reference.replaceAll("\\", "/");
  path = path.replace(/^\/([a-z]:\/)/i, "$1");
  const absolute = path.startsWith("/") || /^[a-z]:\//i.test(path);
  if (absolute) {
    if (!workspaceRoot) return null;
    const root = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
    const windowsRoot = /^[a-z]:\//i.test(root);
    const candidate = windowsRoot ? path.toLowerCase() : path;
    const normalizedRoot = windowsRoot ? root.toLowerCase() : root;
    const prefix = `${normalizedRoot}/`;
    if (!candidate.startsWith(prefix)) return null;
    path = path.slice(root.length + 1);
  } else {
    path = path.replace(/^\.\//, "");
  }
  const segments = path.split("/").filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  )
    return null;
  return segments.join("/");
}

export const reviewScopeSchema = z.enum(["turn", "workspace"]);
export type ReviewScope = z.infer<typeof reviewScopeSchema>;

export const reviewFileStatusSchema = z.enum([
  "modified",
  "added",
  "deleted",
  "untracked",
  "conflict",
]);
export type ReviewFileStatus = z.infer<typeof reviewFileStatusSchema>;

export function splitReviewPath(path: string): { dir: string; name: string } {
  const posix = path.replaceAll("\\", "/");
  const index = posix.lastIndexOf("/");
  if (index < 0) return { dir: "", name: posix };
  return { dir: posix.slice(0, index), name: posix.slice(index + 1) };
}

export const reviewStatusLetter: Record<ReviewFileStatus, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  untracked: "U",
  conflict: "C",
};

export function formatReviewCounts(input: {
  files: number;
  additions: number;
  deletions: number;
}): string {
  return `${input.files} 个文件 · +${input.additions} −${input.deletions}`;
}

export type ReviewRefreshAgent = {
  readonly runId: string | null;
  readonly status: string;
  readonly inFlightToolCallIds: readonly string[];
  readonly tools: readonly { readonly id: string; readonly status: string; readonly patch?: { readonly path: string } }[];
};

function reviewRefreshPart(agent: ReviewRefreshAgent): string {
  return [
    agent.runId ?? "",
    agent.status,
    agent.inFlightToolCallIds.join(","),
    agent.tools
      .map((tool) => `${tool.id}:${tool.status}:${tool.patch?.path ?? ""}`)
      .join("|"),
  ].join(":");
}

/** Stable key for when the review pane should refetch. Streaming tokens must not change it. */
export function reviewRefreshKey(
  agent: ReviewRefreshAgent,
  extras: readonly ReviewRefreshAgent[] = [],
): string {
  return [reviewRefreshPart(agent), ...extras.map(reviewRefreshPart)].join(";;");
}

export const reviewSkipSchema = z.object({
  path: z.string(),
  reason: z.string(),
});
export type ReviewSkip = z.infer<typeof reviewSkipSchema>;

export const reviewFileSchema = z.object({
  path: z.string().min(1).max(4096),
  status: reviewFileStatusSchema,
  patch: toolPatchSchema.optional(),
  tooLarge: z.boolean().optional(),
});
export type ReviewFile = z.infer<typeof reviewFileSchema>;

export const gitStatusSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("git"),
      branch: z.string().min(1).max(256),
      dirty: z.boolean(),
    })
    .strict(),
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("unavailable"), reason: z.literal("git-not-installed") }).strict(),
]);
export type GitStatus = z.infer<typeof gitStatusSchema>;

export const turnDiffSchema = z
  .object({
    kind: z.literal("turn"),
    runId: z.string().nullable(),
    files: z.array(reviewFileSchema),
    skipped: z.array(reviewSkipSchema),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    bashUntouched: z.boolean(),
  })
  .strict();
export type TurnDiff = z.infer<typeof turnDiffSchema>;

export const workspaceDiffSchema = z
  .object({
    kind: z.enum(["workspace", "none"]),
    branch: z.string().max(256).nullable(),
    files: z.array(reviewFileSchema),
    skipped: z.array(reviewSkipSchema),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
  })
  .strict();
export type WorkspaceDiff = z.infer<typeof workspaceDiffSchema>;

export const restoreTurnResultSchema = z
  .object({
    restored: z.array(z.string()),
    skipped: z.array(reviewSkipSchema),
  })
  .strict();
export type RestoreTurnResult = z.infer<typeof restoreTurnResultSchema>;

export const openFileResultSchema = z
  .object({
    openedWith: z.enum(["cursor", "code", "system"]),
  })
  .strict();
export type OpenFileResult = z.infer<typeof openFileResultSchema>;

export const revealFileResultSchema = z
  .object({
    revealed: z.boolean(),
  })
  .strict();
export type RevealFileResult = z.infer<typeof revealFileResultSchema>;

const projectFilePath = z.string().min(1).max(4096);
const projectFileBinaryData = z
  .string()
  .max(Math.ceil((PROJECT_FILE_BINARY_PREVIEW_LIMIT * 4) / 3) + 1024);

export const projectFilePreviewSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("text"),
      path: projectFilePath,
      text: z.string().max(PROJECT_FILE_PREVIEW_LIMIT),
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("image"),
      path: projectFilePath,
      mimeType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
      data: projectFileBinaryData,
    })
    .strict(),
  z
    .object({
      type: z.literal("pdf"),
      path: projectFilePath,
      mimeType: z.literal("application/pdf"),
      data: projectFileBinaryData,
    })
    .strict(),
  z
    .object({
      type: z.literal("unavailable"),
      path: projectFilePath,
      reason: z.string().min(1).max(240),
    })
    .strict(),
]);
export type ProjectFilePreview = z.infer<typeof projectFilePreviewSchema>;

export const projectFileReferencesSchema = z
  .object({
    paths: z.array(projectFilePath).max(PROJECT_FILE_REFERENCE_LIMIT),
  })
  .strict();
export type ProjectFileReferences = z.infer<typeof projectFileReferencesSchema>;

export const reviewCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("turnDiff"), sessionId, runId: z.string().uuid().optional() }).strict(),
  z.object({ action: z.literal("turnHistory"), sessionId }).strict(),
  z.object({ action: z.literal("workspaceDiff"), sessionId }).strict(),
  z.object({ action: z.literal("restoreTurn"), sessionId, expectedRunId: z.string().uuid() }).strict(),
  z
    .object({
      action: z.literal("restoreTurnFile"),
      sessionId,
      expectedRunId: z.string().uuid(),
      path: relativePath,
    })
    .strict(),
  z
    .object({
      action: z.literal("openFile"),
      sessionId,
      path: relativePath,
      scope: reviewScopeSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("revealFile"),
      sessionId,
      path: relativePath,
    })
    .strict(),
  z.object({ action: z.literal("gitStatus"), sessionId }).strict(),
  z
    .object({
      action: z.literal("suggestFiles"),
      sessionId,
      query: z.string().max(200),
    })
    .strict(),
  z
    .object({
      action: z.literal("listDirectory"),
      sessionId,
      path: z.string().max(4096),
    })
    .strict(),
  z
    .object({
      action: z.literal("readWorkspaceFile"),
      sessionId,
      path: relativePath,
    })
    .strict(),
  z
    .object({
      action: z.literal("validateWorkspaceFileReferences"),
      sessionId,
      paths: z.array(relativePath).max(PROJECT_FILE_REFERENCE_LIMIT),
    })
    .strict(),
]);
export type ReviewCommand = z.infer<typeof reviewCommandSchema>;

export const fileSuggestionSchema = z
  .object({
    path: z.string().min(1).max(4096),
    kind: z.enum(["file", "dir"]),
  })
  .strict();
export type FileSuggestion = z.infer<typeof fileSuggestionSchema>;

export const suggestFilesResultSchema = z
  .object({
    suggestions: z.array(fileSuggestionSchema).max(500),
  })
  .strict();
export type SuggestFilesResult = z.infer<typeof suggestFilesResultSchema>;

/** Read-only metadata for a preserved checkpoint run; no file content enters this DTO. */
export const historyRunSchema = z
  .object({
    runId: z.string().uuid(),
    fileCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    startedAt: z.number().nullable(),
    firstPrompt: z.string().max(CHECKPOINT_PROMPT_LIMIT).nullable(),
    updatedAt: z.number().nullable(),
  })
  .strict();
export type TurnHistoryRun = z.infer<typeof historyRunSchema>;

export const turnHistoryResultSchema = z
  .object({
    runs: z.array(historyRunSchema).max(CHECKPOINT_HISTORY_LIMIT),
  })
  .strict();
export type TurnHistoryResult = z.infer<typeof turnHistoryResultSchema>;

export const reviewResultSchema = z.union([
  turnDiffSchema,
  workspaceDiffSchema,
  restoreTurnResultSchema,
  openFileResultSchema,
  revealFileResultSchema,
  projectFilePreviewSchema,
  projectFileReferencesSchema,
  gitStatusSchema,
  suggestFilesResultSchema,
  turnHistoryResultSchema,
]);
export type ReviewResult = z.infer<typeof reviewResultSchema>;

const DENIED_BASENAME =
  /^(?:\.env(?:$|\..+)|.*\.(?:pem|p12|key)|id_rsa.*|credentials\.json)$/i;

export function isDeniedReviewPath(relativePath: string): boolean {
  const posix = relativePath.replaceAll("\\", "/");
  if (!posix || posix.includes("\0")) return true;
  const parts = posix.split("/").filter(Boolean);
  if (parts.some((part) => part === ".git" || part === ".." || part === "."))
    return true;
  const base = parts.at(-1) ?? "";
  return DENIED_BASENAME.test(base);
}

export function normalizeWorkspaceCwd(cwd: string): string {
  return cwd.replaceAll("\\", "/").replace(/\/+$/, "");
}

export function isSameCwdWriteError(message: string): boolean {
  return (
    message.startsWith(SAME_CWD_WRITE_PREFIX) ||
    message.includes("同一工作目录")
  );
}

function sessionCanWriteWorkspace(session: {
  unbound?: boolean;
  hasWorkspace?: boolean;
}): boolean {
  if (typeof session.hasWorkspace === "boolean") return session.hasWorkspace;
  return !session.unbound;
}

export type WritableSessionRef = {
  id: string;
  cwd: string;
  unbound: boolean;
  hasWorkspace?: boolean;
  createdAt?: string;
  worktree?: { branch: string; executionCwd?: string } | null;
};

export function sessionExecutionCwd(session: WritableSessionRef): string {
  return session.worktree?.executionCwd ?? session.cwd;
}

/** 工作区页和会话头 git 状态看项目源目录；打开本回合文件、@ 补全看执行目录。 */
export function sessionReviewCwd(
  session: {
    cwd: string;
    worktree?: { executionCwd?: string } | null;
  },
  view: "source" | "execution",
): string {
  return view === "execution"
    ? (session.worktree?.executionCwd ?? session.cwd)
    : session.cwd;
}

export type SessionWriteActivity = Record<
  string,
  { busy: boolean; mode: InteractionMode }
>;

function boundToSourceTree(session: WritableSessionRef): boolean {
  return sessionCanWriteWorkspace(session) && !session.worktree;
}

function activelyWritingSource(
  session: WritableSessionRef,
  agents: SessionWriteActivity,
): boolean {
  if (!boundToSourceTree(session)) return false;
  const agent = agents[session.id];
  return Boolean(agent?.busy && !isReadOnlyMode(agent.mode));
}

/** True when another writable session is currently writing the source tree. */
export function sessionNeedsWriteIsolation(input: {
  sessionId: string;
  mode: InteractionMode;
  sessions: WritableSessionRef[];
  agents?: SessionWriteActivity;
}): boolean {
  if (isReadOnlyMode(input.mode)) return false;
  const self = input.sessions.find((item) => item.id === input.sessionId);
  if (!self || !sessionCanWriteWorkspace(self)) return false;
  const selfCwd = normalizeWorkspaceCwd(self.cwd);
  const agents = input.agents ?? {};
  return input.sessions.some((other) => {
    if (other.id === input.sessionId) return false;
    if (!activelyWritingSource(other, agents)) return false;
    return normalizeWorkspaceCwd(other.cwd) === selfCwd;
  });
}

/** OMP-only read-only review request kept for the current typed IPC. */
export const ompReviewRequestSchema = z.object({ sessionId: z.string().uuid() }).strict();
