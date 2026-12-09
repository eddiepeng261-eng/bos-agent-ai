import { memo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import type { RootAgentActivityTask } from "../../shared/orchestration";
import type { ToolCardView } from "../../shared/agent";
import { taskIsLive, taskStatusText } from "./orchestration-presentation";

/** A single process line; its click opens the existing right-hand details. */
export const AgentRow = memo(function AgentRow({title, statusText, onOpenDetails, stop}: {
  title: string;
  status?: RootAgentActivityTask["task"]["status"];
  statusText?: string;
  onOpenDetails?: () => void;
  stop?: ReactNode;
}) {
  const {t} = useTranslation();
  return <li className="group/agent flex min-w-0 items-center gap-1" data-testid="agent-activity-row">
    <button type="button" onClick={onOpenDetails} disabled={!onOpenDetails}
      className="flex min-w-0 items-center gap-2 rounded px-1 py-1 text-left text-[12.5px] text-muted enabled:cursor-pointer hover:text-foreground disabled:cursor-default"
      title={title}
      aria-label={[title, statusText, onOpenDetails && t("workers.openDetails")].filter(Boolean).join(" · ")}>
      <CubeIcon name="face-robot" size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{title}</span>
      {statusText && <span className="shrink-0">{statusText}</span>}
    </button>
    {stop}
  </li>;
});

export const AgentActivityRow = memo(function AgentActivityRow({entry, agentName, activity, onOpenDetails, onStop}: {
  entry: RootAgentActivityTask;
  agentName?: string;
  activity?: ToolCardView["agentActivity"];
  onOpenDetails?: () => void;
  onStop?: () => void | Promise<void>;
}) {
  const {t} = useTranslation();
  const [stopping, setStopping] = useState(false);
  const {task} = entry;
  const title = agentName?.trim() || t("task.agentTab");
  const status = taskStatusText(task);
  const statusText = activity ? t(activity.kind === "started" ? "workStatus.started"
    : activity.outcome === "completed" ? "workStatus.completed"
    : activity.outcome === "failed" ? "workStatus.failed"
    : activity.outcome === "stopped" || activity.outcome === "interrupted" ? "workStatus.stopped" : "workStatus.unconfirmed")
    : status.values ? t(status.key, status.values) : t(status.key);
  const stop = async () => {
    if (!onStop || stopping) return;
    setStopping(true);
    try { await onStop(); } finally { setStopping(false); }
  };
  return <AgentRow title={title} status={task.status}
    statusText={statusText} onOpenDetails={onOpenDetails}
    stop={!activity && taskIsLive(task.status) && onStop ? <button type="button" disabled={stopping} onClick={() => void stop()}
      className="rounded p-1 text-muted opacity-0 group-hover/agent:opacity-100 focus-visible:opacity-100 enabled:cursor-pointer"
      title={stopping ? t("workers.stopping") : t("workers.stopOne")} aria-label={t("workers.stopOneAria", {title})}
      aria-busy={stopping} data-testid="agent-activity-stop"><CubeIcon name="stop-fill" size={11} /></button> : null} />;
});
