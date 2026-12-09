import { writeSdkRuntime } from "./runtime-write";
import { SdkRuntimeTrace } from "./runtime-trace";
import { z } from "zod";
import {
  sdkConversationStatus,
  sdkConversationIsActive,
  type SdkDisplayStatus,
} from "../../shared/sdk-conversation-status";
import { thinkingSchema } from "../../shared/model-config";
import {
  sdkFeedChangeSchema,
  type SdkFeedChange,
} from "../../shared/sdk-conversations";
import type { BosSdk } from "./service";

const projectIdSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .max(64);
const projectScopeSchema = z
  .string()
  .regex(/^(|0|[1-9]\d*)$/)
  .max(64);
const feedIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .max(64);
const MAX_SDK_FEED_TITLE_LENGTH = 50;

export function sdkFeedTitle(text: string): string {
  return [...text.trim().replace(/\s+/g, " ")]
    .slice(0, MAX_SDK_FEED_TITLE_LENGTH)
    .join("");
}
export const feedSchema = z
  .object({
    id: feedIdSchema,
    chat_id: feedIdSchema,
    name: z.string().max(120),
    project_id: projectIdSchema,
    project_name: z.string().max(120).optional(),
    thread_id: z.string().min(1).max(64),
    pin: z.number().int().optional(),
    chat_work: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
    last_message_send_at: z
      .string()
      .nullable()
      .transform((value) => value ?? undefined)
      .optional(),
    ext: z.unknown().optional(),
    unread_count: z.number().int().nonnegative().optional(),
    badge: z.number().int().nonnegative().optional(),
    mark_unread: z.number().int().optional(),
    is_archive: z.union([z.literal(0), z.literal(1)]).optional(),
  })
  .readonly();
export type SdkFeed = z.infer<typeof feedSchema>;

const feedDetailsSchema = z
  .object({
    id: feedIdSchema,
    chat: z.object({ pc_device_id: feedIdSchema.optional() }).passthrough().readonly().optional(),
    is_archive: z.union([z.literal(0), z.literal(1)]).optional(),
    project_id: projectIdSchema.optional(),
    project_name: z.string().max(120).optional(),
    run_id: z.union([z.string(), z.number()]).optional(),
    run_status: z.number().int().optional(),
  })
  .passthrough()
  .readonly();
export type SdkFeedDetails = z.infer<typeof feedDetailsSchema>;

const commonIndexSchema = z
  .object({
    is_archive: z.union([z.literal(0), z.literal(1)]),
    position: z.number().int().min(-1),
  })
  .readonly();
export type SdkCommonFeedIndex = z.infer<typeof commonIndexSchema>;

const createdFeedSchema = z
  .object({
    id: feedIdSchema,
    chat_id: feedIdSchema,
    name: z.string().max(120),
    project_id: projectIdSchema,
    project_name: z.string().max(120).optional(),
    thread_id: z.string().min(1).max(64),
    chat_work: z.union([z.literal(1), z.literal(2)]),
  })
  .readonly();
export type SdkCreatedFeed = z.infer<typeof createdFeedSchema>;

export const sdkFeedSettingsSchema = z
  .object({
    model: z
      .object({
        provider: z.string().min(1).max(200),
        model: z.string().min(1).max(200),
      })
      .passthrough()
      .nullable(),
    thinking: thinkingSchema.optional(),
    permission_tier: z.enum(["readonly", "ask", "auto"]),
  })
  .passthrough();
export type SdkFeedSettings = z.infer<typeof sdkFeedSettingsSchema>;

const createFeedInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => [...value].length <= MAX_SDK_FEED_TITLE_LENGTH,
        "Feed name must contain at most 50 characters",
      ),
    projectId: projectIdSchema.default("0"),
    chatWork: z.union([z.literal(1), z.literal(2)]),
    ext: sdkFeedSettingsSchema.optional(),
  })
  .strict();

const extObjectSchema = z.record(z.string(), z.unknown());

function checkExtSize(ext: Record<string, unknown>): void {
  if (Buffer.byteLength(JSON.stringify(ext), "utf8") > 256 * 1024)
    throw new Error("SDK Feed ext exceeds 256 KiB");
}

