import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConnectAiPageProps } from "../onboarding/onboarding-types";

const providerIds: Readonly<Record<string, string>> = {
  grok: "xai-oauth",
};
type Attempt = {
  id: string;
  providerId: string;
  timer: ReturnType<typeof setTimeout>;
};
type Props = Pick<
  ConnectAiPageProps,
  | "auth"
  | "onLogin"
  | "onLoginForSetup"
  | "onCancel"
  | "onFinish"
  | "onFeedback"
> & { officialId: string; enabled: boolean };

/** Owns only this form's authorization attempt; Main retains OAuth and credential facts. */
export function useOAuthConnection({
  officialId,
  enabled,
  auth,
  onLogin,
  onLoginForSetup,
  onCancel,
  onFinish,
  onFeedback,
}: Props) {
  const { t } = useTranslation();
  const providerId = providerIds[officialId];
  const current = useRef<Attempt | null>(null);
  const mounted = useRef(true);
  const cancellation = useRef<Promise<void> | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const externalPending =
    Boolean(providerId) &&
    enabled &&
    auth?.login?.providerId === providerId &&
    auth?.login?.status === "logging_in";

  const feedback: NonNullable<Props["onFeedback"]> = (kind, message) => {
    if (mounted.current) onFeedback?.(kind, message);
  };
  const cancel = (notify = true): Promise<void> => {
    if (cancellation.current) return cancellation.current;
    const attempt = current.current;
    if (!attempt && !externalPending) return Promise.resolve();
    current.current = null;
    if (attempt) clearTimeout(attempt.timer);
    if (mounted.current) {
      setPending(null);
      setCancelling(true);
    }
    const operation = (async () => {
      try {
        await onCancel();
        if (notify)
          feedback("info", t("onboarding.connect.feedback.cancelled"));
      } catch {
        const message = t("onboarding.connect.feedback.cancelFailed");
        feedback("danger", message);
        throw new Error(message);
      } finally {
        cancellation.current = null;
        if (mounted.current) setCancelling(false);
      }
    })();
    cancellation.current = operation;
    return operation;
  };
  const cancelOwnedAttempt = useEffectEvent(() => {
    if (current.current) void cancel(false).catch(() => {});
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelOwnedAttempt();
    };
  }, []);
  useEffect(() => () => cancelOwnedAttempt(), [providerId, enabled]);

  const authorize = async () => {
    if (!enabled || !providerId || current.current || cancellation.current)
      return;
    const attempt: Attempt = {
      id: crypto.randomUUID(),
      providerId,
      timer: setTimeout(() => {
        if (current.current !== attempt || cancellation.current) return;
        void cancel(false)
          .then(() => {
            feedback("warning", t("onboarding.connect.oauth.timeout"));
          })
          .catch(() => {});
      }, 90_000),
    };
    current.current = attempt;
    setPending(providerId);
    let finishing = false;
    try {
      // The setup handler confirms the matching provider is actually configured.
      const connected = onLoginForSetup
        ? await onLoginForSetup(providerId, "oauth", "browser")
        : (await onLogin(providerId, "oauth", "browser"), true);
      if (!mounted.current || current.current !== attempt) return;
      if (!connected) return;
      current.current = null;
      clearTimeout(attempt.timer);
      setPending(null);
      finishing = true;
      await onFinish();
    } catch (error) {
      if (!finishing && current.current !== attempt) return;
      feedback(
        "danger",
        error instanceof Error ? error.message : t("auth.loginFailed"),
      );
    } finally {
      if (current.current === attempt) {
        current.current = null;
        clearTimeout(attempt.timer);
        if (mounted.current) setPending(null);
      }
    }
  };
  const configured = auth?.providers.some(
    (row) =>
      row.providerId === providerId &&
      row.credentialType === "oauth" &&
      row.status === "configured",
  );
  return {
    available: Boolean(providerId),
    busy:
      (enabled && pending === providerId) ||
      Boolean(externalPending) ||
      cancelling,
    cancelling,
    configured: Boolean(configured),
    authorize,
    cancel,
  };
}
