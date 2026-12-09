import { useCallback, useState } from "react";

/** App-owned UI memory; leaving the workspace must not discard session choices. */
export function useSessionPanelVisibility(sessionId: string | null) {
  const [openSessions, setOpenSessions] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const setVisible = useCallback(
    (visible: boolean) => {
      if (!sessionId) return;
      setOpenSessions((previous) => {
        if (previous.has(sessionId) === visible) return previous;
        const next = new Set(previous);
        if (visible) next.add(sessionId);
        else next.delete(sessionId);
        return next;
      });
    },
    [sessionId],
  );
  return {
    visible: sessionId !== null && openSessions.has(sessionId),
    setVisible,
  };
}
