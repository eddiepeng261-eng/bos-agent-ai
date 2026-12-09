import { queryOptions } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type { GitStatus, ReviewCommand, ReviewFile, ReviewResult, TurnDiff, TurnHistoryRun, WorkspaceDiff } from "../../shared/review";

export interface ReviewResource {
  readonly sessionId: string;
  readonly sourceCwd: string;
  readonly executionCwd: string;
  readonly hasWorkspace: boolean;
}


export interface ReviewReads {
  review(command: Extract<ReviewCommand, { action: "gitStatus" | "turnDiff" | "workspaceDiff" | "turnHistory" }>): Promise<ReviewResult>;
}

export interface ReviewSnapshot {
  readonly gitStatus: GitStatus;
  readonly turn: TurnDiff;
  readonly workspace: WorkspaceDiff;
}

export type ReviewQueryKey = readonly ["review", ReviewResource | null];
export type ReviewHistoryQueryKey = readonly ["review", ReviewResource | null, "history"];
export type ReviewHistoryDiffQueryKey = readonly ["review", ReviewResource | null, "historyDiff", string | null];

function resourceKeyPart(resource: ReviewResource | null) {
  return resource ? {
    sessionId: resource.sessionId,
    sourceCwd: resource.sourceCwd,
    executionCwd: resource.executionCwd,
    hasWorkspace: resource.hasWorkspace,
  } : null;
}

export const reviewKeys = {
  identity(resource: ReviewResource | null): ReviewQueryKey {
    return ["review", resourceKeyPart(resource)];
  },
  history(resource: ReviewResource | null): ReviewHistoryQueryKey {
    return ["review", resourceKeyPart(resource), "history"];
  },
  historyDiff(resource: ReviewResource | null, runId: string | null): ReviewHistoryDiffQueryKey {
    return ["review", resourceKeyPart(resource), "historyDiff", runId];
  },
};

export function sameReviewIdentity(left: ReviewResource | null | undefined, right: ReviewResource | null | undefined): boolean {
  return !!left && !!right && left.sessionId === right.sessionId &&
    left.sourceCwd === right.sourceCwd && left.executionCwd === right.executionCwd &&
    left.hasWorkspace === right.hasWorkspace;
}

async function sampleReview(reads: ReviewReads, resource: ReviewResource | null): Promise<ReviewSnapshot | null> {
  // enabled is not a guard for fetchQuery/refetch; commands never enter this path.
  if (!resource?.hasWorkspace) return null;
  const [status, turn, workspace] = await Promise.all([
    reads.review({ action: "gitStatus", sessionId: resource.sessionId }),
    reads.review({ action: "turnDiff", sessionId: resource.sessionId }),
    reads.review({ action: "workspaceDiff", sessionId: resource.sessionId }),
  ]);
  if (!("kind" in status) || !(status.kind === "git" || status.kind === "unavailable" || (status.kind === "none" && !("files" in status))))
    throw new Error("Unexpected Git status reply");
  if (!("kind" in turn) || turn.kind !== "turn") throw new Error("Unexpected turn diff reply");
  if (!("kind" in workspace) || !(workspace.kind === "workspace" || workspace.kind === "none") || !("files" in workspace))
    throw new Error("Unexpected workspace diff reply");
  return { gitStatus: status, turn, workspace };
}

export function reviewSnapshotQueryOptions(reads: ReviewReads, resource: ReviewResource | null) {
  return queryOptions<ReviewSnapshot | null, Error, ReviewSnapshot | null, ReviewQueryKey>({
    queryKey: reviewKeys.identity(resource),
    queryFn: ({ signal }) => {
      // Consume the signal so the last observer leaving cancels this Query's
      // commit. The IPC is not interrupted; returning must start a fresh read.
      signal.throwIfAborted();
      return sampleReview(reads, resource);
    },
    enabled: !!resource?.hasWorkspace,
    networkMode: "always",
    staleTime: 30_000,
    gcTime: 0,
    refetchOnMount: false,
  });
}

export function reviewHistoryQueryOptions(reads: ReviewReads, resource: ReviewResource | null) {
  return queryOptions<TurnHistoryRun[] | null, Error, TurnHistoryRun[] | null, ReviewHistoryQueryKey>({
    queryKey: reviewKeys.history(resource),
    queryFn: ({ signal }) => {
      // Consume the signal so the last observer leaving cancels this Query's
      // commit. The IPC is not interrupted; returning must start a fresh read.
      signal.throwIfAborted();
      return fetchTurnHistory(reads, resource);
    },
    enabled: !!resource?.hasWorkspace,
    networkMode: "always",
    staleTime: 30_000,
    gcTime: 0,
    refetchOnMount: false,
  });
}

/** The caller captures this identity before a command; never invalidate a new selection. */
export function refreshReviewQueries(client: QueryClient, resource: ReviewResource | null): Promise<void> {
  if (!resource?.hasWorkspace) return Promise.resolve();
  const filter = { queryKey: reviewKeys.identity(resource) };
  // invalidateQueries alone reuses an in-flight first load with no data and
  // loses the revision. Cancel its Query commit before starting a fresh read;
  // the IPC itself is not abortable and may still finish in the background.
  const cancelled = client.cancelQueries(filter);
  const refreshed = client.invalidateQueries(filter);
  return Promise.all([cancelled, refreshed]).then(() => undefined);
}

/** Both preview and change consumers derive the same turn-first path precedence. */
export function mergeReviewFiles(snapshot: ReviewSnapshot | null | undefined): ReviewFile[] {
  if (!snapshot) return [];
  const files: ReviewFile[] = [];
  const paths = new Set<string>();
  for (const file of [...snapshot.turn.files, ...snapshot.workspace.files]) {
    if (paths.has(file.path)) continue;
    paths.add(file.path);
    files.push(file);
  }
  return files;
}

async function fetchTurnHistory(reads: ReviewReads, resource: ReviewResource | null): Promise<TurnHistoryRun[] | null> {
  if (!resource?.hasWorkspace) return null;
  const result = await reads.review({ action: "turnHistory", sessionId: resource.sessionId });
  if (!("runs" in result) || !Array.isArray(result.runs))
    throw new Error("Unexpected turn history reply");
  return result.runs;
}

async function fetchHistoryTurnDiff(reads: ReviewReads, resource: ReviewResource | null, runId: string): Promise<TurnDiff | null> {
  if (!resource?.hasWorkspace) return null;
  const result = await reads.review({ action: "turnDiff", sessionId: resource.sessionId, runId });
  // A run from another checkout replies with runId null; surface it as an
  // empty turn instead of treating the history entry as unavailable.
  if (!("kind" in result) || result.kind !== "turn")
    throw new Error("Unexpected turn diff reply");
  return result;
}

export function historyDiffQueryOptions(reads: ReviewReads, resource: ReviewResource | null, runId: string | null) {
  return queryOptions<TurnDiff | null, Error, TurnDiff | null, ReviewHistoryDiffQueryKey>({
    queryKey: reviewKeys.historyDiff(resource, runId),
    queryFn: ({ signal }) => {
      signal.throwIfAborted();
      return fetchHistoryTurnDiff(reads, resource, runId as string);
    },
    enabled: !!resource?.hasWorkspace && !!runId,
    networkMode: "always",
    staleTime: 30_000,
    gcTime: 0,
    refetchOnMount: false,
  });
}
