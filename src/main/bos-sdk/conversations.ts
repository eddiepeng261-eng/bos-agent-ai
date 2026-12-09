import { SdkFeedReadback } from "./feed-readback";
import { SdkConversationTitles } from "./conversation-titles";
import { SdkConversationReads } from "./conversation-reads";
import {
  visibleConversationFeeds,
  SdkConversationListProjection,
} from "./conversation-directory-projection";
import { SdkArchivedFeeds } from "./archived-feeds";
import { SdkNativeReplyLinks, SdkRuntimeHistory } from "./runtime-history";
import type { SdkCreatedFeed, SdkFeed } from "./feeds";
import type { SdkMessageView } from "./message-history";
import type {
  OmpSessionIndexStore,
  OmpSessionRecord,
} from "../omp/session-index";
import type { NamedProject } from "../../shared/workspace";
import type { AgentState, TurnPart } from "../../shared/agent";
import type { SdkConversationList } from "../../shared/sdk-conversations";
import { SdkCallbackType } from "../../shared/enums/sdk";
import { SdkFeedDirectory } from "./feed-directory";
import { SdkSelectedFeed } from "./selected-feed";
import { readFeedForOpen, SdkConversationOpener } from "./conversation-opener";
import { SdkConversationWindow } from "./conversation-window";
import { SdkWorkTimeline } from "./timeline";
import type { SdkWorkTimelineRequest } from "../../shared/sdk-work-timeline";
import { projectConversationHistory, projectSdkHistory, type ConversationHistorySdk } from "./conversation-history-projection";
import type { SdkMessageRead } from "../../shared/sdk-message-read";

