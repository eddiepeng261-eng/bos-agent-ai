import { useMemo, useRef, useLayoutEffect } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  reviewSnapshotQueryOptions,
  mergeReviewFiles,
  refreshReviewQueries,
  sameReviewIdentity,
  type ReviewResource,
} from "../review/queries";
import { refreshFiles } from "../files/queries";
import type { DesktopController } from "../useDesktop";
import type { AgentStateView } from "../../shared/agent";
import {
  reviewRefreshKey,
  sessionExecutionCwd,
  type ProjectFileResource,
} from "../../shared/review";
import { workerToolHeartbeat } from "../../shared/workers";
import type { RootAgentActivityTask } from "../../shared/orchestration";

// The session and worker revision share one invalidation boundary for review
// snapshots and disk-backed File reads. Queries remain their fact owner.
export function useWorkspaceReview({
  desktop,
  session,
  agent,
}: {
  desktop: DesktopController;
  session: DesktopController["workspace"]["current"] | null;
  agent: AgentStateView;
}) {
  const sessionId = session?.summary.id;
  const sessionWorkflows = useMemo(
    () =>
      sessionId
        ? Object.values(desktop.orchestrations).filter(
            (snapshot) => snapshot.workflow.rootSessionId === sessionId,
          )
        : [],
    [desktop.orchestrations, sessionId],
  );
  const workerSessionIds = useMemo(
    () =>
      sessionWorkflows.flatMap((snapshot) =>
        snapshot.tasks.flatMap((task) =>
          task.sessionId ? [task.sessionId] : [],
        ),
      ),
    [sessionWorkflows],
  );
  const workerLastTools = useStore(
    desktop.agentStore,
    useShallow((state) => {
      const map: Record<string, string> = {};
      for (const id of workerSessionIds) {
        const last = state.agents[id]?.tools.at(-1);
        if (last) map[id] = workerToolHeartbeat(last, session?.summary.cwd);
      }
      return map;
    }),
  );
  const workerAgentStates = useStore(
    desktop.agentStore,
    useShallow((state) => {
      const map: Record<string, AgentStateView> = {};
      for (const id of workerSessionIds) {
        const agent = state.agents[id];
        if (agent) map[id] = agent;
      }
      return map;
    }),
  );
  const workerTasks = useMemo<RootAgentActivityTask[]>(
    () =>
      sessionWorkflows.flatMap((snapshot) =>
        snapshot.tasks.map((task) => ({
          snapshot,
          task,
          attempt: task.currentAttemptId
            ? (snapshot.attempts.find(
                (attempt) => attempt.id === task.currentAttemptId,
              ) ?? null)
            : null,
          result: task.currentAttemptId
            ? (snapshot.results.find(
                (result) =>
                  result.taskId === task.id &&
                  result.attemptId === task.currentAttemptId &&
                  result.planRevision === task.planRevision &&
                  result.validationStatus === "valid",
              ) ?? null)
            : null,
        })),
      ),
    [sessionWorkflows],
  );
  const reviewRefresh = useStore(desktop.agentStore, (state) =>
    reviewRefreshKey(
      sessionId ? (state.agents[sessionId] ?? agent) : agent,
      workerSessionIds.flatMap((id) =>
        state.agents[id] ? [state.agents[id]] : [],
      ),
    ),
  );
  const sourceCwd = session?.summary.cwd ?? null;
  const executionCwd = session ? sessionExecutionCwd(session.summary) : null;
  const hasReviewWorkspace = session?.summary.hasWorkspace ?? false;
  const fileReferenceResource = useMemo<ProjectFileResource | null>(
    () =>
      sessionId && executionCwd
        ? {
            sessionId,
            cwd: executionCwd,
            hasWorkspace: hasReviewWorkspace,
          }
        : null,
    [executionCwd, hasReviewWorkspace, sessionId],
  );
  const reviewResource = useMemo<ReviewResource | null>(
    () =>
      sessionId && sourceCwd && executionCwd
        ? {
            sessionId,
            sourceCwd,
            executionCwd,
            hasWorkspace: hasReviewWorkspace,
          }
        : null,
    [sessionId, sourceCwd, executionCwd, hasReviewWorkspace],
  );
  const reviewSample = useQuery(
    reviewSnapshotQueryOptions(desktop, reviewResource),
  );
  const reviewClient = useQueryClient();
  const reviewRevisionRef = useRef<{
    resource: ReviewResource | null;
    revision: string;
  } | null>(null);
  useLayoutEffect(() => {
    const previous = reviewRevisionRef.current;
    reviewRevisionRef.current = {
      resource: reviewResource,
      revision: reviewRefresh,
    };
    // useQuery owns initial/identity reads. Only actual revision changes
    // cancel and resample; StrictMode setup for the same revision is a no-op.
    if (
      previous &&
      sameReviewIdentity(previous.resource, reviewResource) &&
      previous.revision !== reviewRefresh
    ) {
      void refreshReviewQueries(reviewClient, reviewResource);
      if (reviewResource)
        void refreshFiles(reviewClient, {
          sessionId: reviewResource.sessionId,
          cwd: reviewResource.executionCwd,
          hasWorkspace: reviewResource.hasWorkspace,
        });
    }
  }, [reviewClient, reviewResource, reviewRefresh]);
  const gitStatus = reviewSample.data?.gitStatus ?? null;
  const reviewFiles = useMemo(
    () => mergeReviewFiles(reviewSample.data),
    [reviewSample.data],
  );
  return {
    sessionWorkflows,
    workerTasks,
    workerLastTools,
    workerAgentStates,
    executionCwd,
    fileReferenceResource,
    reviewResource,
    gitStatus,
    reviewFiles,
  };
}