function projectScope(value?: string): string {
  return projectScopeSchema.parse(value ?? "");
}

function parseFeedList(raw: string): readonly SdkFeed[] {
  const rows = z.array(feedSchema).parse(JSON.parse(raw));
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw new Error("SDK Feed list contains duplicate IDs");
  return rows;
}

/** Feed facts and operations stay inside the Main-owned SDK boundary. */
export class SdkFeeds {
  private readonly extUpdates = new Map<string, Promise<boolean>>();
  constructor(
    private readonly sdk: Pick<
      BosSdk,
      | "loginState"
      | "createGroupChat"
      | "getPinnedFeedCount"
      | "getPinnedFeed"
      | "getRecentFeedCount"
      | "getRecentFeed"
      | "withUiScope"
      | "getArchiveFeedCount"
      | "getArchiveFeed"
      | "deleteFeed"
      | "getFeedCount"
      | "getFeed"
      | "getFeedIndex"
      | "getCommonFeedIndex"
      | "projectFeedListLocal"
      | "getFeedObject"
      | "updateFeed"
      | "updateGroup"
      | "feedSetProject"
    >,
    readonly runtimeTrace = new SdkRuntimeTrace(),
  ) {}

  async archivedCount(chatWork: 0 | 1 | 2): Promise<number> {
    const count = await this.sdk.getArchiveFeedCount(chatWork);
    if (!Number.isSafeInteger(count) || count < 0)
      throw new Error("SDK archive count is invalid");
    return count;
  }
  async archivedAt(chatWork: 0 | 1 | 2, position: number): Promise<SdkFeed> {
    if (!Number.isSafeInteger(position) || position < 0)
      throw new Error("SDK archive position is invalid");
    const raw = await this.sdk.getArchiveFeed(chatWork, position);
    if (!raw) throw new Error("SDK archive row is unavailable");
    const feed = feedSchema.parse(JSON.parse(raw));
    if (feed.is_archive !== 1)
      throw new Error("SDK archive row is not archived");
    return feed;
  }

  scope<T>(mode: 1 | 2, read: () => Promise<T>): Promise<T> {
    return this.sdk.withUiScope(mode, read);
  }
  async pinnedCount(): Promise<number> {
    return this.validCount(await this.sdk.getPinnedFeedCount());
  }
  async recentCount(type: 1 | 2): Promise<number> {
    return this.validCount(await this.sdk.getRecentFeedCount(type));
  }
  private validCount(count: number): number {
    if (!Number.isSafeInteger(count) || count < 0)
      throw new Error("Invalid SDK Feed count");
    return count;
  }
  async pinnedAt(position: number): Promise<SdkFeed | undefined> {
    const raw = await this.sdk.getPinnedFeed(position);
    return raw ? feedSchema.parse(JSON.parse(raw)) : undefined;
  }
  async recentAt(position: number, type: 1 | 2): Promise<SdkFeed | undefined> {
    const raw = await this.sdk.getRecentFeed(position, type);
    return raw ? feedSchema.parse(JSON.parse(raw)) : undefined;
  }
  async read(feedId: string): Promise<SdkFeed | undefined> {
    const readSequence = this.runtimeTrace.nextRead();
    try {
      const raw = await this.sdk.getFeedObject(feedIdSchema.parse(feedId));
      if (!raw) {
        this.runtimeTrace.observe(
          feedId,
          undefined,
          "feed_missing",
          readSequence,
        );
        return undefined;
      }
      const value = JSON.parse(raw);
      if (
        value === null ||
        (typeof value === "object" && !Object.keys(value).length)
      ) {
        this.runtimeTrace.observe(
          feedId,
          undefined,
          "feed_missing",
          readSequence,
        );
        return undefined;
      }
      const feed = feedSchema.parse(value);
      if (feed.id !== feedId) throw new Error("SDK Feed detail ID mismatch");
      this.runtimeTrace.observe(feedId, feed.ext, "feed_read", readSequence);
      return feed;
    } catch (error) {
      this.runtimeTrace.event("read_failed", feedId, {
        source: "feed_read",
        outcome: "failed",
        readSequence,
      });
      throw error;
    }
  }

