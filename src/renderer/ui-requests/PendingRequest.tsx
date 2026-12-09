import type { DesktopController } from "../useDesktop";
import type { AgentStateView, UiRequestView } from "../../shared/agent";
import type { AgentStateStore } from "../agent/model";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import { RequestDialog } from "./RequestDialog";

export type PendingUiItem = {
  request: UiRequestView;
  sessionId: string | null;
  sessionName: string | null;
};

/** A tool approval belongs to the composer bar, never to the global dialog.
 *  The tool identity can arrive without a card (`toolName` + choices) when the
 *  runtime asks before the tool starts, so do not gate on `toolCallId` alone. */
export function isInlineToolApproval(request: UiRequestView): boolean {
  return Boolean(
    request.toolCallId || (request.toolName && request.choices?.length),
  );
}

/** Collect pending UI requests. Session names stay raw data; the dialog
 *  localizes the background-session placeholder with the active locale. */
export function collectUiRequests(
  agents: Readonly<Record<string, Pick<AgentStateView, "ui" | "sessionId">>>,
  global: Pick<AgentStateView, "ui">,
  sessions: readonly { readonly id: string; readonly name: string }[],
): PendingUiItem[] {
  const names = new Map(sessions.map((item) => [item.id, item.name]));
  return [
    ...global.ui.map((request) => ({
      request,
      sessionId: null as string | null,
      sessionName: null as string | null,
    })),
    ...Object.values(agents).flatMap((state) =>
      state.ui.map((request) => ({
        request,
        sessionId: state.sessionId,
        sessionName: state.sessionId
          ? (names.get(state.sessionId) ?? null)
          : null,
      })),
    ),
  ];
}

export function PendingRequest({
  agentStore,
  sessions,
  currentSessionId,
  relatedSessionIds,
  agentAction,
  failure,
}: {
  agentStore: AgentStateStore;
  sessions: readonly { readonly id: string; readonly name: string }[];
  currentSessionId?: string | null;
  relatedSessionIds?: readonly string[];
  includeCurrentTools?: boolean;
  agentAction: DesktopController["agentAction"];
  failure: (error: unknown) => void;
}) {
  const globalUi = useStore(agentStore, (state) => state.globalAgent.ui);
  const agentUis = useStore(agentStore, useShallow((state) =>
    Object.values(state.agents).map((agent) => agent.ui),
  ));
  const sessionIds = useStore(agentStore, useShallow((state) =>
    Object.values(state.agents).map((agent) => agent.sessionId),
  ));
  const items = collectUiRequests(
    Object.fromEntries(agentUis.map((ui, index) => [
      index,
      { ui, sessionId: sessionIds[index] ?? null },
    ])),
    { ui: globalUi },
    sessions,
  );
  // Only global (system-level) and current-session requests may surface as a
  // modal; background sessions keep their approvals inline until the user
  // returns to them, so switching sessions is never interrupted by a popup.
  // select 和 editor 由所属会话的底部输入区显示，不弹模态。
  const related = new Set(
    (relatedSessionIds ?? []).filter((id): id is string => Boolean(id)),
  );
  const visible = items.filter(
    (item) =>
      item.request.kind !== "select" &&
      item.request.kind !== "editor" &&
      !isInlineToolApproval(item.request) &&
      (!item.sessionId ||
        item.sessionId === currentSessionId ||
        related.has(item.sessionId))
  );
  const request = visible[0];
  const { t } = useTranslation();
  if (!request) return null;
  return (
    <RequestDialog
      key={request.request.id}
      request={request.request}
      remaining={visible.length - 1}
      source={request.sessionName ?? (request.sessionId ? t("uiRequest.backgroundSession") : null)}
      respond={(value) =>
        void agentAction({
          action: "respond",
          ...(request.sessionId ? { sessionId: request.sessionId } : {}),
          id: request.request.id,
          generation: request.request.generation,
          value,
        }).catch(failure)
      }
    />
  );
}
