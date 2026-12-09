import { useLayoutEffect, useRef } from "react";
import type { SdkDirectorySnapshot } from "../../shared/sdk-directory";
import type { SessionSummary, Workspace } from "../../shared/workspace";
import { partitionChatSessions } from "../chat/chat-state";
import {
  directoryDay,
  isDateScope,
  removeUnavailableRows,
  replaceDirectoryScopes,
} from "./date-window";
import { usePagedDirectory } from "./PagedDirectory";

type View = {
  token?: string;
  day: string;
  pending: Map<string, string>;
  snapshot?: SdkDirectorySnapshot;
};

export function useSessionHandoff(
  {
    sessions,
    chatGroups,
    current,
  }: Pick<Workspace, "sessions" | "chatGroups"> & {
    current?: { summary: SessionSummary } | null;
  },
  titles: Readonly<Record<string, string>>,
  expanded: (scope: string) => boolean,
  kind: "work" | "chat" = "chat",
) {
  const directory = usePagedDirectory();
  const snapshot = directory?.snapshot;
  const token = snapshot?.token;
  const day = directoryDay();
  const committed = useRef<View>(undefined);
  const done = useRef<{ token?: string; day: string; ids: Set<string> }>(
    undefined,
  );
  const old = committed.current;
  const sameDirectory = old?.token === token && old?.day === day;
  const starting = !old || (old.token === undefined && old.day === day);
  const prior = sameDirectory || starting ? old?.pending : undefined;
  const settled =
    done.current?.token === token && done.current?.day === day
      ? done.current.ids
      : undefined;
  const pending = new Map<string, string>();
  const pendingTitles: Record<string, string> = {};
  const scopes = new Map<string, string>();
  const held = new Set<string>();

  if (directory)
    for (const session of sessions) {
      if (
        session.kind !== kind ||
        session.archivedAt ||
        settled?.has(session.id)
      )
        continue;
      const title =
        titles[session.id] ||
        (current?.summary.id === session.id
          ? prior?.get(session.id)
          : undefined);
      if (!title) continue;
      pending.set(session.id, title);
      const scope =
        kind === "work"
          ? session.projectId
            ? `project:${session.projectId}`
            : "recent"
          : targetScope(session, chatGroups);
      const compatible = (candidate: string) =>
        candidate === scope || (scope === "today" && isDateScope(candidate));
      const match = snapshot?.rows.find(
        (row) =>
          compatible(row.scope) &&
          (directory.runtimeByFeed.get(row.feed.id) ??
            row.feed.runtimeSessionId) === session.id &&
          !directory.unavailableFeeds.has(row.feed.id),
      );
      pendingTitles[session.id] = title;
      if (scope)
        scopes.set(
          session.id,
          match && expanded(match.scope) ? match.scope : scope,
        );
      if (!match && snapshot) {
        // Before the binding is known, a newly arrived Feed may be the temporary
        // session itself. Keep the displayed window rather than guessing by title.
        for (const row of snapshot.rows) {
          if (
            !compatible(row.scope) ||
            directory.unavailableFeeds.has(row.feed.id) ||
            directory.runtimeByFeed.has(row.feed.id) ||
            row.feed.runtimeSessionId
          )
            continue;
          if (
            !old?.snapshot?.rows.some(
              (previous) =>
                sameDirectory &&
                previous.scope === row.scope &&
                previous.feed.id === row.feed.id,
            )
          )
            held.add(row.scope);
        }
      }
    }

  const presented =
    directory && snapshot
      ? removeUnavailableRows(
          replaceDirectoryScopes(
            snapshot,
            sameDirectory ? old?.snapshot : undefined,
            held,
          ),
          directory.unavailableFeeds,
        )
      : snapshot;
  useLayoutEffect(() => {
    const finished = done.current;
    if (finished?.token === token && finished?.day === day)
      for (const id of finished.ids)
        if (!titles[id] && !pending.has(id)) finished.ids.delete(id);
    committed.current = { token, day, pending, snapshot: presented };
  });
  return {
    snapshot: presented,
    titles: directory ? pendingTitles : titles,
    scopes,
    dates: (recent: readonly SessionSummary[]) =>
      directory
        ? {
            today: recent.filter(
              (session) => scopes.get(session.id) === "today",
            ),
            earlier: recent.filter(
              (session) => scopes.get(session.id) === "earlier",
            ),
          }
        : partitionChatSessions(recent, new Date()),
    takeOver: (ids: readonly string[]) => {
      if (
        !done.current ||
        done.current.token !== token ||
        done.current.day !== day
      )
        done.current = { token, day, ids: new Set() };
      for (const id of ids) done.current.ids.add(id);
    },
  };
}

function targetScope(session: SessionSummary, groups: Workspace["chatGroups"]) {
  if (!session.chatGroupId) return "today";
  const id = groups.find(
    (group) => group.id === session.chatGroupId,
  )?.sdkProjectId;
  return id ? `project:${id}` : undefined;
}
