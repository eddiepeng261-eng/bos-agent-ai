import { useTranslation } from "react-i18next";
import { WorkspaceIcon } from "../WorkspaceIcon";
import type { ReactNode } from "react";
import { navigate, useAppRoute } from "../router";
import type { ScheduledTaskCounts } from "../scheduled/scheduled-view";

/** Shared product destinations; commands stay with the workspace owners. */
export function WorkspaceRoutes({
  mode = "work",
  onCreate,
  onScheduled,
  scheduledCounts,
  children,
}: {
  mode?: "work" | "chat";
  onCreate: () => void;
  onScheduled?: () => void;
  scheduledCounts?: ScheduledTaskCounts;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const route = useAppRoute();
  return (
    <nav
      className="workspace-navigation"
      data-mode={mode}
      aria-label={t("sidebar.mode")}
    >
      <button
        type="button"
        onClick={onCreate}
        data-testid={mode === "chat" ? "new-chat" : "new-work"}
      >
        <WorkspaceIcon name="newChat" />
        <span className="min-w-0 truncate">
          {t(mode === "chat" ? "chatMode.newChat" : "sessionList.newChat")}
        </span>
      </button>
      {mode === "work" && (
        <button
          type="button"
          onClick={onScheduled ?? (() => navigate("/scheduled"))}
          aria-current={route.page === "scheduled" ? "page" : undefined}
          aria-label={
            scheduledCounts
              ? t("sidebar.scheduledSummary", {
                  enabled: scheduledCounts.enabled,
                  pending: scheduledCounts.attention,
                })
              : undefined
          }
        >
          <WorkspaceIcon name="scheduled" />
          <span className="min-w-0 truncate">
            {t("sidebar.scheduled")}
          </span>
          {scheduledCounts && (
            <span
              className="ml-auto flex shrink-0 items-center gap-1.5"
              data-testid="sidebar-scheduled-counts"
            >
              {scheduledCounts.enabled > 0 && (
                <span
                  className="text-xs text-ui-caption"
                  title={t("sidebar.scheduledEnabledCount", {
                    count: scheduledCounts.enabled,
                  })}
                >
                  {scheduledCounts.enabled}
                </span>
              )}
              {scheduledCounts.attention > 0 && (
                <span
                  className="rounded-full bg-warning-soft px-1.5 text-[11px] text-warning-soft-foreground"
                  title={t("sidebar.scheduledPendingCount", {
                    count: scheduledCounts.attention,
                  })}
                >
                  {scheduledCounts.attention}
                </span>
              )}
            </span>
          )}
        </button>
      )}
      {children}
    </nav>
  );
}
