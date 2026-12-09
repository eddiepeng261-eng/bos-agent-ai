import { readWorkspaceIdentity, workspaceIdentitySchema, type WorkspaceIdentity } from "./workspace-identity";
import { isAbsolute } from "node:path";
import { readOptionalTextAsync, writeAtomicFileAsync } from "../../infrastructure/atomic-file.js";
import { z } from "zod";
import {
  ompModelSelectionSchema,
  ompSavedModelSelectionSchema,
  type OmpModelSelection,
} from "../../shared/omp-connections.js";
import { sessionKindSchema, type SessionKind } from "../../shared/chat.js";
import { fileAttachmentSchema, folderAttachmentSchema, MAX_ATTACHMENTS } from "../../shared/attachments.js";
import { interactionModeSchema } from "../../shared/agent.js";
import {prepareChatWorkspace} from "./chat-runtime";
import { executionStrategySchema } from "../../shared/orchestration.js";

const pendingPromptSchema = z.object({
  requestId: z.string().uuid(),
  text: z.string().max(100000),
  attachments: z.array(fileAttachmentSchema).max(MAX_ATTACHMENTS),
  // Optional so records written before folder support keep loading.
  folders: z.array(folderAttachmentSchema).max(MAX_ATTACHMENTS).default([]),
  mode: interactionModeSchema,
  strategy: executionStrategySchema,
}).strict().superRefine((prompt, context) => {
  if (!prompt.text.trim() && !prompt.attachments.length && !prompt.folders.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "待发送内容不能为空。",
      path: ["text"],
    });
  }
});
type PendingPrompt = z.infer<typeof pendingPromptSchema>;

/** One-line session title from a user's own words; bounded by code points so a
 *  surrogate pair is never split and the record limit always holds. */
export function derivedSessionTitle(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return [...collapsed].slice(0, 60).join("");
}

/** The title a session earned from its first admitted prompt, if it has one. */
export function durableSessionTitle(record: OmpSessionRecord): string {
  return record.titleSource === "derived" ? record.title.trim().slice(0, 300) : "";
}

const permissionProfileSchema = z.enum(["default", "ask", "plan"]);
// `pending` is a durable fact: the text was handed to the SDK and its delivery
// is not confirmed. Recovery needs the attempt identity, so it is recorded too.
const sdkLastSendSchema = z.object({
  key: z.string().min(1).max(256),
  status: z.enum(["pending", "accepted"]),
  initial: z.literal(true).optional(),
  messageId: z.string().min(1).max(200).optional(),
  textHash: z.string().regex(/^[a-f0-9]{64}$/),
  // Optional so records written before send recovery keep loading.
  sendId: z.string().min(1).max(200).optional(),
}).strict();
const sdkConversationSchema = z.object({
  remoteSettingsInitialized: z.boolean().optional(),
  feedId: z.string().regex(/^[1-9]\d*$/),
  lastSend: sdkLastSendSchema.optional(),
}).strict();
export type SdkConversation = z.infer<typeof sdkConversationSchema>;
const worktreeSchema = z
  .object({
    path: z.string().min(1).max(4096),
    executionCwd: z.string().min(1).max(4096),
    branch: z.string().min(1).max(256),
    baseCommit: z.string().regex(/^[0-9a-f]{40}$/),
    releasing: z.boolean().optional(),
    releaseAction: z.enum(["applied", "discard"]).optional(),
    releaseCommit: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .optional(),
  })
  .strict();
const sessionRecordSchema = z
  .object({
    kind: sessionKindSchema.default("work"),
    sessionId: z.string().uuid(),
    engine: z.literal("omp"),
    dataSchemaVersion: z.literal(1),
    cwd: z.string().min(1).max(4096),
    workspaceIdentity: workspaceIdentitySchema.optional(),
    title: z.string().trim().min(1).max(120),
    // Who owns `title`. Absent means the creation placeholder still stands, so
    // the first admitted prompt may derive a durable title. `user` wins forever.
    titleSource: z.enum(["user", "derived"]).optional(),
    permissionProfile: permissionProfileSchema,
    modelSelection: ompSavedModelSelectionSchema.optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    archivedAt: z.string().datetime().optional(),
    worktree: worktreeSchema.optional(),
    pendingPrompt: pendingPromptSchema.optional(),
    sdkConversation: sdkConversationSchema.optional(),
  })
  .strict();

const sessionCreationSchema = sessionRecordSchema.extend({
  modelSelection: ompModelSelectionSchema.optional(),
});

export type OmpSessionRecord = z.infer<typeof sessionRecordSchema>;

// All Main owners of one index must serialize read-modify-write transactions.
const indexWrites = new Map<string, Promise<void>>();

