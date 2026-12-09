import { composerInput } from "../../shared/composer-shortcuts";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { AgentStateView } from "../../shared/agent";
import type { RendererQueueInteractionInput } from "../../shared/diagnostics-publication";
import { WorkspaceIcon } from "../WorkspaceIcon";

/** Presentation of Main's queue; actions always target the saved message ID. */
export function MessageQueue({
  messages,
  paused,
  canInterject,
  canSend,
  onInterject,
  onSend,
  onWithdraw,
  queueRevision,
  interjectDisabledReason,
  onQueueInteraction,
}: {
  messages: AgentStateView["queuedMessages"];
  paused: boolean;
  canInterject: boolean;
  canSend: boolean;
  onInterject?: (id: string) => void;
  onSend?: (id: string) => void;
  onWithdraw?: (id: string) => void;
  queueRevision: number;
  interjectDisabledReason?: Exclude<RendererQueueInteractionInput["reasonCode"], "clicked">;
  onQueueInteraction?: (
    queueId: string,
    interaction: RendererQueueInteractionInput["interaction"],
    availability?: RendererQueueInteractionInput["availability"],
    reasonCode?: RendererQueueInteractionInput["reasonCode"],
  ) => void;
}) {
  const { t } = useTranslation();
  const lastAvailability = useRef(new Map<string, string>());
  useEffect(() => {
    if (paused || !onQueueInteraction) return;
    for (const item of messages) {
      const reason = interjectDisabledReason ?? (!item.withdrawable ? "not_withdrawable" : undefined);
      const availability = reason ? "disabled" : "enabled";
      const signature = `${queueRevision}:${availability}:${reason ?? ""}`;
      if (lastAvailability.current.get(item.id) === signature) continue;
      lastAvailability.current.set(item.id, signature);
      onQueueInteraction(item.id, "availability", availability, reason);
    }
    const currentIds = new Set(messages.map((item) => item.id));
    for (const id of lastAvailability.current.keys())
      if (!currentIds.has(id)) lastAvailability.current.delete(id);
  }, [interjectDisabledReason, messages, onQueueInteraction, paused, queueRevision]);
  if (!messages.length) return null;
  const actionLabel = t(paused ? "chat.sendQueued" : "chat.interjectQueued");
  return (
    <>
      {paused && (
        <p className="workspace-queue-paused" role="status">
          {t("chat.queuePaused")}
        </p>
      )}
      <ul
        className="workspace-message-queue"
        aria-label={t("chat.queueLabel")}
        aria-live="polite"
      >
        {messages.map((item) => {
          const text = composerInput(item.text).text;
          return (
          <li
            className="workspace-queue-row"
            key={item.id}
            data-testid="message-queue-item"
          >
            <WorkspaceIcon name="queuedMessage" />
            <span className="workspace-queue-content">
              <span className="workspace-queue-text" title={text}>
                {text}
              </span>
              {item.attachments.length > 0 && (
                <span
                  className="workspace-queue-attachments"
                  title={item.attachments.map((file) => file.name).join(" · ")}
                >
                  {item.attachments.map((file) => file.name).join(" · ")}
                </span>
              )}
              {item.kind === "steer" && (
                <span className="sr-only">{t("chat.queueSteer")}</span>
              )}
            </span>
            {(paused ? onSend : onInterject) && (
              <button
                type="button"
                className="workspace-queue-action workspace-queue-steer"
                disabled={!(paused ? canSend : canInterject) || !item.withdrawable}
                onClick={() => {
                  if (!paused) onQueueInteraction?.(item.id, "click", undefined, "clicked");
                  (paused ? onSend : onInterject)?.(item.id);
                }}
                aria-label={actionLabel}
                title={
                  item.kind === "steer"
                    ? t("chat.queueSteer")
                    : actionLabel
                }
              >
                <WorkspaceIcon name="steer" />
                <span>{actionLabel}</span>
              </button>
            )}
            {item.withdrawable && onWithdraw && (
              <button
                type="button"
                className="workspace-queue-action workspace-queue-withdraw"
                onClick={() => onWithdraw(item.id)}
                aria-label={t("chat.withdrawQueuedAria")}
                title={t("chat.withdrawQueued")}
              >
                <WorkspaceIcon name="queuedTrash" />
              </button>
            )}
          </li>
          );
        })}
      </ul>
    </>
  );
}
