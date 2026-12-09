import { CircleStop } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { SdkDisplayStatus } from "../../shared/sdk-conversation-status";
import { CubePixelLoader } from "../ui/CubePixelLoader";
import { SessionActivitySpinner } from "./SessionActivitySpinner";

export function SidebarSessionStatus({
  status,
  mode = "chat",
  unread = false,
}: {
  status?: SdkDisplayStatus | null;
  mode?: "work" | "chat";
  unread?: boolean;
}) {
  const { t } = useTranslation();
  let glyph: ReactNode;
  let label: string;

  // Active execution and pending user action take precedence over unread messages.
  if (status === "needsInput") {
    glyph = (
      <span className="sidebar-session-glyph sidebar-session-alert text-[var(--status-warning-accent)]" />
    );
    label = t("notifications.waiting");
  } else if (status === "running" || status === "preparing") {
    glyph =
      mode === "work" ? (
        <CubePixelLoader size="sm" />
      ) : (
        <SessionActivitySpinner />
      );
    label = t(status === "preparing" ? "chat.status.starting" : "notifications.running");
  } else if (unread) {
    glyph = <span className="size-1 rounded-full bg-foreground" />;
    label = t("notifications.unreadConversation");
  } else if (status === "failed") {
    glyph = (
      <span className="sidebar-session-glyph sidebar-session-alert text-danger" />
    );
    label = t("chat.status.failed");
  } else if (status === "stopped") {
    glyph = <CircleStop size={12} className="text-muted" />;
    label = t("chat.status.stopped");
  } else {
    return null;
  }

  return (
    <span className="sidebar-session-status" role="img" aria-label={label}>
      <span className="grid place-items-center" aria-hidden="true">
        {glyph}
      </span>
    </span>
  );
}
