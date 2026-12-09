import type { SdkWorkTimelineRequest, SdkWorkTimelineResult } from "../../shared/sdk-work-timeline";
import type { HistoryEntry } from "../../shared/workspace";
import type { SdkMessageHistory, SdkMessageView } from "./message-history";

export class SdkWorkTimeline {
  private pending?: {scope: string; version: number; result: Promise<SdkWorkTimelineResult>};

  constructor(private readonly history: Pick<SdkMessageHistory, "scan" | "page">) {}

  read(
    feed: string, request: SdkWorkTimelineRequest, assertActive: () => void,
    project: (rows: readonly SdkMessageView[]) => HistoryEntry[] | Promise<HistoryEntry[]>,
  ): Promise<SdkWorkTimelineResult> {
    if (request.action === "around")
      return this.around(feed, request.target, assertActive, project);
    if (this.pending?.scope === request.scope && this.pending.version === request.version) return this.pending.result;
    const result = this.index(feed, assertActive, project);
    this.pending = {scope: request.scope, version: request.version, result};
    void result.finally(() => {
      if (this.pending?.result === result) this.pending = undefined;
    }).catch(() => {});
    return result;
  }

  private async index(
    feed: string, assertActive: () => void,
    project: (rows: readonly SdkMessageView[]) => HistoryEntry[] | Promise<HistoryEntry[]>,
  ): Promise<SdkWorkTimelineResult> {
    const rows = await this.history.scan(feed, assertActive);
    assertActive();
    const positions = new Map(rows.map(row => [row.id, row.position]));
    const entries = await project(rows);
    assertActive();
    return {
      kind: "index",
      markers: entries.filter(entry => entry.kind === "user")
        .map(entry => ({id: entry.id, position: positions.get(entry.id) ?? null})),
    };
  }

  private async around(
    feed: string, target: {id: string; position: number}, assertActive: () => void,
    project: (rows: readonly SdkMessageView[]) => HistoryEntry[] | Promise<HistoryEntry[]>,
  ): Promise<SdkWorkTimelineResult> {
    const page = await this.history.page(feed, target, "around", assertActive);
    assertActive();
    const entries = await project(page.rows);
    assertActive();
    const index = entries.findIndex(entry => entry.kind === "user" && entry.id === target.id);
    if (index < 0) throw new Error("SDK timeline target is unavailable");
    const first = page.hasMoreBefore ? entries.findIndex(entry => entry.kind === "user") : 0;
    return {kind: "page", entries: entries.slice(first)};
  }
}
