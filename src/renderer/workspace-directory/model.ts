import { createStore, type StoreApi } from "zustand/vanilla";
import {
  SIDEBAR_PAGE_SIZE,
  type SdkDirectoryBridge,
  type SdkDirectorySnapshot,
} from "../../shared/sdk-directory";
import { directoryDay, isDateScope, presentDateWindow } from "./date-window";
import type { DirectoryRange } from "./viewport";

type ProjectPages = Readonly<{
  ids: readonly string[];
  firstPageIds: readonly string[];
  membership?: string;
  hasMore: boolean;
  pending?: "initial" | "refresh" | "append" | "reorder";
  error: boolean;
}>;
const initialProjects: ProjectPages = { ids: [], firstPageIds: [], hasMore: false, error: false };
type Projection = Readonly<{
  snapshot?: SdkDirectorySnapshot;
  error: boolean;
  projects: ProjectPages;
  projectsMode?: 1 | 2;
}>;
export type DirectoryStore = Pick<
  StoreApi<Projection>,
  "getState" | "getInitialState" | "subscribe"
>;
/** One view-scoped, read-only Renderer projection of Main's bounded directory. */
export class WorkspaceDirectoryModel {
  private readonly store = createStore<Projection>(() => ({ error: false, projects: initialProjects }));
  readonly stateStore: DirectoryStore = this.store;
  private epoch = 0;
  private mode: 1 | 2 = 2;
  private unsubscribe?: () => void;
  private readonly snapshots = new Map<1 | 2, SdkDirectorySnapshot>();
  private readonly firstProjectPages = new Map<1 | 2, ProjectPages>();
  private activeToken?: string;
  private dateDay = directoryDay();
  private ranges: readonly DirectoryRange[] = [];
  private projectGeneration = 0;
  private projectPage = 0;
  private firstProjectPage = initialProjects;
  private projectMembership?: string;
  private projectExpanded = false;

  projectsFor(mode: 1 | 2): ProjectPages {
    return this.firstProjectPages.get(mode) ?? initialProjects;
  }

  resetProjects(): void {
    this.firstProjectPages.delete(this.mode);
    this.firstProjectPage = initialProjects;
    this.projectMembership = undefined;
    this.restoreFirstProjectPage(0);
  }

  private restoreFirstProjectPage(page: 0 | 1): void {
    this.projectGeneration++;
    this.projectPage = page;
    this.store.setState({ projects: this.firstProjectPage, projectsMode: this.mode });
  }

  setProjectDisclosure(token: string, expanded: boolean, membership: string): void {
    if (token !== this.activeToken) return;
    this.projectExpanded = expanded;
    if (membership !== this.projectMembership) {
      this.projectMembership = membership;
      this.refreshProjectPages();
      return;
    }
    if (this.store.getState().projects.pending === "reorder") return;
    if (expanded) {
      if (this.projectPage === 0) void this.loadProjects();
    } else if (this.projectPage > 0 && this.store.getState().projects !== this.firstProjectPage) {
      // Drop the expanded page count, but keep the first page for this directory.
      this.restoreFirstProjectPage(1);
    }
  }

  refreshProjectPages(): void {
    if (this.store.getState().projects.pending === "reorder") return;
    if (!this.projectExpanded) {
      this.restoreFirstProjectPage(0);
      return;
    }
    this.projectGeneration++;
    this.projectPage = 0;
    void this.readProjectPage();
  }

  async loadProjects(): Promise<void> {
    if (!this.store.getState().projects.pending) await this.readProjectPage();
  }

  async reorderProjects(
    token: string,
    source: string,
    target: string,
    position: "before" | "after",
    save: (ids: string[]) => Promise<unknown>,
  ): Promise<void> {
    const previous = this.store.getState().projects;
    const ids = [...previous.firstPageIds];
    const from = ids.indexOf(source);
    if (token !== this.activeToken || this.mode !== 2 || previous.pending ||
        previous.error || from < 0 || !ids.includes(target) || source === target) return;
    ids.splice(from, 1);
    ids.splice(ids.indexOf(target) + (position === "after" ? 1 : 0), 0, source);
    if (ids.every((id, index) => id === previous.firstPageIds[index])) return;
    this.store.setState({ projects: { ...previous, pending: "reorder" } });
    try {
      await save(ids);
    } finally {
      if (token === this.activeToken && this.store.getState().projects.pending === "reorder") {
        this.store.setState({ projects: previous });
        this.refreshProjectPages();
      }
    }
  }

