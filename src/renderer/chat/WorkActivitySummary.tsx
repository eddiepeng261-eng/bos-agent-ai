import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { AgentStateView } from "../../shared/agent";
import { reviewSnapshotQueryOptions, type ReviewReads, type ReviewResource } from "../review/queries";
import { summarizeWorkActivity } from "./work-activity-summary";
import { WorkRollingCount, WorkRollingValue } from "./WorkRollingValue";
import "./work-activity-summary.css";

/** Consume the existing review sample and runtime projection, not another store. */
export function WorkActivitySummary({ agent, resource, reads, placement, includeToolCounts = true }: {
  agent: AgentStateView; resource: ReviewResource | null; reads: ReviewReads;
  placement: "totals" | "behavior";
  includeToolCounts?: boolean;
}) {
  const { t } = useTranslation();
  if (!agent.busy && (placement === "totals" || agent.status !== "starting")) return null;
  if (placement === "totals") return <WorkActivityTotals agent={agent} resource={resource} reads={reads} includeToolCounts={includeToolCounts} />;
  return <section className="work-activity-summary" data-testid="work-activity-summary" aria-label={t("workStatus.activitySummary")}>
    <WorkActivityBehavior agent={agent} />
  </section>;
}

function WorkActivityTotals({ agent, resource, reads, includeToolCounts }: {
  agent: AgentStateView; resource: ReviewResource | null; reads: ReviewReads; includeToolCounts: boolean;
}) {
  const { t } = useTranslation();
  const sample = useQuery(reviewSnapshotQueryOptions(reads, resource));
  if (!agent.busy) return null;
  const activity = summarizeWorkActivity(agent);
  const turn = sample.data?.turn;
  const changes = agent.runId && turn?.runId === agent.runId ? turn : null;
  const editing = activity.hasEdits;
  const stats = changes && (changes.files.length || editing) ? changes : null;
  const stale = sample.isError || sample.isFetching || sample.isStale;
  const statsUnavailable = editing && !stats;
  const counts = [
    ...(stats ? [{ kind: "edited", value: stats.files.length }] : []),
    ...(includeToolCounts && activity.explored ? [{ kind: "explored", value: activity.explored }] : []),
    ...(includeToolCounts && activity.searches ? [{ kind: "searches", value: activity.searches }] : []),
  ];
  if (!counts.length && !statsUnavailable && !changes?.bashUntouched) return null;
  return <span className="work-activity-totals" data-testid="work-activity-totals" aria-label={t("workStatus.activitySummary")}>
      {counts.map(({ kind, value }) => <span className="work-activity-total" key={kind} title={t(`workStatus.${kind}Count`, { count: value })}>
        <span className="sr-only">{t(`workStatus.${kind}Count`, { count: value })}</span>
        <span aria-hidden="true">{t(`workStatus.${kind}Prefix`)} </span><WorkRollingCount value={value} animate={activity.animate} />
        <span aria-hidden="true"> {t(kind === "edited" ? "workStatus.fileUnit" : "workStatus.searchUnit", { count: value })}</span>
      </span>)}
      {stats && <span className="work-activity-diff">
        <span className="sr-only">{t("workStatus.lineChanges", { additions: stats.additions, deletions: stats.deletions })}</span>
        <span className="work-change-additions" aria-hidden="true">+<WorkRollingCount value={stats.additions} animate={activity.animate && !stale} /></span>
        <span className="work-change-deletions" aria-hidden="true">−<WorkRollingCount value={stats.deletions} animate={activity.animate && !stale} /></span>
      </span>}
      {stats && stale && <span className="work-activity-sample-note">{t(sample.isError ? "process.changesStale" : sample.isFetching ? "process.changesRefreshing" : "workStatus.lastSample")}</span>}
      {statsUnavailable && <span className="work-activity-sample-note">{t(sample.isError ? "process.changesUnavailable" : sample.isFetching ? "process.changesRefreshing" : "workStatus.statsPending")}</span>}
      {stats && (stats.skipped.length > 0 || stats.files.some(file => !file.patch)) && <span className="work-activity-sample-note">{t("workStatus.partialStats")}</span>}
  </span>;
}

function WorkActivityBehavior({ agent }: { agent: AgentStateView }) {
  const { t } = useTranslation();
  const activity = summarizeWorkActivity(agent);
  return <div className="work-activity-behavior" role="status" aria-live="polite" aria-atomic="true">
      <span className="sr-only">{t(activity.action)}</span>
      <WorkRollingValue value={t(activity.action)} animate={activity.animate} shimmer />
  </div>;
}
