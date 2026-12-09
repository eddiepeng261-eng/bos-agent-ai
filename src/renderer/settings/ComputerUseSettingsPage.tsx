import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import type { DesktopController } from "../useDesktop";
import { navigate } from "../router";
import { cuaConfigurationPrompt, prefillCuaConfiguration } from "./cua-prompt";
import { cuaResumePrompt, isCuaSetupActive, latestCuaConfiguration, resumeCuaWork, submitCuaWork } from "./cua-setup-actions";
import { ComputerUseInstallationRows } from "./ComputerUseSettings";
import { SettingsConfirmDialog, SettingsRow, SettingsSection } from "./components/SettingsPrimitives";

type SetupIntent =
  | { kind: "configuration"; platform: string; checkUpdates: boolean }
  | { kind: "resume"; sessionId: string };

type SetupSubmission = { sessionId: string; requestId: string; text: string };

export function ComputerUseSettingsPage({ desktop }: { desktop: DesktopController }) {
  const { t } = useTranslation();
  const text = (key: string) => t(`computerUse.${key}`);
  const [intent, setIntent] = useState<SetupIntent | null>(null);
  const [pending, setPending] = useState(false);
  const [submission, setSubmission] = useState<SetupSubmission | null>(null);
  const starting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const setup = latestCuaConfiguration(desktop.workspace?.sessions ?? []);
  const setupBusy = useStore(desktop.agentStore, state => !!setup && isCuaSetupActive(state.agents[setup.id]));
  const desktopEnabled = useStore(desktop.computerUseStore, state => state.desktop.enabled);
  const submissionFailure = useStore(desktop.agentStore, state => {
    if (!submission) return undefined;
    const agent = state.agents[submission.sessionId];
    if (agent?.lastAdmissionRequestId !== submission.requestId) return undefined;
    if (agent.status === "failed" || agent.status === "stopped" ||
        (agent.status === "settled" && agent.editorText !== null)) return agent;
  });
  const { current, sessions } = desktop.workspace;
  const historyUnavailable = !!submission && sessions.some(session =>
    session.id === submission.sessionId && session.historyUnavailable);
  // Prompt admission can resolve before Work has a user message to render.
  const conversationReady = !!submission && desktop.workspaceMode === "work" && !desktop.draft &&
    !current?.previewId && current?.summary.kind === "work" && current.summary.id === submission.sessionId &&
    current.branch.some(entry => entry.kind === "user" && (entry.submissionId
      ? entry.submissionId === submission.requestId
      : entry.text === submission.text));
  const finish = () => {
    starting.current = false;
    if (mounted.current) { setPending(false); setIntent(null); }
  };
  const finishSubmission = useEffectEvent((target: SetupSubmission) => {
    if (conversationReady) {
      navigate("/");
    } else if (!desktop.crashed) {
      const unsent = submissionFailure?.editorText;
      if (unsent && !desktop.getDraft(target.sessionId))
        desktop.updateDraft(target.sessionId, unsent, { sync: true });
      desktop.failure(new Error(submissionFailure?.error ||
        t(historyUnavailable ? "chat.historyUnavailable" : "app.operationNotCompleted")));
    }
    setSubmission(null);
    finish();
  });
  const crashed = desktop.crashed;
  useEffect(() => {
    if (submission && (conversationReady || submissionFailure || historyUnavailable || crashed))
      finishSubmission(submission);
  }, [submission, conversationReady, submissionFailure, historyUnavailable, crashed]);
  const prompt = intent?.kind === "configuration"
    ? cuaConfigurationPrompt(intent.platform, intent.checkUpdates)
    : intent ? desktop.getDraft(intent.sessionId) || cuaResumePrompt : "";
  const confirm = async () => {
    if (!intent || starting.current) return;
    starting.current = true;
    setPending(true);
    try {
      if (intent.kind === "resume") {
        await resumeCuaWork({ desktop, sessionId: intent.sessionId, prompt,
          onOpened: () => { if (mounted.current) navigate("/"); },
          openFailed: text("setupResumeFailed"), draftChanged: text("setupDraftChanged") });
      } else {
        const sessionId = await prefillCuaConfiguration({ desktop, platform: intent.platform, checkUpdates: intent.checkUpdates });
        const requestId = await submitCuaWork(desktop, sessionId, prompt);
        if (mounted.current) {
          setSubmission({ sessionId, requestId, text: prompt });
          return;
        }
      }
    } catch (error) {
      desktop.failure(error);
    }
    finish();
  };
  return (
    <div className="computer-use-settings" data-testid="settings-computer-use-page">
      <SettingsSection title={text("installationSetup")}>
        <ComputerUseInstallationRows desktop={desktop}
          onConfigure={(platform, checkUpdates) => setIntent({ kind: "configuration", platform, checkUpdates })} />
        {setup && <SettingsRow label={text("setupSavedTitle")} description={text("setupSavedHint")}>
          <Button size="sm" className="cua-configure-button" data-testid="cua-setup-resume"
            onPress={() => setIntent({ kind: "resume", sessionId: setup.id })}>
            {text(setupBusy ? "setupViewTask" : "setupContinue")}
          </Button>
        </SettingsRow>}
      </SettingsSection>
      <SettingsConfirmDialog open={intent !== null} title={text("setupConfirmTitle")}
        cancelLabel={text("setupCancel")} confirmLabel={text(intent?.kind === "resume" ? "setupContinue" : "setupStart")}
        pending={pending} onCancel={() => setIntent(null)} onConfirm={() => void confirm()}
        testId="cua-setup-confirm" confirmTestId="cua-setup-start">
        <p>{text(intent?.kind === "resume" ? "setupResumeDescription" : "setupConfirmDescription")}</p>
        <p>{text("setupStages")}</p>
        <p>{text("setupPreviewOptional")}</p>
        {!desktopEnabled && <p>{text("setupControlOff")}</p>}
        <details>
          <summary>{text("setupReviewPrompt")}</summary>
          <p className="max-h-64 overflow-auto whitespace-pre-wrap text-sm">{prompt}</p>
        </details>
      </SettingsConfirmDialog>
    </div>
  );
}
