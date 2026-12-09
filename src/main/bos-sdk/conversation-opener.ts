import { restoreSdkChatWorkspaces } from "./chat-workspace";
import { sdkPromptContext } from "./message-history";
import { randomUUID } from "node:crypto";
import type { BosSdk } from "./service";
import type { SdkFeed, SdkFeeds } from "./feeds";
import type { NamedProject } from "../../shared/workspace";
import type {
  OmpSessionIndexStore,
  OmpSessionRecord,
} from "../omp/session-index";
import { prepareSdkConversationWorkspace } from "./conversation-workspace";

/** A local creation receipt identifies the Feed while its directory ID is settling. */
export async function readFeedForOpen(
  feeds: Pick<SdkFeeds, "read">,
  id: string,
  created: SdkFeed | undefined,
  current: () => boolean,
): Promise<SdkFeed> {
  const feed = created ?? await feeds.read(id);
  if (!current()) throw new Error("SDK conversation identity expired");
  if (!feed || feed.is_archive === 1) throw new Error("SDK Feed is unavailable");
  return feed;
}

/** Opens exactly one Feed by ID; execution associations do not require a list scan. */
export class SdkConversationOpener {
  private epoch = 0;
  invalidate(): void {
    this.epoch++;
    this.openQueue.clear();
  }
  async promptContext(record: OmpSessionRecord): Promise<string> {
    if (!record.sdkConversation) return "";
    // Background preparation must not replace the visible page's message window.
    const rows = await this.sdk.history.load(record.sdkConversation.feedId);
    return sdkPromptContext(rows);
  }
  restore(projects: readonly NamedProject[]): Promise<void> {
    return restoreSdkChatWorkspaces(this.index, this.sessionRoot, [
      this.workspaceRoot,
      ...projects.flatMap((project) => (project.cwd ? [project.cwd] : [])),
    ]);
  }
  private readonly openQueue = new Map<string, Promise<string>>();
  constructor(
    private readonly sdk: Pick<BosSdk, "feedIds" | "history">,
    private readonly index: OmpSessionIndexStore,
    private readonly workspaceRoot: string,
    private readonly sessionRoot: string,
  ) {}
  open(
    feedId: string,
    loadFeed: () => Promise<SdkFeed>,
    projects: readonly NamedProject[],
  ): Promise<string> {
    feedId = this.sdk.feedIds.resolve(feedId);
    // Replacement can arrive while an open is awaiting I/O. Both IDs share that operation.
    for (const [pendingId, operation] of this.openQueue)
      if (this.sdk.feedIds.resolve(pendingId) === feedId) return operation;
    const epoch = this.epoch;
    const assertCurrent = () => {
      if (epoch !== this.epoch)
        throw new Error("SDK conversation identity expired");
    };
    const operation = (async () => {
      const feed = await loadFeed();
      assertCurrent();
      const records = await this.index.list();
      assertCurrent();
      const currentId = this.sdk.feedIds.resolve(feedId);
      let record = records.find(
        (item) =>
          item.sdkConversation &&
          this.sdk.feedIds.resolve(item.sdkConversation.feedId) === currentId,
      );
      const sessionId = record?.sessionId ?? randomUUID();
      const cwd = await prepareSdkConversationWorkspace({
        sessionId,
        record,
        feed,
        workspaceRoot: this.workspaceRoot,
        chatSessionRoot: this.sessionRoot,
        projects,
        index: this.index,
      });
      assertCurrent();
      if (!record) {
        record = await this.index.create({
          sessionId,
          cwd,
          title: feed.name || "SDK conversation",
          permissionProfile: feed.chat_work === 1 ? "ask" : "default",
          kind: feed.chat_work === 1 ? "chat" : "work",
        });
        assertCurrent();
        await this.index.saveSdkConversation(record.sessionId, {
          feedId: this.sdk.feedIds.resolve(feedId),
        });
      }
      if (record.archivedAt) await this.index.archive(record.sessionId, false);
      assertCurrent();
      return record.sessionId;
    })();
    this.openQueue.set(feedId, operation);
    void operation
      .finally(() => {
        if (this.openQueue.get(feedId) === operation)
          this.openQueue.delete(feedId);
      })
      .catch(() => {});
    return operation;
  }
}