/** SDK owns visible Feed membership/history; local UUIDs only identify execution records. */
export class SdkConversations {
  localResources?: Pick<
    import("./local-resource-sync").LocalResourceSync,
    "history" | "generatedImageDeliveries"
  >;
  private readonly runtimeHistory = new SdkRuntimeHistory();
  observeRun(state: AgentState): void {
    this.runtimeHistory.observe(state);
  }
  readonly directory: SdkFeedDirectory;
  readonly titles: SdkConversationTitles;
  readonly archives: SdkArchivedFeeds;
  private readonly selection: SdkSelectedFeed;
  private readonly createdFeeds = new Map<string, SdkFeed>();
  private readonly feedReads = new SdkFeedReadback();
  private stopped = false;
  private generation = 0;
  get accountGeneration() { return this.generation; }
  observeUnread(listener?: (id: string) => void) { this.selection.onUnread = listener; }
  private readonly projection = new SdkConversationListProjection();
  private readonly window: SdkConversationWindow;
  private readonly reads: SdkConversationReads;
  private readonly timeline: SdkWorkTimeline;
  private readonly runtimeParents = new Map<
    string,
    { runId: string; messageId: string; deliveryId?: string }
  >();
  private readonly nativeReplies = new SdkNativeReplyLinks();
  private readonly unsubscribe: () => void;
  private readonly opener: SdkConversationOpener;
  constructor(
    private readonly sdk: ConversationHistorySdk,
    index: OmpSessionIndexStore,
    workspaceRoot: string,
    private readonly sessionRoot: string,
    private readonly changed: () => void,
    private readonly attachmentRoot?: string,
  ) {
    this.titles = new SdkConversationTitles(index, sdk.feeds, sdk.feedIds.resolve,
      () => this.generation, id => this.refreshFeed(id));
    this.window = new SdkConversationWindow(sdk.history, sdk.feedIds.resolve, changed);
    this.reads = new SdkConversationReads(this.window, sdk.reads, feed => this.refreshFeed(feed));
    this.timeline = new SdkWorkTimeline(sdk.history);
    this.archives = new SdkArchivedFeeds(sdk, changed);
    this.directory = new SdkFeedDirectory(sdk, () => this.invalidateArchives(), id => this.refreshFeed(id));
    this.selection = new SdkSelectedFeed(sdk.feedIds.resolve);
    this.opener = new SdkConversationOpener(
      sdk,
      index,
      workspaceRoot,
      sessionRoot,
    );
    index.setSdkFeedResolver(sdk.feedIds.resolve);
    this.unsubscribe = sdk.pushes.subscribe(null, ({ type, payload }) => {
      if (type === SdkCallbackType.RefreshFeedThreads && typeof payload.feed_id === "string")
        return this.invalidateHistory(payload.feed_id);
      if (type === SdkCallbackType.RefreshFeeds) {
        const projectId = payload.project_id;
        if (
          projectId === undefined ||
          projectId === "" ||
          (typeof projectId === "string" &&
            projectId.length <= 64 &&
            /^(0|[1-9]\d*)$/.test(projectId))
        ) {
          this.invalidateArchives();
          this.directory.invalidateProject(projectId);
        }
      } else if (type === SdkCallbackType.UpdateFeeds || type === SdkCallbackType.UpdateUnreadCount) {
        if (
          typeof payload.feed_id === "string" &&
          payload.feed_id.length <= 64 &&
          /^[1-9]\d*$/.test(payload.feed_id)
        ) {
          const id = sdk.feedIds.resolve(payload.feed_id);
          if (!this.directory.invalidateFeed(id))
            this.archives.trackUpdate(id, this.refreshFeed(id), () => this.directory.settle());
        }
      } else if (type === SdkCallbackType.RefreshProjects) {
        this.directory.invalidatePinnedProjects();
      } else if (type === SdkCallbackType.RefreshPinnedFeeds) {
        this.directory.invalidatePinned();
      } else if (type === SdkCallbackType.DeleteFeed) {
        this.archives.invalidate();
        this.directory.invalidateProject();
        if (typeof payload.feed_id !== "string") {
          this.changed();
          return;
        }
        this.forgetFeed(this.sdk.feedIds.resolve(payload.feed_id));
      } else if (
        (
          [
            SdkCallbackType.RefreshProjects,
            SdkCallbackType.UserLoginSuccess,
            SdkCallbackType.SessionExpired,
            SdkCallbackType.PcUnbound,
            SdkCallbackType.ReplaceLocalFeed,
          ] as number[]
        ).includes(type)
      ) {
        this.archives.invalidate();
        this.directory.invalidateProject();
        if (
          (
            [
              SdkCallbackType.UserLoginSuccess,
              SdkCallbackType.SessionExpired,
              SdkCallbackType.PcUnbound,
            ] as number[]
          ).includes(type)
        ) this.resetAfterDataClear();
        if (type === SdkCallbackType.ReplaceLocalFeed) {
          this.selection.replaced(payload);
          if (this.window.replaced(payload)) this.reads.reset();
          this.changed();
        }
      }
      if (
        type === SdkCallbackType.RefreshMessageList &&
        typeof payload.feed_id === "string" &&
        this.window.matches(payload.feed_id)
      ) {
        // Native structural updates can change the set of visible prompts outside the active page.
        const timelineChanged = payload.op_type === 4 || payload.op_type === 9 || payload.op_type === 10;
        if (timelineChanged) this.window.invalidateTimeline();
        if (
          payload.op_type === 10 ||
          typeof payload.message_id !== "string" ||
          !payload.message_id ||
          !Number.isSafeInteger(payload.pos) ||
          Number(payload.pos) < 0
        ) {
          // op10 invalidates the window; it does not identify a message.
          // Repeated invalidations share the next requested history load.
          this.invalidateHistory(payload.feed_id);
          return;
        }
        this.window.patchMessage(
          Number(payload.pos), payload.message_id,
          typeof payload.client_msg_id === "string" ? payload.client_msg_id : undefined,
          timelineChanged,
        );
      }
    });
  }
  invalidateHistory(feedId?: string): void {
    if (!this.stopped) this.window.invalidate(feedId);
  }
  resetAfterDataClear(): void {
    this.generation++;
    this.titles.clear();
    this.opener.invalidate();
    this.archives.reset();
    this.directory.reset();
    this.resetHistory();
    this.runtimeParents.clear();
    this.nativeReplies.clear();
    this.runtimeHistory.clear();
    this.createdFeeds.clear();
    this.selection.feed = undefined;
    this.selection.unavailable.clear();
    this.projection.invalidate();
    this.changed();
  }
  private invalidateArchives(): void {
    this.archives.invalidate();
    if (this.archives.state.status !== "loading") this.changed();
  }
  reconcileProjects(projectIds: readonly string[]): void {
    this.directory.reconcileProjects(projectIds);
    for (const [id, feed] of this.createdFeeds)
      if (feed.project_id !== "0" && !projectIds.includes(feed.project_id))
        this.createdFeeds.delete(id);
  }
  async refresh(projectIds: readonly string[], force = false): Promise<void> {
    await this.directory.refresh(projectIds, force);
    if (this.selection.feed)
      await this.validateSelected(this.selection.feed.id);
    for (const [id, feed] of this.createdFeeds)
      if (
        !this.directory.projectIds.includes(feed.project_id) ||
        [...this.directory.feeds, ...this.archives.feeds].some(
          (row) => row.id === this.sdk.feedIds.resolve(id),
        )
      )
        this.createdFeeds.delete(id);
  }
  restoreChatWorkspaces(projects: readonly NamedProject[]): Promise<void> {
    return this.opener.restore(projects);
  }
  async snapshot(
    records: readonly OmpSessionRecord[],
    selectedId?: string | null,
  ): Promise<SdkConversationList> {
    const selected = records.find((record) => record.sessionId === selectedId)
      ?.sdkConversation?.feedId;
    if (
      selected &&
      !this.createdFeed(this.sdk.feedIds.resolve(selected)) &&
      !this.selection.unavailable.has(selected) &&
      this.selection.feed?.id !== selected
    )
      await this.validateSelected(selected);
    await this.archives.refresh().catch(() => {});
    return this.snapshotCached(records);
  }
  snapshotCached(records: readonly OmpSessionRecord[]): SdkConversationList {
    return this.projection.snapshot(
      this.directory.status,
      visibleConversationFeeds(this.directory.feeds, this.selection.feed, this.createdFeeds.values(), this.sdk.feedIds.resolve),
      this.archives,
      records,
      this.sdk.feedIds.resolve,
      [...this.selection.unavailable],
    );
  }
  async deleteConversation(feedId: string, allowMissing = false, kind: "chat" | "work" = "chat"): Promise<void> {
    this.titles.forget(feedId);
    const generation = this.generation;
    const current = () => !this.stopped && generation === this.generation;
    const id = this.sdk.feedIds.resolve(feedId);
    await this.sdk.feeds.removeConversation(id, current, allowMissing, kind);
    if (current()) this.forgetFeed(id);
  }
  private forgetFeed(id: string): void {
    this.archives.invalidate();
    this.directory.remove(id);
    this.directory.invalidateProject();
    for (const key of this.createdFeeds.keys())
      if (this.sdk.feedIds.resolve(key) === id) this.createdFeeds.delete(key);
    if (this.window.matches(id)) this.resetHistory();
    this.selection.remove(id);
    this.changed();
  }
  deleteArchived(feedId: string): Promise<void> {
    return this.archives.remove(feedId);
  }
  private async validateSelected(id: string): Promise<void> {
    id = this.sdk.feedIds.resolve(id);
    const generation = this.generation;
    const missing = await this.selection.refresh(
      id,
      () => this.sdk.feeds.read(id),
      () => !this.stopped && generation === this.generation,
    );
    if (missing)
      for (const key of this.createdFeeds.keys())
        if (this.sdk.feedIds.resolve(key) === id) this.createdFeeds.delete(key);
  }
  async refreshFeed(feedId: string): Promise<void> {
    const generation = this.generation;
    const id = this.sdk.feedIds.resolve(feedId);
    const archived = this.archives.feeds.findIndex(row => row.id === id);
    const feed = await this.feedReads.read(id, this.sdk.feeds, archived);
    if (this.stopped || generation !== this.generation || !feed) return;
    this.selection.replace(feed);
    for (const id of this.createdFeeds.keys())
      if (this.sdk.feedIds.resolve(id) === feed.id) this.createdFeeds.set(id, feed);
    if (!this.archives.replace(feed)) this.directory.replace(feed, false);
    if (archived >= 0 && feed.is_archive !== 1) {
      this.directory.invalidateProject(feed.project_id);
      this.directory.invalidatePinned();
    }
    this.projection.invalidate();
    this.changed();
  }
  async setProject(feedId: string, projectId: string): Promise<void> {
    feedId = this.sdk.feedIds.resolve(feedId);
    const feed = await this.sdk.feeds.setProject(feedId, projectId);
    const previous = this.feed(feedId);
    if (this.selection.feed?.id === feedId) this.selection.feed = feed;
    this.directory.replace(feed);
    for (const [id, row] of this.createdFeeds)
      if (this.sdk.feedIds.resolve(row.id) === feedId)
        this.createdFeeds.delete(id);
    this.createdFeeds.set(feedId, feed);
    this.directory.invalidateProject(previous?.project_id ?? feed.project_id);
    this.directory.invalidateProject(feed.project_id);
    this.projection.invalidate();
    this.changed();
  }
  async update(
    feedId: string,
    change: import("../../shared/sdk-conversations").SdkFeedChange,
  ): Promise<void> {
    if (change.name !== undefined) return this.titles.rename(feedId, change.name);
    if (change.archived) this.titles.forget(feedId);
    await this.refresh(this.directory.projectIds.filter((id) => id !== "0"));
    feedId = this.sdk.feedIds.resolve(feedId);
    const details = await this.sdk.feeds.details(feedId);
    if (!details) throw new Error("SDK Feed is unavailable");
    await this.sdk.feeds.update(feedId, change);
    if (change.archived !== undefined) {
      this.archives.invalidate();
      this.directory.invalidateProject(details.project_id);
      this.directory.invalidatePinned();
    }
    for (const [id, feed] of this.createdFeeds) {
      if (this.sdk.feedIds.resolve(id) !== feedId) continue;
      if (change.archived) this.createdFeeds.delete(id);
      else if (change.pinned !== undefined)
        this.createdFeeds.set(id, { ...feed, pin: change.pinned ? 1 : 0 });
    }
    this.directory.invalidateFeed(feedId);
    if (change.pinned !== undefined) this.directory.invalidatePinned();
    if (change.archived) this.directory.remove(feedId);
    this.selection.setArchived(feedId, change.archived);
    await this.refresh(this.directory.projectIds.filter((id) => id !== "0"));
    this.changed();
  }
  async open(
    feedId: string,
    projects: readonly NamedProject[],
    select = true,
  ): Promise<string> {
    const generation = this.generation;
    const sessionId = await this.opener.open(
      feedId,
      async () => {
        const id = this.sdk.feedIds.resolve(feedId);
        const feed = await readFeedForOpen(this.sdk.feeds, id,
          select ? this.createdFeed(id) : undefined,
          () => !this.stopped && generation === this.generation);
        this.selection.feed = feed;
        return feed;
      },
      projects,
    );
    // Each selecting caller must reset history, including one joining a remote open.
    if (select) this.resetHistory();
    return sessionId;
  }
  openCreated(
    feed: SdkCreatedFeed,
    projects: readonly NamedProject[],
  ): Promise<string> {
    // Only the validated result of our SDK create call may precede directory publication.
    // SDK still owns visible membership; this creates only the local execution link.
    return this.opener.open(feed.id, async () => feed, projects);
  }
  resetHistory(): void { this.reads.reset(); this.window.reset(); }

