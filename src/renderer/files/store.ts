import { createStore } from "zustand/vanilla";
import type { FileResource } from "../../shared/workspace-files";
import { FileWorkbenchError } from "./errors";

export type Draft = Readonly<{
  text: string;
  baseText: string;
  version: string;
}>;
export type FileContext = Readonly<{
  resource: FileResource;
  tabs: readonly string[];
  active: string | null;
  expanded: readonly string[];
  drafts: Readonly<Record<string, Draft>>;
  htmlSources?: readonly string[];
}>;
export type FileUiState = Readonly<{
  contexts: Readonly<Record<string, FileContext>>;
}>;
export const fileContextKey = (resource: FileResource) =>
  JSON.stringify([resource.sessionId, resource.cwd, resource.hasWorkspace]);
export function createFileWorkbenchStore() {
  const store = createStore<FileUiState>(() => ({ contexts: {} }));
  const recentContexts = new Map<string, true>();
  // Derived caches keyed only by immutable collections; replacement snapshots
  // are recomputed from their actual drafts, never from an independent counter.
  const draftSizes = new WeakMap<FileContext["drafts"], number>();
  const contextSizes = new WeakMap<FileUiState["contexts"], number>();
  function draftSize(drafts: FileContext["drafts"]) {
    let size = draftSizes.get(drafts);
    if (size === undefined) {
      size = Object.values(drafts).reduce(
        (sum, draft) => sum + draft.text.length + draft.baseText.length,
        0,
      );
      draftSizes.set(drafts, size);
    }
    return size;
  }
  function totalDraftSize(contexts: FileUiState["contexts"]) {
    let size = contextSizes.get(contexts);
    if (size === undefined) {
      size = Object.values(contexts).reduce(
        (sum, context) => sum + draftSize(context.drafts),
        0,
      );
      contextSizes.set(contexts, size);
    }
    return size;
  }
  function update(
    resource: FileResource,
    change: (current: FileContext) => FileContext,
  ) {
    const key = fileContextKey(resource);
    store.setState((state) => {
      const current = state.contexts[key] ?? {
        resource,
        tabs: [],
        active: null,
        expanded: [],
        drafts: {},
      };
      const next = change(current);
      recentContexts.delete(key);
      recentContexts.set(key, true);
      let evicted: string | undefined;
      if (recentContexts.size > 16) {
        evicted = recentContexts.keys().next().value;
        if (evicted !== undefined) recentContexts.delete(evicted);
      }
      // Reclaim directory expansion only. Paths, selection and bounded drafts
      // must survive navigation through more than 16 sessions.
      const old = evicted === undefined ? undefined : state.contexts[evicted];
      if (next === current && !old?.expanded.length) return state;
      const contexts = { ...state.contexts, [key]: next };
      if (evicted !== undefined && old?.expanded.length)
        contexts[evicted] = { ...old, expanded: [] };
      contextSizes.set(
        contexts,
        totalDraftSize(state.contexts) -
          draftSize(current.drafts) +
          draftSize(next.drafts),
      );
      return { contexts };
    });
  }
  return {
    store,
    open(resource: FileResource, path: string) {
      update(resource, (current) => {
        if (current.tabs.includes(path))
          return current.active === path
            ? current
            : { ...current, active: path };
        let tabs = [...current.tabs];
        if (tabs.length >= 24) {
          const clean = tabs.find((p) => !current.drafts[p]);
          if (!clean) throw new FileWorkbenchError("tabLimit");
          tabs = tabs.filter((p) => p !== clean);
        }
        return { ...current, tabs: [...tabs, path], active: path, htmlSources: current.htmlSources?.filter((item) => tabs.includes(item)) };
      });
    },
    showHtmlSource(resource: FileResource, path: string, show: boolean) {
      update(resource, (current) => {
        const sources = current.htmlSources ?? [];
        if (sources.includes(path) === show) return current;
        return { ...current, htmlSources: show ? [...sources, path] : sources.filter((item) => item !== path) };
      });
    },
    close(resource: FileResource, path: string) {
      update(resource, (current) => {
        const tabs = current.tabs.filter((p) => p !== path);
        const drafts = { ...current.drafts };
        delete drafts[path];
        return {
          ...current,
          tabs,
          drafts,
          htmlSources: current.htmlSources?.filter((item) => item !== path),
          active:
            current.active === path ? (tabs.at(-1) ?? null) : current.active,
        };
      });
    },
    toggle(resource: FileResource, path: string) {
      update(resource, (current) => ({
        ...current,
        expanded: current.expanded.includes(path)
          ? current.expanded.filter((p) => p !== path)
          : [...current.expanded, path],
      }));
    },
    edit(
      resource: FileResource,
      path: string,
      text: string,
      baseText: string,
      version: string,
    ) {
      const total = totalDraftSize(store.getState().contexts);
      const old =
        store.getState().contexts[fileContextKey(resource)]?.drafts[path];
      if (
        total -
          (old ? old.text.length + old.baseText.length : 0) +
          text.length +
          (old?.baseText.length ?? baseText.length) >
        16 * 1024 * 1024
      )
        throw new FileWorkbenchError("memoryLimit");
      update(resource, (current) => {
        const draft = current.drafts[path] ?? { text, baseText, version };
        const drafts = { ...current.drafts };
        if (text === draft.baseText) delete drafts[path];
        else drafts[path] = { ...draft, text };
        return { ...current, drafts };
      });
    },
    saved(
      resource: FileResource,
      path: string,
      submitted: string,
      version: string,
    ) {
      update(resource, (current) => {
        const drafts = { ...current.drafts };
        const draft = drafts[path];
        if (draft?.text === submitted) delete drafts[path];
        else if (draft)
          drafts[path] = { ...draft, baseText: submitted, version };
        return { ...current, drafts };
      });
    },
    discard(resource: FileResource, path: string) {
      update(resource, (current) => {
        const drafts = { ...current.drafts };
        delete drafts[path];
        return { ...current, drafts };
      });
    },
    moved(resource: FileResource, from: string, to: string) {
      update(resource, (current) => {
        const map = (path: string) =>
          path === from || path.startsWith(`${from}/`)
            ? to + path.slice(from.length)
            : path;
        return {
          ...current,
          tabs: [...new Set(current.tabs.map(map))],
          active: current.active ? map(current.active) : null,
          expanded: [...new Set(current.expanded.map(map))],
          htmlSources: current.htmlSources?.map(map),
          drafts: Object.fromEntries(
            Object.entries(current.drafts).map(([path, draft]) => [
              map(path),
              draft,
            ]),
          ),
        };
      });
    },
  };
}
export type FileWorkbenchStore = ReturnType<typeof createFileWorkbenchStore>;
export function hasFileDrafts(state: FileUiState): boolean {
  return Object.values(state.contexts).some(
    (c) => Object.keys(c.drafts).length > 0,
  );
}
