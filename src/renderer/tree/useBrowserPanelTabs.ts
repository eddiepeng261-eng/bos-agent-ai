import { useEffect, useRef } from "react";
import type {
  ComputerUseBrowserProjection,
  ComputerUseUiCommand,
  ComputerUseUiResult,
} from "../../shared/computer-use";
import type { PanelTab } from "./RightPanelTabBar";

const browserId = "browser";
const targetTabId = (targetId: string) => `browser-${targetId}`;

/** Main owns target membership and the active webpage. Only the surface is local navigation. */
export function useBrowserPanelTabs({
  sessionId, snapshot, tabs, activeId, onComputerUse, onFailure,
  onOpen, onActivate, onClose,
}: {
  sessionId: string | null;
  snapshot?: ComputerUseBrowserProjection;
  tabs: PanelTab[];
  activeId: string | null;
  onComputerUse?: (command: ComputerUseUiCommand) => Promise<ComputerUseUiResult>;
  onFailure?: (error: unknown) => void;
  onOpen: () => void;
  onActivate: (tab: PanelTab) => void;
  onClose: (id: string) => void;
}) {
  const current = snapshot?.sessionId === sessionId ? snapshot : undefined;
  const targets = current?.targets ?? [];
  const targetTabs: PanelTab[] = targets.map(({ targetId }) => ({
    id: targetTabId(targetId), kind: "browser", targetId,
  }));
  const hasSurface = tabs.some((tab) => tab.kind === "browser");
  const visibleTabs = hasSurface
    ? tabs.flatMap((tab) => tab.kind === "browser" && targetTabs.length ? targetTabs : [tab])
    : [...tabs, ...targetTabs];
  const latest = useRef({ current, onClose });
  const lifetime = useRef(0);
  useEffect(() => { latest.current = { current, onClose }; });
  useEffect(() => {
    const generation = ++lifetime.current;
    return () => { lifetime.current = generation + 1; };
  }, [sessionId]);

  async function command(value: ComputerUseUiCommand) {
    const generation = lifetime.current;
    try {
      const result = await onComputerUse?.(value);
      // Completion must not change selection in a later session or after unmount.
      if (lifetime.current !== generation) return;
      if (value.action === "closeTarget" && result?.kind === "snapshot" &&
        result.snapshot.targets.length === 0 &&
        !latest.current.current?.targets.some((target) => target.targetId !== value.targetId)) {
        latest.current.onClose(browserId);
      }
    } catch (error) {
      if (lifetime.current === generation) onFailure?.(error);
    }
  }
  return {
    tabs: visibleTabs,
    activeId: activeId === browserId && current?.activeTargetId
      ? targetTabId(current.activeTargetId) : activeId,
    activate(tab: PanelTab) {
      if (tab.kind !== "browser") return onActivate(tab);
      onOpen();
      if (sessionId && tab.targetId && onComputerUse)
        void command({ action: "activateTarget", sessionId, targetId: tab.targetId });
    },
    close(id: string) {
      const tab = visibleTabs.find((tab) => tab.id === id);
      if (tab?.kind === "browser" && tab.targetId && sessionId && onComputerUse)
        void command({ action: "closeTarget", sessionId, targetId: tab.targetId });
      else onClose(id);
    },
    createBrowserPanelTab() {
      // Reveal on user intent, never on a delayed command completion.
      onOpen();
      if (sessionId && onComputerUse) void command({ action: "createTarget", sessionId });
    },
  };
}