  readTimeline(record: OmpSessionRecord, request: SdkWorkTimelineRequest) {
    const feed = record.sdkConversation?.feedId;
    if (!feed || record.kind !== "work") throw new Error("SDK timeline is unavailable");
    const assertActive = () => {
      if (this.stopped) throw new Error("SDK conversations stopped");
      this.window.assertScope(feed, request.scope, request.version);
    };
    assertActive();
    return this.timeline.read(feed, request, assertActive, rows => this.projectHistory(record, feed, rows, request.action === "around"));
  }

  private async projectHistory(record: OmpSessionRecord, feed: string, rows: readonly SdkMessageView[], threads = true) {
    return projectSdkHistory(record.sessionId, feed, rows, this.localResources, this.attachmentRoot, threads ? this.sdk : undefined, () => this.generation);
  }

  async history(
    record: OmpSessionRecord,
    isCurrent: boolean,
    liveRunId?: string | null,
    turnParts: readonly TurnPart[] = [],
    before?: string,
    background = false,
  ) {
    const empty = { messageCount: 0, firstMessage: "", lastMessageAt: null };
    if (!isCurrent)
      return { history: null, summary: empty, unavailable: false, sdkHistoryBefore: undefined };
    const parent = this.runtimeParents.get(record.sessionId);
    const feed = record.sdkConversation!.feedId;
    if (this.stopped) throw new Error("SDK conversations stopped");
    const { rows, sdkHistoryBefore, sdkHistoryScope, sdkTimelineRevision, readWindow } = await this.window.read(feed, before, background);
    return projectConversationHistory({
      record, feed, rows, parent, liveRunId, turnParts,
      runtimeExt: this.feed(feed)?.ext,
      currentParent: () => this.runtimeParents.get(record.sessionId),
      project: rows => this.projectHistory(record, feed, rows),
      nativeReplies: this.nativeReplies, runtimeHistory: this.runtimeHistory,
      sessionRoot: this.sessionRoot, localResources: this.localResources, readWindow,
      sdkHistoryBefore, sdkHistoryScope, sdkTimelineRevision,
    });
  }
  readMessages(record: OmpSessionRecord, request: SdkMessageRead, selected: () => Promise<void>) {
    return this.reads.read(record.sdkConversation!.feedId, request, selected);
  }

