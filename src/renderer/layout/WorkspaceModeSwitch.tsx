import { useTranslation } from "react-i18next";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { WorkspaceModeIndicator } from "./WorkspaceModeTransition";

type Mode = "work" | "chat";

/** The existing Work/Chat switch, matching the Cube Segment's two layouts. */
export function WorkspaceModeSwitch({
  mode,
  onMode,
}: {
  mode: Mode;
  onMode(mode: Mode): void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="workspace-mode-switch"
      data-mode={mode}
      role="group"
      aria-label={t("sidebar.mode")}
    >
      <WorkspaceModeIndicator />
      <button
        type="button"
        aria-pressed={mode === "work"}
        onClick={() => onMode("work")}
        data-testid="workspace-mode-work"
      >
        {mode === "work" && (
          <img
            src="assets/cube-workspace/cube-code.svg"
            width={16}
            height={16}
            alt=""
            aria-hidden="true"
            className="cube-workspace-icon"
          />
        )}
        {t("interfaceCopy.work")}
      </button>
      <button
        type="button"
        aria-pressed={mode === "chat"}
        onClick={() => onMode("chat")}
        data-testid="workspace-mode-chat"
      >
        {mode === "chat" && <WorkspaceIcon name="chat" />}
        {t("interfaceCopy.chat")}
      </button>
    </div>
  );
}