  private async readProjectPage(): Promise<void> {
    const token = this.activeToken;
    const mode = this.mode;
    const previous = this.store.getState().projects;
    if (!token || (this.projectPage && !previous.hasMore)) return;
    const generation = this.projectGeneration;
    const membership = this.projectMembership;
    const page = this.projectPage + 1;
    const pending = page > 1
      ? "append"
      : this.firstProjectPage === initialProjects ? "initial" : "refresh";
    this.store.setState({
      projects: { ...previous, pending, error: pending === "refresh" && previous.error },
      projectsMode: mode,
    });
    try {
      const result = await this.bridge.readSdkDirectory({
        action: "projectPage", token, page, pageSize: SIDEBAR_PAGE_SIZE,
      });
      if (this.activeToken !== token || generation !== this.projectGeneration) return;
      if (result.token !== token || !result.projectPage)
        throw new Error("SDK Project page unavailable");
      this.projectPage = page;
      const { ids, hasMore } = result.projectPage;
      const projects: ProjectPages = {
        ids: page === 1 ? ids : [...new Set([...previous.ids, ...ids])],
        firstPageIds: page === 1 ? ids : previous.firstPageIds,
        membership, hasMore, error: false,
      };
      if (page === 1) {
        this.firstProjectPage = projects;
        this.firstProjectPages.set(mode, projects);
      }
      this.store.setState({ projects, projectsMode: mode });
    } catch {
      if (this.activeToken === token && generation === this.projectGeneration)
        this.store.setState({
          projects: { ...previous, pending: undefined, error: true },
          projectsMode: mode,
        });
    }
  }
  constructor(private readonly bridge: SdkDirectoryBridge) {}
  snapshotFor(mode: 1 | 2): SdkDirectorySnapshot | undefined {
    const snapshot = this.snapshots.get(mode);
    if (!snapshot || mode !== 1) return snapshot;
    // Preserve layout counts, but revalidate date membership after navigation.
    return {
      ...snapshot,
      lists: snapshot.lists.map((list) =>
        isDateScope(list.scope) ? { ...list, loading: true } : list,
      ),
      rows: snapshot.rows.filter((row) => !isDateScope(row.scope)),
    };
  }
  private apply(snapshot: SdkDirectorySnapshot): void {
    const previous = this.store.getState().snapshot;
    if (
      !previous ||
      this.activeToken !== snapshot.token ||
      previous.token !== snapshot.token ||
      previous.revision >= snapshot.revision
    )
      return;
    this.snapshots.set(snapshot.mode, snapshot);
    const day = directoryDay();
    const presented = presentDateWindow(day === this.dateDay ? previous : undefined, snapshot, this.ranges);
    this.dateDay = day;
    this.store.setState({ snapshot: presented, error: false });
  }
  async activate(mode: 1 | 2): Promise<void> {
    this.mode = mode;
    const epoch = ++this.epoch;
    this.activeToken = undefined;
    this.ranges = [];
    this.firstProjectPage = this.projectsFor(mode);
    this.projectMembership = undefined;
    this.projectGeneration++;
    this.projectPage = 0;
    this.store.setState({
      snapshot: this.snapshotFor(mode),
      projects: this.firstProjectPage,
      projectsMode: mode,
      error: false,
    });
    this.unsubscribe?.();
    let activating = true;
    const early = new Map<string, SdkDirectorySnapshot>();
    this.unsubscribe = this.bridge.onSdkDirectory((snapshot) => {
      if (epoch !== this.epoch) return;
      if (activating) {
        if (!early.has(snapshot.token) && early.size >= 4)
          early.delete(early.keys().next().value!);
        const prior = early.get(snapshot.token);
        if (!prior || prior.revision < snapshot.revision)
          early.set(snapshot.token, snapshot);
      } else this.apply(snapshot);
    });
    try {
      const snapshot = await this.bridge.readSdkDirectory({
        action: "activate",
        mode,
      });
      if (epoch !== this.epoch) {
        await this.bridge
          .readSdkDirectory({ action: "deactivate", token: snapshot.token })
          .catch(() => {});
        return;
      }
      activating = false;
      const newest = early.get(snapshot.token);
      const selected =
        newest && newest.revision > snapshot.revision ? newest : snapshot;
      this.activeToken = selected.token;
      this.dateDay = directoryDay();
      this.snapshots.set(mode, selected);
      this.store.setState({
        snapshot: selected,
        error: false,
      });
    } catch {
      activating = false;
      if (epoch === this.epoch) this.store.setState({ error: true });
    }
  }
  viewport(
    ranges: readonly DirectoryRange[],
  ): void {
    const token = this.activeToken;
    if (!token) return;
    let budget = 120;
    const bounded: DirectoryRange[] = [];
    const visible: DirectoryRange[] = [];
    for (const range of ranges) {
      if (budget <= 0 || bounded.length >= 12) break;
      if (
        !Number.isSafeInteger(range.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start < 0
      )
        continue;
      const start = Math.floor(range.start / 20) * 20,
        end = Math.min(range.end, start + budget);
      if (end <= start) continue;
      bounded.push({ scope: range.scope, start, end });
      if (end > range.start) visible.push({ ...range, end });
      budget -= end - start;
    }
    this.ranges = visible;
    void this.bridge
      .readSdkDirectory({ action: "viewport", token, ranges: bounded })
      .then(
        (snapshot) => this.apply(snapshot),
        () => {
          if (this.activeToken === token) this.store.setState({ error: true });
        },
      );
  }
  refresh(): void {
    if (!this.activeToken) {
      void this.activate(this.mode);
      return;
    }
    const token = this.activeToken;
    if (token)
      void this.bridge.readSdkDirectory({ action: "refresh", token }).then(
        (snapshot) => this.apply(snapshot),
        () => {
          if (this.activeToken === token) this.store.setState({ error: true });
        },
      );
  }
  dispose(): void {
    this.epoch++;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    const token = this.activeToken;
    this.activeToken = undefined;
    if (token)
      void this.bridge
        .readSdkDirectory({ action: "deactivate", token })
        .catch(() => {});
  }
  clearIdentity(): void {
    this.dispose();
    this.snapshots.clear();
    this.firstProjectPages.clear();
    this.resetProjects();
    this.store.setState({ snapshot: undefined, projectsMode: undefined, error: false });
  }
}