  feed(feedId: string) {
    feedId = this.sdk.feedIds.resolve(feedId);
    if (
      this.selection.feed &&
      this.sdk.feedIds.resolve(this.selection.feed.id) === feedId
    )
      return this.selection.feed;
    const synced = this.directory.feeds.find((feed) => feed.id === feedId);
    if (synced) return synced;
    return this.createdFeed(feedId);
  }
  private createdFeed(id: string) {
    for (const feed of this.createdFeeds.values())
      if (this.sdk.feedIds.resolve(feed.id) === id) return { ...feed, id };
  }
  /** SDK creation receipts are visible until the SDK directory publishes their formal IDs. */
  publishCreated(feed: SdkCreatedFeed): void {
    if (this.stopped) return;
    this.titles.created(feed);
    if (this.feed(feed.id)) return;
    this.createdFeeds.set(feed.id, feed);
    while (this.createdFeeds.size > 16)
      this.createdFeeds.delete(this.createdFeeds.keys().next().value!);
    this.directory.invalidateProject(feed.project_id);
    this.changed();
  }
  parent(sessionId: string) {
    return this.runtimeParents.get(sessionId);
  }
  markRun(
    sessionId: string,
    runId: string | null | undefined,
    parent: Promise<string>,
    deliveryId?: string,
  ) {
    if (!runId) return;
    this.runtimeHistory.bind(sessionId, runId, parent, deliveryId);
    const value = { runId, messageId: "", deliveryId };
    this.runtimeParents.set(sessionId, value);
    void parent
      .then((messageId) => {
        if (this.runtimeParents.get(sessionId) === value) {
          value.messageId = messageId;
          this.changed();
        }
      })
      .catch(() => {});
  }
  promptContext(record: OmpSessionRecord): Promise<string> {
    return this.opener.promptContext(record);
  }

  async dispose() {
    this.stopped = true;
    this.generation++;
    this.titles.clear();
    this.opener.invalidate();
    this.unsubscribe();
    const pendingHistory = this.window.pending;
    this.resetHistory();
    await Promise.allSettled(
      [
        this.reads.dispose(),
        this.directory.dispose(),
        this.archives.dispose(),
        pendingHistory,
      ].filter(Boolean),
    );
    this.runtimeParents.clear();
    this.nativeReplies.clear();
    this.runtimeHistory.clear();
    this.createdFeeds.clear();
  }
}
