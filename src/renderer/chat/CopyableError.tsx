import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import { replyServiceError } from "../../shared/reply-service-error";
import type { DiagnosticFailureReference } from "../../shared/application-errors";

export function isReplyStreamInterruption(message: string) {
  return message.includes("completions stream closed before a finish_reason was received");
}

/**
 * Provider failure signatures whose raw English text says nothing useful to the
 * user. Ordered: the first match wins. Keys name a `message.*` translation.
 *
 * The idle watchdog words a hang as "stalled while waiting for the next event",
 * which used to reach the alert untranslated even though it is an ordinary
 * upstream timeout.
 */
const REPLY_FAILURE_DISPLAYS: ReadonlyArray<readonly [RegExp, string]> = [
  [/stream stalled while waiting for the next event|stream stall(?:ed)?\b/i, "message.replyStreamStalled"],
  [/socket connection was closed unexpectedly|ECONNRESET|terminated.*socket/i, "chatMode.connectionInterrupted"],
  [/completions stream closed before a finish_reason/i, "message.replyStreamInterrupted"],
];

/** Locale key explaining a known reply failure; `undefined` keeps the raw text. */
export function replyFailureDisplayKey(message: string): string | undefined {
  return replyServiceError(message)?.displayKey ??
    REPLY_FAILURE_DISPLAYS.find(([pattern]) => pattern.test(message))?.[1];
}

export function CopyableError({
  message,
  displayMessage,
  diagnostic,
  className,
}: {
  message: string;
  displayMessage?: string;
  diagnostic?: DiagnosticFailureReference;
  className?: string;
}) {
  const { t } = useTranslation();
  const displayKey = replyFailureDisplayKey(message);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    if (timer.current !== undefined) window.clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    try {
      const details = diagnostic ? [
        message,
        t("message.diagnosticReference", { reference: `${diagnostic.appBootId}:${diagnostic.operationId ?? diagnostic.eventSeq}` }),
        t("message.diagnosticTime", { time: new Date(diagnostic.observedAt).toISOString() }),
        ...(!diagnostic.recorded ? [t("message.diagnosticUnavailable")] : []),
      ].join("\n") : message;
      await navigator.clipboard.writeText(details);
      setCopied(true);
      if (timer.current !== undefined) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = undefined;
        setCopied(false);
      }, 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className={`flex min-w-0 items-start gap-2 ${className ?? ""}`}>
      <span className="min-w-0 flex-1 break-words">{displayMessage ?? (displayKey ? t(displayKey) : message)}</span>
      <button
        type="button"
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-[11px] text-current opacity-80 hover:bg-danger/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        aria-label={copied ? t("message.copied") : t("message.copyError")}
        title={copied ? t("message.copied") : t("message.copyError")}
        onClick={() => void copy()}
      >
        {copied ? <CubeIcon name="check" size={13} aria-hidden="true" /> : <CubeIcon name="copy" size={13} aria-hidden="true" />}
        {copied ? t("message.copied") : t("message.copyError")}
      </button>
    </div>
  );
}
