import type { DesktopBridge } from "../../shared/protocol";
import type { SdkConversationList } from "../../shared/sdk-conversations";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { NamedProject, Workspace } from "../../shared/workspace";
import { ProjectLoadStatus, ProjectSource } from "../../shared/enums/main";

export type ProjectEntity = Readonly<Omit<NamedProject, "sourceFolders"> & { sourceFolders?: readonly string[] }>;

export type ProjectProjection = Readonly<{
  revision: number;
  status: NonNullable<Workspace["projectStatus"]>;
  source: NonNullable<Workspace["projectSource"]>;
  items: readonly ProjectEntity[];
  sdkConversations?: Workspace["sdkConversations"];
}>;
export type ProjectStateStore = Pick<
  StoreApi<ProjectProjection>,
  "getState" | "getInitialState" | "subscribe"
>;
/** One application-owned projection for all project consumers. */
export class ProjectModel {
  private readonly store = createStore<ProjectProjection>(() => ({
    revision: -1,
    status: ProjectLoadStatus.Loading,
    source: ProjectSource.Local,
    items: [],
  }));
  readonly stateStore: ProjectStateStore = this.store;
  applyConversations(snapshot: SdkConversationList): void {
    // An equal Project revision leaves Project facts untouched.
    this.apply({ namedProjects: [], projectRevision: this.store.getState().revision, sdkConversations: snapshot });
  }
  subscribe(api: Pick<DesktopBridge, "subscribe">, listener: Parameters<DesktopBridge["subscribe"]>[0]): () => void {
    return api.subscribe(event => {
      if (event.type === "sdkConversationsChanged") this.applyConversations(event.snapshot);
      else listener(event);
    });
  }
  apply(
    snapshot: Pick<
      Workspace,
      | "namedProjects"
      | "projectRevision"
      | "projectStatus"
      | "projectSource"
      | "sdkConversations"
    >,
    fallbackRevision = 0,
  ): void {
    const previous = this.store.getState();
    const revision = snapshot.projectRevision ?? fallbackRevision;
    const sdkConversations = snapshot.sdkConversations;
    const takeProjects = revision > previous.revision;
    const takeFeeds =
      !!sdkConversations &&
      sdkConversations.revision > (previous.sdkConversations?.revision ?? -1);
    if (!takeProjects && !takeFeeds) return;
    const items = snapshot.namedProjects.map((item) => {
      const old = previous.items.find((row) => row.id === item.id);
      return old && JSON.stringify(old) === JSON.stringify(item) ? old : item;
    });
    const feedRows = sdkConversations?.items.map((item) => {
      const old = previous.sdkConversations?.items.find(
        (row) => row.id === item.id,
      );
      return old && JSON.stringify(old) === JSON.stringify(item) ? old : item;
    });
    const stableFeeds =
      takeFeeds && sdkConversations && feedRows
        ? {
            ...sdkConversations,
            archived: JSON.stringify(sdkConversations.archived) === JSON.stringify(previous.sdkConversations?.archived)
              ? previous.sdkConversations!.archived : sdkConversations.archived,
            archive: JSON.stringify(sdkConversations.archive) === JSON.stringify(previous.sdkConversations?.archive)
              ? previous.sdkConversations!.archive : sdkConversations.archive,
            items:
              feedRows.length === previous.sdkConversations?.items.length &&
              feedRows.every(
                (row, index) => row === previous.sdkConversations?.items[index],
              )
                ? previous.sdkConversations.items
                : feedRows,
          }
        : previous.sdkConversations;
    this.store.setState(
      {
        revision: takeProjects ? revision : previous.revision,
        status: takeProjects
          ? (snapshot.projectStatus ?? ProjectLoadStatus.Ready)
          : previous.status,
        source: takeProjects
          ? (snapshot.projectSource ?? ProjectSource.Local)
          : previous.source,
        ...(stableFeeds ? { sdkConversations: stableFeeds } : {}),
        items: !takeProjects
          ? previous.items
          : items.length === previous.items.length &&
              items.every((item, i) => item === previous.items[i])
            ? previous.items
            : items,
      },
      true,
    );
  }
}

export type ProjectDraft = {
  cwd: string | null;
  projectId: string | null;
  expertId: string | null;
  unbound: boolean;
};
/** Only an authoritative successful list can prove the selected project was removed. */
export function detachedProjectDraft(
  draft: ProjectDraft | null,
  projection: ProjectProjection,
): ProjectDraft | null {
  if (!draft?.projectId || projection.status !== ProjectLoadStatus.Ready) return draft;
  const project = projection.items.find(item => item.id === draft.projectId);
  if (project) return (project.cwd ?? null) === draft.cwd ? draft : { ...draft, cwd: project.cwd ?? null };
  return { ...draft, projectId: null, unbound: true };
}
