import { useCallback, useEffect, useRef } from "react";
import type { CuaInstallation } from "../../shared/cua-computer";

type ReadResult = { data?: CuaInstallation; isError: boolean };

/** Refresh Main's facts on return. A focus event never grants access or sends a turn. */
export function useCuaConfigurationAccess(options: {
  refresh(): Promise<ReadResult>;
}) {
  const latest = useRef(options); latest.current = options;
  const refresh = useCallback(() => latest.current.refresh(), []);
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [refresh]);
  return { refresh };
}
