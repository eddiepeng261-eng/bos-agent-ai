import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { toast } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { StartupStage } from "./StartupStage";
import { WelcomePage } from "./WelcomePage";
import { AiSetupPage } from "./AiSetupPage";
import { PendingRequest } from "../ui-requests/PendingRequest";
import { StartupSplash, StartupStatus } from "../StartupLoading";
import { btn } from "../ui";
import type { DesktopController } from "../useDesktop";
import type { AuthHandlers } from "../settings/auth-handlers";
import type { OnboardingRouteStep } from "../router";

export function OnboardingFlow({
  desktop,
  step,
  startupOnly = false,
  goTo,
  finishOnboarding,
  authHandlers,
}: {
  desktop: DesktopController;
  step: OnboardingRouteStep;
  startupOnly?: boolean;
  goTo: (step: OnboardingRouteStep) => Promise<void>;
  finishOnboarding: () => Promise<void>;
  authHandlers: AuthHandlers;
}) {
  const { error, crashed, busy, ready } = desktop;
  const auth = useStore(desktop.authStore, state => state);
  const { t } = useTranslation();
  // Only an initial welcome needs the minimum check presentation. Returning
  // from AI setup must not introduce another artificial wait.
  const [welcomeCheckElapsed, setWelcomeCheckElapsed] = useState(
    step !== "welcome",
  );
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  useEffect(() => {
    if (welcomeCheckElapsed) return;
    const timer = window.setTimeout(() => setWelcomeCheckElapsed(true), 1000);
    return () => window.clearTimeout(timer);
  }, [welcomeCheckElapsed]);
  async function skipOnboarding() {
    await finishOnboarding();
    toast.info(t("onboarding.connect.feedback.skipped"));
  }

  const crashMessage = useRef("");
  useEffect(() => {
    if (!ready) return;
    if (crashed && error && crashMessage.current !== error) {
      crashMessage.current = error;
      toast.danger(error);
    } else if (!crashed && !busy && !error && crashMessage.current) {
      crashMessage.current = "";
      toast.success(t("onboarding.connect.feedback.recovered"));
    }
  }, [ready, crashed, busy, error, t]);
  return (
    <div
      className="flex h-screen w-full min-w-0 overflow-hidden bg-background"
      aria-busy={!ready || undefined}
    >
      <div className="drag-region fixed inset-x-0 top-0 z-40 h-10" />
      {error && ready && (
        <div
          className="fixed bottom-5 left-1/2 z-50 flex w-[min(760px,92vw)] -translate-x-1/2 items-center gap-3 rounded-xl border border-danger/20 bg-overlay px-4 py-3 text-[13px] text-overlay-foreground shadow-overlay"
          role="alert"
        >
          <span className="min-w-0 break-words font-medium">{error}</span>
          <button
            className={`${btn} ml-auto shrink-0 whitespace-nowrap px-3 py-1.5 text-[11.5px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
            onClick={() =>
              void (crashed ? desktop.restart() : desktop.refresh())
            }
            disabled={busy}
          >
            {crashed ? t("app.restartRuntime") : t("onboarding.flow.recheck")}
          </button>
        </div>
      )}
      <AnimatePresence initial={false} mode="wait" propagate>
        <StartupStage
          key={step}
          stage={step}
          direction={direction}
          animate={!startupOnly}
        >
          {step === "welcome" ? (
            startupOnly ? (
              <StartupSplash loading={t("app.startup.loading")} />
            ) : (
              <WelcomePage
                disabled={busy || crashed}
                startup={
                  !ready || !welcomeCheckElapsed ? (
                    <StartupStatus
                      loading={t("app.startup.loading")}
                      supporting={t("app.startup.supporting")}
                    />
                  ) : undefined
                }
                onStart={() => {
                  setDirection("forward");
                  void goTo("ai").catch((failure) => {
                    desktop.failure(failure);
                    toast.danger(
                      t("onboarding.connect.verification.errors.save"),
                    );
                  });
                }}
              />
            )
          ) : (
            <div className="h-full w-full" inert={!ready}>
              <AiSetupPage
                auth={auth}
                currentProvider={desktop.config?.provider}
                disabled={!ready || busy || crashed}
                onBack={() => {
                  setDirection("back");
                  void goTo("welcome").catch(desktop.failure);
                }}
                onFinish={async () => {
                  await finishOnboarding();
                  toast.success(t("onboarding.connect.feedback.connected"));
                }}
                onSkip={skipOnboarding}
                onFeedback={(kind, message) => {
                  if (kind === "info") toast.info(message);
                  else toast[kind](message);
                }}
                {...authHandlers}
              />
            </div>
          )}
        </StartupStage>
      </AnimatePresence>
      <PendingRequest
        agentStore={desktop.agentStore}
        sessions={desktop.workspace.sessions}
        includeCurrentTools
        agentAction={desktop.agentAction}
        failure={desktop.failure}
      />
    </div>
  );
}
