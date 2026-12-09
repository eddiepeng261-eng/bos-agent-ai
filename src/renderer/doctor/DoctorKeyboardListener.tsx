import { useEffect } from "react";
import { matchAppShortcut } from "../settings/shortcuts";
import type { DesktopController } from "../useDesktop";
import { useDoctor } from "./context";

export function DoctorKeyboardListener({
  desktopRef,
}: {
  desktopRef: React.RefObject<DesktopController>;
}) {
  const { isOpen, openDoctor, closeDoctor } = useDoctor();

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const action = matchAppShortcut(event);
      if (action !== "doctor") return;

      if (isOpen) {
        event.preventDefault();
        closeDoctor();
        return;
      }

      if (
        document.querySelector('[role="dialog"]') ||
        document.querySelector('[role="alertdialog"]')
      ) {
        return;
      }


      const current = desktopRef.current;
      if (current) {
        const agentState = current.agentStore.getState();
        const hasPendingUiRequest =
          agentState.globalAgent.ui.length > 0 ||
          Object.values(agentState.agents).some(
            (agent) => agent.ui.length > 0,
          );
        if (hasPendingUiRequest) return;
      }

      event.preventDefault();
      openDoctor();
    };

    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [isOpen, openDoctor, closeDoctor, desktopRef]);

  return null;
}
