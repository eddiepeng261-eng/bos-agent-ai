import { useEffect, useRef } from "react";
import type { SessionKind } from "../shared/chat";
import type { WorkspaceCommand } from "../shared/workspace";

/** Re-read through the existing navigation gate after the SDK changes its filter. */
export function useSdkUiMode(
  ready: boolean,
  mode: SessionKind,
  refresh: (command: WorkspaceCommand, background: boolean) => Promise<unknown>,
  failure: (error: unknown) => void,
) {
  const callbacks = useRef({ refresh, failure });
  useEffect(() => { callbacks.current = { refresh, failure }; }, [refresh, failure]);
  useEffect(() => {
    if (!ready) return;
    let current = true;
    void callbacks.current.refresh({ action: "selectUiMode", chatWork: mode === "chat" ? 1 : 2 }, true)
      .catch(error => { if (current) callbacks.current.failure(error); });
    return () => { current = false; };
  }, [ready, mode]);
}
