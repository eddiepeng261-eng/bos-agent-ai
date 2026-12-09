import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "@heroui/react";
import type { AgentStateView } from "../../shared/agent";
import type { HtmlFileOpen } from "../../shared/html-preview";
import { workspaceRelativeFilePath } from "../../shared/review";
import type { FileResource } from "../../shared/workspace-files";
import type { LinkOpenTarget } from "../../shared/workspace";
import { requestedHtmlPreview } from "./work-output-model";
import {
  openWorkFileExternally,
  workFileDestination,
} from "./work-file-opening";

export function useWorkFileOpening(
  resource: FileResource | null,
  preference: LinkOpenTarget,
  agent: AgentStateView,
  openPanel: () => void,
) {
  const { t, i18n } = useTranslation();
  const nextId = useRef(0);
  const observed = useRef<{ sessionId: string; started: number } | null>(null);
  const [request, setRequest] = useState<{
    id: number;
    sessionId: string;
    cwd: string;
    path: string;
    source?: boolean;
  } | null>(null);
  const sessionId = resource?.sessionId;
  const currentRequest =
    request &&
    request.sessionId === sessionId &&
    request.cwd === resource?.cwd &&
    resource.hasWorkspace
      ? request
      : null;
  useEffect(() => {
    setRequest(null);
    observed.current = null;
  }, [sessionId]);
  const openFile = useCallback(
    (reference: string, mode?: HtmlFileOpen) => {
      if (!resource?.hasWorkspace || !resource.sessionId) return;
      const path = workspaceRelativeFilePath(reference, resource.cwd);
      if (!path) return;
      const target = workFileDestination(path, preference, mode);
      if (target === "external" || target === "document") {
        void openWorkFileExternally(
          resource,
          path,
          target,
          !i18n.language?.startsWith("zh"),
        ).catch(() =>
          toast.danger(
            t(
              target === "external"
                ? "workOutput.htmlOpenFailed"
                : "workOutput.openFailed",
            ),
          ),
        );
        return;
      }
      setRequest({
        id: ++nextId.current,
        sessionId: resource.sessionId,
        cwd: resource.cwd,
        path,
        source:
          target === "source" ? true : target === "preview" ? false : undefined,
      });
      openPanel();
    },
    [resource, preference, i18n.language, t, openPanel],
  );
  const handled = useCallback((id: number) => {
    setRequest((latest) => (latest?.id === id ? null : latest));
  }, []);

  useEffect(() => {
    if (!sessionId || agent.sessionId !== sessionId || !agent.turnStartedAt)
      return;
    if (agent.busy && agent.runId) {
      observed.current = { sessionId, started: agent.turnStartedAt };
      return;
    }
    if (
      observed.current?.sessionId !== sessionId ||
      observed.current.started !== agent.turnStartedAt
    )
      return;
    observed.current = null;
    if (
      preference !== "browser" ||
      agent.status !== "settled" ||
      agent.finalReplyReceived !== true ||
      !resource?.hasWorkspace
    )
      return;
    const path = requestedHtmlPreview(agent.tools, resource.cwd);
    if (path) openFile(path, "preview");
  }, [agent, openFile, preference, resource, sessionId]);
  return { request: currentRequest, handled, openFile };
}
