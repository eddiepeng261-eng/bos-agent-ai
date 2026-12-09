import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { UsageRead, UsageResult, UsageSession } from "../../shared/usage";
import { UsageStore } from "./store";

const MAX_SNAPSHOTS = 4;
const LIFETIME = 15 * 60_000;
type Snapshot = {
  store: UsageStore;
  sessions: readonly UsageSession[];
  updatedAt: number;
};

/** Owns bounded WAL read transactions; collection never changes a published view. */
export class UsageSnapshots {
  private readonly views = new Map<string, Snapshot>();
  constructor(
    private readonly writer: UsageStore,
    private readonly now = Date.now,
  ) {}

  expire() {
    for (const [id, view] of this.views) {
      if (this.now() - view.updatedAt < LIFETIME) continue;
      view.store.close();
      this.views.delete(id);
    }
  }

  revoke() {
    for (const view of this.views.values()) view.store.close();
    this.views.clear();
  }

  async collect(sessions: readonly UsageSession[], zone: string) {
    // Each pass reads at most 8 MiB, including at most 2 MiB of any one file.
    while (this.writer.ingest(sessions, zone)) await setImmediate();
  }

  async read(
    read: UsageRead,
    sessions: readonly UsageSession[],
  ): Promise<UsageResult> {
    this.expire();
    if (read.type === "snapshot") {
      await this.collect(sessions, read.timeZone);
      while (this.views.size >= MAX_SNAPSHOTS) {
        const oldest = this.views.entries().next().value!;
        oldest[1].store.close();
        this.views.delete(oldest[0]);
      }
      const id = randomUUID();
      const updatedAt = this.now();
      this.views.set(id, {
        store: this.writer.snapshot(),
        sessions,
        updatedAt,
      });
      return { type: "snapshot", id, updatedAt };
    }
    let store = this.writer;
    let captured = sessions;
    if (read.snapshotId) {
      const view = this.views.get(read.snapshotId);
      if (!view || view.store.timeZone !== read.timeZone)
        throw new Error("Usage snapshot expired; refresh usage");
      store = view.store;
      captured = view.sessions;
    } else {
      // Direct bridge callers also wait for a complete pass, without keeping a lease.
      await this.collect(sessions, read.timeZone);
    }
    if (read.type === "models") return { type: "models", data: store.models() };
    if (read.type === "activity")
      return {
        type: "activity",
        data: store.activity(),
        incomplete: store.incompleteHistory(),
      };
    if (read.type === "overview")
      return {
        type: "overview",
        data: store.overview(
          read.scope,
          captured,
          read.by,
          read.offset,
          read.trendGroup,
        ),
      };
    const session = captured.find((item) => item.sessionId === read.sessionId);
    if (!session || !sessions.some((item) => item.sessionId === read.sessionId))
      throw new Error("Usage session unavailable");
    return read.type === "context"
      ? {
          type: "context",
          ...store.contextHistory(read.sessionId, read.offset),
        }
      : {
          type: "session",
          data: store.detail(read.scope, session, read.offset),
        };
  }
}
