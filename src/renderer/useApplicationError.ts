import { useEffect, useRef, useState } from "react";
import { formatUserFacingError } from "../shared/user-error";
import type { DiagnosticFailureReference } from "../shared/application-errors";
import { failureReference } from "../shared/local-failure-report";
import type { DesktopBridge } from "../shared/protocol";
import { desktopApi } from "./desktop-api";
import { reportRendererFailure } from "./application-failures";

export function useApplicationError(translate: (key: string) => string, getApi: () => DesktopBridge = desktopApi) {
  const [state, setState] = useState<{ message: string; diagnostic?: DiagnosticFailureReference }>({ message: "" });
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);
  return {
    error: state.message, errorDiagnostic: state.diagnostic,
    setError: (message: string) => { revision.current++; setState({ message }); },
    reportError: (cause: unknown) => {
      const generation = ++revision.current;
      const diagnostic = failureReference(cause);
      setState({ message: formatUserFacingError(cause, translate), diagnostic });
      if (!diagnostic) void reportRendererFailure(cause, getApi).then(reference => {
        if (reference && generation === revision.current) setState(current => ({ ...current, diagnostic: reference }));
      });
    },
  };
}