  async count(
    projectId: string | undefined,
    chatWork: 0 | 1 | 2,
  ): Promise<number> {
    const count = await this.sdk.getFeedCount(
      projectScope(projectId),
      chatWork,
    );
    if (!Number.isInteger(count) || count < 0)
      throw new Error("SDK returned an invalid Feed count");
    return count;
  }

  async at(
    position: number,
    projectId: string | undefined,
    chatWork: 0 | 1 | 2,
  ): Promise<SdkFeed | undefined> {
    if (!Number.isInteger(position) || position < 0)
      throw new Error("Feed position must be a non-negative integer");
    const raw = await this.sdk.getFeed(
      position,
      projectScope(projectId),
      chatWork,
    );
    if (!raw) return undefined;
    return feedSchema.parse(JSON.parse(raw));
  }

  async index(
    projectId: string | undefined,
    feedId: string,
    chatWork: 0 | 1 | 2,
  ): Promise<number> {
    const position = await this.sdk.getFeedIndex(
      projectScope(projectId),
      feedIdSchema.parse(feedId),
      chatWork,
    );
    if (!Number.isInteger(position) || position < -1)
      throw new Error("SDK returned an invalid Feed position");
    return position;
  }

  async commonIndex(
    projectId: string | undefined,
    feedId: string,
    chatWork: 0 | 1 | 2,
  ): Promise<SdkCommonFeedIndex> {
    const raw = await this.sdk.getCommonFeedIndex(
      projectScope(projectId),
      feedIdSchema.parse(feedId),
      chatWork,
    );
    return commonIndexSchema.parse(JSON.parse(raw));
  }

  async listProject(
    projectId: string,
    includeArchive: boolean,
    chatWork: 0 | 1 | 2,
  ): Promise<readonly SdkFeed[]> {
    const scope = projectIdSchema.parse(projectId);
    if (!scope)
      throw new Error("SDK Feed list requires an explicit Project ID");
    const raw = await this.sdk.projectFeedListLocal(
      scope,
      includeArchive,
      chatWork,
    );
    return parseFeedList(raw);
  }

  async setProject(feedId: string, projectId: string): Promise<SdkFeed> {
    const id = feedIdSchema.parse(feedId);
    const project = projectIdSchema.parse(projectId);
    const raw = await this.sdk.feedSetProject(
      JSON.stringify({ feed_id: id, project_id: project }),
    );
    const response = z
      .object({ code: z.number().int(), data: z.unknown().optional() })
      .parse(JSON.parse(raw));
    if (response.code !== 0)
      throw new Error(`SDK feed_set_project failed with code ${response.code}`);
    const feed = feedSchema.parse(response.data);
    if (feed.id !== id || feed.project_id !== project)
      throw new Error("SDK Feed Project response mismatch");
    return feed;
  }

  async removeConversation(
    feedId: string,
    isCurrent: () => boolean,
    allowMissing = false,
    kind: "chat" | "work" = "chat",
  ): Promise<void> {
    const feed = await this.read(feedId);
    if (!isCurrent()) throw new Error("SDK conversation identity expired");
    // A previous delete may have succeeded before local cleanup failed.
    if (!feed && allowMissing) return;
    if (!feed || feed.chat_work !== (kind === "chat" ? 1 : 2) || feed.thread_id !== "0")
      throw new Error(`${kind === "chat" ? "Chat" : "Work"} Feed is unavailable`);
    await this.remove(feedId);
  }

  async remove(feedId: string): Promise<void> {
    const id = feedIdSchema.parse(feedId);
    if (
      !(await this.sdk.deleteFeed(
        JSON.stringify({
          feed_id_list: [id],
          delete_peer: false,
          remove_chat_from_list: true,
        }),
      ))
    )
      throw new Error("SDK delete_feed returned false");
  }

