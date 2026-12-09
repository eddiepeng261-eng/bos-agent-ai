import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Tooltip } from "@heroui/react";
import { ConversationIcon } from "./ConversationIcon";
import { DoctorFeedbackButton } from "../doctor/DoctorFeedbackButton";
import type { DoctorObjectSource } from "../../shared/doctor";

function formatTime(timestamp?: string) {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return {
    iso: date.toISOString(),
    label: date.toLocaleString(undefined, {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
  };
}

export function MessageMeta({
  timestamp,
  elapsedMs,
  text,
  align,
  streaming,
  showActivity = true,
  activityLabel,
  pointerOnly = false,
  doctorSessionId,
  doctorSources,
}: {
  timestamp?: string;
  elapsedMs?: number;
  text: string;
  align: "start" | "end";
  streaming?: boolean;
  showActivity?: boolean;
  activityLabel?: string;
  pointerOnly?: boolean;
  canEdit?: boolean;
  onEditStart?: () => void;
  doctorSessionId?: string;
  doctorSources?: readonly DoctorObjectSource[];
}) {
  const { t, i18n } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const copyGeneration = useRef(0);
  useEffect(
    () => () => {
      copyGeneration.current++;
      if (copyTimer.current !== undefined) {
        window.clearTimeout(copyTimer.current);
        copyTimer.current = undefined;
      }
    },
    [],
  );
  const time = formatTime(timestamp);
  if (!time && !text.trim() && !doctorSources?.length) return null;

  const metaClass = `conversation-message-meta conversation-message-meta-${align} relative`;
  if (streaming) {
    // Reserve the same metadata row for the completed reply actions.
    return (
      <div className={metaClass}>
        {showActivity && text.trim() ? (
          <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center">
            <span className="work-current-action">
              {activityLabel ?? t("process.running")}
            </span>
          </div>
        ) : null}
      </div>
    );
  }

  const fullTime = time
    ? new Date(time.iso).toLocaleString(i18n.resolvedLanguage, {
        dateStyle: "full",
        timeStyle: "medium",
      })
    : "";
  const copyLabel = t(
    align === "start" ? "message.copyReply" : "message.copyMessageAria",
  );
  const timeContent = time && (
    <Tooltip delay={400} closeDelay={0}>
      <Tooltip.Trigger<"time">
        render={(props) => <time {...props} />}
        role={undefined}
        tabIndex={pointerOnly ? -1 : 0}
        aria-label={fullTime}
        dateTime={time.iso}
        className="conversation-message-time text-[11px] leading-none text-muted"
      >
        {time.label}
      </Tooltip.Trigger>
      <Tooltip.Content placement="top">
        <div>{fullTime}</div>
        {elapsedMs !== undefined &&
          Number.isFinite(elapsedMs) &&
          elapsedMs >= 0 && (
            <div>
              {t("process.processedFor", {
                time: formatProcessDuration(elapsedMs),
              })}
            </div>
          )}
      </Tooltip.Content>
    </Tooltip>
  );

  return (
    <div className={metaClass} data-pointer-only={pointerOnly || undefined}>
      <div
        className={`conversation-message-actions flex min-h-[inherit] flex-wrap items-center gap-1 ${
          align === "end" ? "justify-end" : "justify-start"
        }`}
        onKeyDownCapture={
          pointerOnly
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                }
              }
            : undefined
        }
        onKeyUpCapture={
          pointerOnly
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                }
              }
            : undefined
        }
      >
        {align === "end" ? timeContent : null}
        {doctorSources?.length ? (
          <DoctorFeedbackButton
            compact
            excludeFromTabOrder={pointerOnly}
            className="conversation-message-action"
            sessionId={doctorSessionId}
            sources={doctorSources}
          />
        ) : null}
        {text.trim() ? (
          <Tooltip delay={0}>
            <Button
              type="button"
              variant="ghost"
              isIconOnly
              excludeFromTabOrder={pointerOnly}
              className="conversation-message-action conversation-message-copy"
              aria-label={copied ? t("message.copied") : copyLabel}
              onClick={async () => {
                const generation = ++copyGeneration.current;
                try {
                  await navigator.clipboard.writeText(text);
                  // 剪贴板写入不可取消，只接受当前点击且组件仍挂载的结果。
                  if (generation !== copyGeneration.current) return;
                  if (copyTimer.current !== undefined) {
                    window.clearTimeout(copyTimer.current);
                  }
                  setCopied(true);
                  copyTimer.current = window.setTimeout(() => {
                    copyTimer.current = undefined;
                    setCopied(false);
                  }, 2000);
                } catch {
                  if (generation !== copyGeneration.current) return;
                  if (copyTimer.current !== undefined) {
                    window.clearTimeout(copyTimer.current);
                    copyTimer.current = undefined;
                  }
                  setCopied(false);
                }
              }}
            >
              <ConversationIcon name={copied ? "check" : "copy"} />
              <span className="sr-only" aria-live="polite">
                {copied ? t("message.copied") : copyLabel}
              </span>
            </Button>
            <Tooltip.Content placement="top">
              {copied ? t("message.copied") : copyLabel}
            </Tooltip.Content>
          </Tooltip>
        ) : null}
        {align === "start" ? timeContent : null}
      </div>
    </div>
  );
}

function formatProcessDuration(ms: number): string {
  const seconds = Math.max(1, Math.floor(ms / 1_000));
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainingSeconds = seconds % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (remainingSeconds > 0 || parts.length === 0)
    parts.push(`${remainingSeconds}s`);
  return parts.join(" ");
}
