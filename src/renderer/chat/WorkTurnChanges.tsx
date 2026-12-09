import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { reviewSnapshotQueryOptions, type ReviewReads, type ReviewResource } from "../review/queries";
import type { GitStatus } from "../../shared/review";

/** Read the existing checkpoint sample, never infer completed edits from tool arguments. */
export function WorkTurnChanges({ resource, reads, runId, busy, gitStatus, onOpenReview }: {
  resource: ReviewResource | null;
  reads: ReviewReads;
  runId: string | null;
  busy: boolean;
  gitStatus: GitStatus | null;
  onOpenReview: () => void;
}) {
  const { t } = useTranslation();
  const sample = useQuery(reviewSnapshotQueryOptions(reads, resource));
  if (!resource?.hasWorkspace) return null;
  const turn = sample.data?.turn;
  // A previous checkpoint may stay cached while the next run is admitted.
  const matches = turn && (runId ? turn.runId === runId : !busy);
  if (!matches || !turn.files.length) {
    return sample.isError
      ? <p className="work-turn-changes-note work-turn-changes-entry" role="status">{t("process.changesUnavailable")}</p>
      : null;
  }
  return (
    <button type="button" data-testid="work-turn-changes"
      className="work-turn-changes work-turn-changes-entry"
      onClick={onOpenReview} aria-label={t("process.openReview")}>
      <span className="work-turn-changes-heading">
        <span>{t("process.filesChanged")}</span>
        {gitStatus?.kind === "git" && <span className="work-turn-changes-branch">{gitStatus.branch}</span>}
      </span>
      <span className="work-turn-change-stats">
        <span>{t("process.fileChangesCount", { count: turn.files.length })}</span>
        <span className="work-change-additions">+{turn.additions}</span>
        <span className="work-change-deletions">−{turn.deletions}</span>
      </span>
      {sample.isError || sample.isFetching || sample.isStale ? <span className="work-turn-changes-note" role="status">
        {t(sample.isError ? "process.changesStale" : sample.isFetching ? "process.changesRefreshing" : "workStatus.lastSample")}
      </span> : null}
    </button>
  );
}