  async update(feedId: string, change: SdkFeedChange, renameIf?: (feed: SdkFeed) => boolean): Promise<boolean> {
    const value = sdkFeedChangeSchema.parse(change);
    if (value.name !== undefined) {
      // Feed.name is a projection. Updating it alone leaves Chat.name unchanged
      // and the next message/server refresh can restore the old title. The SDK
      // group API also owns local/offline Chat persistence before binding.
      const feed = await this.read(feedId);
      if (!feed || feed.thread_id !== "0")
        throw new Error("SDK conversation unavailable for rename");
      if (renameIf && !renameIf(feed)) return false;
      if (
        !(await this.sdk.updateGroup(
          JSON.stringify({ chat_id: feed.chat_id, name: value.name }),
        ))
      )
        throw new Error("SDK update_group returned false");
      return true;
    }
    if (
      !(await this.sdk.updateFeed(
        JSON.stringify({
          id: feedIdSchema.parse(feedId),
          ...(value.pinned !== undefined ? { pin: value.pinned ? 1 : 0 } : {}),
          ...(value.archived !== undefined
            ? { is_archive: value.archived ? 1 : 0 }
            : {}),
        }),
      ))
    )
      throw new Error("SDK update_feed returned false");
    return true;
  }

  /** SDK replaces ext as a whole. Read its authoritative full object for every
   * write, preserving business fields and runtime fields owned by other flows.
   * There is no SDK compare-and-swap; this cannot prevent cross-device races. */
  async updateRuntime(
    feedId: string,
    runtime: {
      run_id: string;
      run_status: 1 | 2 | 3 | 4;
      display_status?: SdkDisplayStatus;
      owner_installation_id?: string;
      boot_id?: string;
      execution_id?: string;
      reason_code?: string | null;
      ended_at?: string | null;
      error?: unknown;
    },
    isCurrent: () => boolean,
    expectedRunId?: string,
  ): Promise<boolean> {
    return this.updateExt(
      feedId,
      (ext) => {
        const previousRuntime =
          ext.runtime === undefined ? {} : extObjectSchema.parse(ext.runtime);
        if (expectedRunId !== undefined) {
          const status = sdkConversationStatus({ runtime: previousRuntime });
          if (
            previousRuntime.run_id !== expectedRunId ||
            !sdkConversationIsActive(status)
          )
            return undefined;
        }
        const revision =
          typeof previousRuntime.revision === "number" &&
          Number.isSafeInteger(previousRuntime.revision)
            ? previousRuntime.revision + 1
            : 1;
        const retained = { ...previousRuntime };
        if (previousRuntime.run_id !== runtime.run_id)
          for (const key of [
            "execution_id",
            "owner_installation_id",
            "boot_id",
            "reason_code",
            "ended_at",
            "error",
          ])
            delete retained[key];
        if (runtime.run_status !== 4) delete retained.error;
        if (runtime.display_status === undefined)
          delete retained.display_status;
        delete retained.preparing;
        const preparation = runtime.display_status === "preparing" ? { display_status: "running", preparing: true } : {};
        return { ...ext, runtime: { ...retained, ...runtime, ...preparation, revision } };
      },
      isCurrent,
      true,
    );
  }

  async updateSettings(
    feedId: string,
    settings: Partial<
      Pick<SdkFeedSettings, "model" | "permission_tier" | "thinking">
    >,
    isCurrent: () => boolean | Promise<boolean>,
  ): Promise<boolean> {
    const patch = sdkFeedSettingsSchema
      .pick({ model: true, permission_tier: true, thinking: true })
      .partial()
      .strict()
      .parse(settings);
    return this.updateExt(
      feedId,
      (ext) => ({
        ...ext,
        ...patch,
        ...(patch.model
          ? {
              model: {
                ...(ext.model == null ? {} : extObjectSchema.parse(ext.model)),
                ...patch.model,
              },
            }
          : {}),
      }),
      isCurrent,
    );
  }