export class OmpSessionIndexStore {
  private resolveSdkFeedId: (id: string) => string = id => id;
  setSdkFeedResolver(resolve: (id: string) => string): void { this.resolveSdkFeedId = resolve; }
  private normalizeSdkFeeds(records: OmpSessionRecord[]): OmpSessionRecord[] {
    for (const record of records) {
      if (record.sdkConversation) record.sdkConversation.feedId = this.resolveSdkFeedId(record.sdkConversation.feedId);
    }
    return records;
  }
  constructor(private readonly filePath: string) {
    if (!isAbsolute(filePath))
      throw new Error("OMP session index path must be absolute");
  }

  async list(): Promise<OmpSessionRecord[]> {
    const records = await this.read();
    return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(sessionId: string): Promise<OmpSessionRecord | undefined> {
    if (!z.string().uuid().safeParse(sessionId).success) return undefined;
    return (await this.read()).find((record) => record.sessionId === sessionId);
  }

  async create(input: {
    sessionId: string;
    cwd: string;
    title: string;
    permissionProfile: "default" | "ask" | "plan";
    modelSelection?: OmpModelSelection;
    kind?: SessionKind;
  }): Promise<OmpSessionRecord> {
    const now = new Date().toISOString();
    const record = sessionCreationSchema.parse({
      ...input,
      workspaceIdentity: input.kind === "chat" ? undefined : await readWorkspaceIdentity(input.cwd),
      engine: "omp",
      dataSchemaVersion: 1,
      createdAt: now,
      updatedAt: now,
    });
    if (!isAbsolute(record.cwd))
      throw new Error("OMP session cwd must be absolute");
    return this.transaction(async (records) => {
      if (records.some((item) => item.sessionId === record.sessionId))
        throw new Error("OMP session already exists in the index");
      records.push(record);
      return record;
    });
  }

  async saveSdkConversation(
    sessionId: string,
    conversation: z.infer<typeof sdkConversationSchema>,
  ): Promise<void> {
    const parsed = sdkConversationSchema.parse(conversation);
    await this.transaction((records) => {
      this.requireRecord(records, sessionId).sdkConversation = parsed;
    });
  }

  /** Repair a validated legacy SDK Chat root to its canonical private workspace. */
  async repairSdkChatWorkspace(sessionId: string, sessionRoot: string, previousCwd: string): Promise<void> {
    const {cwd} = await prepareChatWorkspace(sessionRoot, sessionId);
    await this.transaction(records => {
      const record = this.requireRecord(records, sessionId);
      if (record.kind !== "chat" || !record.sdkConversation || record.permissionProfile !== "ask" || record.worktree ||
          (record.cwd !== previousCwd && record.cwd !== cwd))
        throw new Error("Chat private workspace identity changed");
      record.cwd = cwd;
      delete record.workspaceIdentity;
      record.updatedAt = new Date().toISOString();
    });
  }

  async saveSdkMessageId(sessionId: string, key: string, messageId: string): Promise<void> {
    await this.transaction((records) => {
      const record = records.find(record => record.sessionId === sessionId);
      const sent = record?.sdkConversation?.lastSend;
      if (sent?.key === key && sent.status === "accepted") sent.messageId = messageId;
    });
  }

  /**
   * Settle one recorded send in place without rewriting the rest of the
   * conversation. Recovery must never resurrect a send that was replaced while
   * the inspection ran, so the recorded key has to still match.
   */
  async settleSdkSend(
    sessionId: string,
    recordedKey: string,
    settlement:
      | { status: "accepted"; key?: string; messageId?: string }
      | { status: "absent" },
  ): Promise<void> {
    await this.transaction((records) => {
      const conversation = records.find((record) => record.sessionId === sessionId)?.sdkConversation;
      const sent = conversation?.lastSend;
      if (!conversation || sent?.key !== recordedKey) return;
      if (settlement.status === "absent") {
        delete conversation.lastSend;
        return;
      }
      const messageId = settlement.messageId ?? sent.messageId;
      conversation.lastSend = sdkLastSendSchema.parse({
        key: settlement.key ?? sent.key,
        status: "accepted",
        textHash: sent.textHash,
        ...(sent.initial ? { initial: true } : {}),
        ...(messageId ? { messageId } : {}),
        ...(sent.sendId ? { sendId: sent.sendId } : {}),
      });
    });
  }

  async selectModel(
    sessionId: string,
    selection: OmpModelSelection,
  ): Promise<OmpSessionRecord> {
    const parsed = ompModelSelectionSchema.parse(selection);
    return this.transaction((records) => {
      const record = this.requireRecord(records, sessionId);
      if (record.modelSelection)
        throw new Error("OMP session already has a model selection");
      record.modelSelection = parsed;
      record.updatedAt = new Date().toISOString();
      return record;
    });
  }

  async replaceModel(
    sessionId: string,
    selection: OmpModelSelection,
  ): Promise<OmpSessionRecord> {
    const parsed = ompModelSelectionSchema.parse(selection);
    return this.transaction((records) => {
      const record = this.requireRecord(records, sessionId);
      record.modelSelection = parsed;
      record.updatedAt = new Date().toISOString();
      return record;
    });
  }

  async rename(sessionId: string, title: string): Promise<OmpSessionRecord> {
    const normalized = title.trim();
    if (normalized.length < 1 || normalized.length > 120)
      throw new Error("OMP session title is invalid");
    return this.transaction((records) => {
      const record = this.requireRecord(records, sessionId);
      record.title = normalized;
      record.titleSource = "user";
      record.updatedAt = new Date().toISOString();
      return record;
    });
  }

  /**
   * Persist the title a session earned from its first admitted prompt.
   *
   * The sidebar used to derive this from a live journal read, so an unreadable
   * journal (or a session whose SDK projection lags) degraded the title to
   * whatever volatile text happened to be around. Writing it once makes the
   * title a session fact instead of a render-time guess. Only the first text
   * wins, and a user rename is never overwritten.
   */
  async deriveTitle(
    sessionId: string,
    text: string,
  ): Promise<OmpSessionRecord | undefined> {
    const derived = derivedSessionTitle(text);
    if (!derived) return undefined;
    // Cheap read first: every prompt calls this, and a titled session must not
    // pay a full index rewrite on each message.
    const current = await this.get(sessionId);
    if (!current || current.titleSource) return current;
    return this.transaction((records) => {
      const record = records.find((item) => item.sessionId === sessionId);
      if (!record || record.titleSource) return record;
      record.title = derived;
      record.titleSource = "derived";
      // Deriving a title is not session activity; it must not reorder the list.
      return record;
    });
  }

  async savePendingPrompt(sessionId: string, pendingPrompt: PendingPrompt): Promise<OmpSessionRecord> {
    const parsed = pendingPromptSchema.parse(pendingPrompt);
    return this.transaction((records) => {
      const record = this.requireRecord(records, sessionId);
      record.pendingPrompt = parsed;
      record.updatedAt = new Date().toISOString();
      return record;
    });
  }

  async clearPendingPrompt(
    sessionId: string,
    requestId: string,
  ): Promise<OmpSessionRecord> {
    return this.transaction((records) => {
      const record = this.requireRecord(records, sessionId);
      if (record.pendingPrompt?.requestId === requestId) {
        delete record.pendingPrompt;
        record.updatedAt = new Date().toISOString();
      }
      return record;
    });
  }

  async archive(
    sessionId: string,
    archived: boolean,
  ): Promise<OmpSessionRecord> {
    return this.transaction((records) => {
      const record = this.requireRecord(records, sessionId);
      if (archived) record.archivedAt = new Date().toISOString();
      else delete record.archivedAt;
      record.updatedAt = new Date().toISOString();
      return record;
    });
  }

  async setCwd(sessionId: string, cwd: string): Promise<OmpSessionRecord> {
    return (await this.setCwds([sessionId], cwd))[0]!;
  }

  async setCwds(sessionIds: readonly string[], cwd: string): Promise<OmpSessionRecord[]> {
    if (!isAbsolute(cwd)) throw new Error("OMP session cwd must be absolute");
    const workspaceIdentity = await readWorkspaceIdentity(cwd);
    return this.transaction((records) => {
      const targets = sessionIds.map(id => this.requireRecord(records, id));
      for (const record of targets) {
        if (record.kind === "chat") throw new Error("Chat workspace cannot be changed");
        if (record.worktree) throw new Error("Cannot change the folder of a session with a managed worktree");
      }
      for (const record of targets) {
        record.cwd = cwd;
        record.workspaceIdentity = workspaceIdentity;
        record.updatedAt = new Date().toISOString();
      }
      return targets;
    });
  }

  async rememberWorkspaceIdentity(sessionId: string): Promise<void> {
    return this.rememberWorkspaceIdentities([sessionId]);
  }

  async rememberWorkspaceIdentities(sessionIds?: readonly string[]): Promise<void> {
    const observations: { sessionId: string; cwd: string; identity: WorkspaceIdentity }[] = [];
    for (const record of await this.list()) {
      if (record.kind === "chat" || record.workspaceIdentity || (sessionIds && !sessionIds.includes(record.sessionId))) continue;
      const identity = await readWorkspaceIdentity(record.cwd);
      if (identity) observations.push({ sessionId: record.sessionId, cwd: record.cwd, identity });
    }
    if (!observations.length) return;
    await this.transaction(records => {
      for (const observation of observations) {
        const record = records.find(item => item.sessionId === observation.sessionId);
        if (record && record.cwd === observation.cwd && !record.workspaceIdentity) record.workspaceIdentity = observation.identity;
      }
    });
  }

  async setPermissionProfile(
    sessionId: string,
    profile: "default" | "ask" | "plan",
  ): Promise<OmpSessionRecord> {
    const parsed = permissionProfileSchema.parse(profile);
    return this.transaction((records) => {
      const record = this.requireRecord(records, sessionId);
      if (record.kind === "chat" && parsed !== "ask")
        throw new Error("Chat must use Ask");
      record.permissionProfile = parsed;
      record.updatedAt = new Date().toISOString();
      return record;
    });
  }

  async delete(sessionId: string): Promise<void> {
    await this.transaction((records) => {
      const index = records.findIndex((item) => item.sessionId === sessionId);
      if (index < 0)
        throw new Error("OMP session was not found in the host index");
      records.splice(index, 1);
    });
  }

  async setWorktree(
    sessionId: string,
    worktree: z.infer<typeof worktreeSchema> | null,
  ): Promise<OmpSessionRecord> {
    const parsed = worktree === null ? null : worktreeSchema.parse(worktree);
    return this.transaction((records) => {
      const record = this.requireRecord(records, sessionId);
      if (parsed && record.kind === "chat")
        throw new Error("Chat cannot use a worktree");
      if (parsed && record.worktree)
        throw new Error("OMP session already has a managed worktree");
      if (parsed) record.worktree = parsed;
      else delete record.worktree;
      record.updatedAt = new Date().toISOString();
      return record;
    });
  }

  async markWorktreeReleasing(
    sessionId: string,
    releasing = true,
    action: "applied" | "discard" = "applied",
    commit?: string,
  ): Promise<void> {
    if (commit)
      z.string()
        .regex(/^[0-9a-f]{40}$/)
        .parse(commit);
    await this.transaction((records) => {
      const record = this.requireRecord(records, sessionId);
      if (!record.worktree)
        throw new Error("OMP session has no managed worktree");
      if (releasing) {
        record.worktree.releasing = true;
        record.worktree.releaseAction = action;
        if (commit) record.worktree.releaseCommit = commit;
        else delete record.worktree.releaseCommit;
      } else {
        delete record.worktree.releasing;
        delete record.worktree.releaseAction;
        delete record.worktree.releaseCommit;
      }
      record.updatedAt = new Date().toISOString();
    });
  }

  private requireRecord(
    records: OmpSessionRecord[],
    sessionId: string,
  ): OmpSessionRecord {
    const record = records.find((item) => item.sessionId === sessionId);
    if (!record) throw new Error("OMP session was not found in the host index");
    return record;
  }

  private async readEntry(): Promise<{ records: OmpSessionRecord[]; exists: boolean }> {
    const text = await readOptionalTextAsync(this.filePath);
    if (text === undefined) return { records: [], exists: false };
    const value: unknown = JSON.parse(text);
    const document = z
      .object({ version: z.literal(1), sessions: z.array(sessionRecordSchema) })
      .strict()
      .parse(value);
    if (
      new Set(document.sessions.map((item) => item.sessionId)).size !==
      document.sessions.length
    )
      throw new Error("OMP session index contains duplicate ids");
    return { records: this.normalizeSdkFeeds(document.sessions), exists: true };
  }

  private async read(): Promise<OmpSessionRecord[]> {
    return (await this.readEntry()).records;
  }

  private async transaction<T>(
    operation: (records: OmpSessionRecord[]) => T | Promise<T>,
  ): Promise<T> {
    const result = (indexWrites.get(this.filePath) ?? Promise.resolve()).then(
      async () => {
        const { records, exists } = await this.readEntry();
        const before = exists
          ? `${JSON.stringify({ version: 1, sessions: records }, null, 2)}\n`
          : undefined;
        const value = await operation(records);
        const after = `${JSON.stringify({ version: 1, sessions: this.normalizeSdkFeeds(records) }, null, 2)}\n`;
        if (before !== after) {
          await writeAtomicFileAsync(this.filePath, after, { encoding: "utf8" });
        }
        return value;
      },
    );
    const completed = result.then(
      () => undefined,
      () => undefined,
    );
    indexWrites.set(this.filePath, completed);
    void completed.then(() => {
      if (indexWrites.get(this.filePath) === completed)
        indexWrites.delete(this.filePath);
    });
    return result;
  }
}