  /** Local runtime/settings writers must not read the same stale full ext and
   * overwrite each other. This queue does not claim cross-device atomicity. */
  private updateExt(
    feedId: string,
    merge: (
      ext: Record<string, unknown>,
    ) => Record<string, unknown> | undefined,
    isCurrent: () => boolean | Promise<boolean>,
    verifyRuntime = false,
  ): Promise<boolean> {
    const id = feedIdSchema.parse(feedId);
    const previous = this.extUpdates.get(id) ?? Promise.resolve(true);
    const operation = previous
      .catch(() => false)
      .then(async () => {
        if (!(await isCurrent())) {
          if (verifyRuntime)
            this.runtimeTrace.event("write_skipped", id, {
              reason: "not_current",
            });
          return false;
        }
        const details = await this.details(id);
        if (!(await isCurrent())) {
          if (verifyRuntime)
            this.runtimeTrace.event("write_skipped", id, {
              reason: "not_current",
            });
          return false;
        }
        if (!details)
          throw new Error("SDK Feed detail unavailable for ext update");
        const ext =
          details.ext === undefined ? {} : extObjectSchema.parse(details.ext);
        const completeExt = merge(ext);
        if (!completeExt) {
          if (verifyRuntime)
            this.runtimeTrace.event("write_skipped", id, {
              reason: "precondition_changed",
            });
          return false;
        }
        checkExtSize(completeExt);
        if (verifyRuntime)
          return writeSdkRuntime({
            id,
            ext: completeExt,
            trace: this.runtimeTrace,
            write: () =>
              this.sdk.updateFeed(JSON.stringify({ id, ext: completeExt })),
            readExt: async () => (await this.details(id))?.ext,
          });
        if (
          !(await this.sdk.updateFeed(JSON.stringify({ id, ext: completeExt })))
        )
          throw new Error("SDK Feed ext update was not accepted");
        return true;
      });
    this.extUpdates.set(id, operation);
    void operation
      .finally(() => {
        if (this.extUpdates.get(id) === operation) this.extUpdates.delete(id);
      })
      .catch(() => undefined);
    return operation;
  }

  async details(feedId: string): Promise<SdkFeedDetails | undefined> {
    const id = feedIdSchema.parse(feedId);
    const readSequence = this.runtimeTrace.nextRead();
    try {
      const raw = await this.sdk.getFeedObject(id);
      if (!raw) {
        this.runtimeTrace.observe(id, undefined, "feed_missing", readSequence);
        return undefined;
      }
      const details = feedDetailsSchema.parse(JSON.parse(raw));
      if (details.id !== id) throw new Error("SDK Feed detail ID mismatch");
      this.runtimeTrace.observe(id, details.ext, "feed_details", readSequence);
      return details;
    } catch (error) {
      this.runtimeTrace.event("read_failed", id, {
        source: "feed_details",
        outcome: "failed",
        readSequence,
      });
      throw error;
    }
  }

  async create(input: {
    name: string;
    projectId?: string;
    chatWork: 1 | 2;
    ext?: SdkFeedSettings;
  }): Promise<SdkCreatedFeed> {
    const { name, projectId, chatWork, ext } =
      createFeedInputSchema.parse(input);
    if (ext) checkExtSize(ext);
    const login = await this.sdk.loginState();
    if (login.loggedIn && !login.deviceId)
      throw new Error("SDK Feed device identity unavailable");
    const params = {
      name,
      receiver_ids: ["10000"],
      chat_work: chatWork,
      project_id: projectId,
      e2e: 1,
      ...(login.loggedIn ? { pc_device_id: login.deviceId } : {}),
      ...(ext ? { ext } : {}),
    };
    const raw = await this.sdk.createGroupChat(JSON.stringify(params));
    const response = z
      .object({
        code: z.number().int(),
        data: z.unknown().optional(),
      })
      .passthrough()
      .parse(JSON.parse(raw));
    if (response.code !== 0)
      throw new Error(
        `SDK create_group_chat failed with code ${response.code}`,
      );
    const created = createdFeedSchema.parse(response.data);
    if (created.project_id !== projectId)
      throw new Error("SDK Feed Project ID mismatch");
    if (created.chat_work !== chatWork)
      throw new Error("SDK Feed chat_work mismatch");
    return created;
  }
}
