import { replayFirstTaskGuide } from "./onboarding/first-task/replay";
import { SIDEBAR_COLLAPSIBLE, SIDEBAR_COMPACT_QUERY, SIDEBAR_MIN_WIDTH } from "./layout/sidebar-policy";
import { matchAppShortcut } from "./settings/shortcuts";
import { useStore } from "zustand";
import { useInteractionSounds } from "./settings/useInteractionSounds";
import { ChatPage } from "./chat/ChatPage";
import { useChatSubmission } from "./chat/useChatSubmission";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { OnboardingState } from "../shared/workspace";
import { WorkspacePage } from "./chat/WorkspacePage";
import { useSessionPanelVisibility } from "./chat/useSessionPanelVisibility";
import { useSubmission } from "./chat/useSubmission";
import { Sidebar } from "./layout/Sidebar";
import { SidebarFooter } from "./layout/SidebarFooter";
import { SidebarRail } from "./layout/SidebarRail";
import { SidebarDrawerLayer } from "./layout/SidebarDrawerLayer";
import { useResponsiveSidebar } from "./layout/useResponsiveSidebar";
import { PanelResizer } from "./layout/PanelResizer";
import { OnboardingFlow } from "./onboarding/OnboardingFlow";
import {
  navigate,
  pathForOnboarding,
  pathForSettings,
  useAppRoute,
  type OnboardingRouteStep,
} from "./router";
import { createAuthHandlers } from "./settings/auth-handlers";
import { SettingsPage } from "./settings/SettingsPage";
import { ScheduledTasksPage } from "./scheduled/ScheduledTasksPage";
import { PendingRequest } from "./ui-requests/PendingRequest";
import { btn } from "./ui";
import { useDesktop } from "./useDesktop";
import { applyUiLocale, resolveUiLocale } from "./i18n";
import { useNotificationNavigation } from "./notifications/useNotificationNavigation";
import { displayedNotificationSession } from "./notifications/view";
import { StartupRecovery } from "./StartupRecovery";
import { RouteLoading } from "./RouteLoading";
import {
  AnimatePresence,
  MotionConfig,
} from "motion/react";
import { StartupStage } from "./onboarding/StartupStage";
import { PageTransition } from "./layout/PageTransition";
import {
  WorkspaceModeProvider,
  WorkspaceModeTransition,
} from "./layout/WorkspaceModeTransition";
import { FailureDiagnosisButton } from "./doctor/FailureDiagnosisButton";
import { DoctorProvider } from "./doctor";
import { DesktopOverlays } from "./DesktopOverlays";
import { CopyableError } from "./chat/CopyableError";


declare global {
  interface Window {
    __resetOnboarding?: (step?: OnboardingRouteStep) => Promise<void>;
  }
}

/** Where to send users who hit workspace/settings without being allowed in. */
function resumeOnboardingStep(
  onboarding: OnboardingState,
): OnboardingRouteStep {
  if (onboarding.step === "done") return "ai";
  return onboarding.step;
}

export function App() {
  const { t } = useTranslation();

  // Cold launches use a compact loading surface before the workspace is ready.
  const initialStartupSplash = useRef(
    typeof window !== "undefined" && window.location.hash === "#/startup",
  ).current;

  const [conversationSearchOpen, setConversationSearchOpen] = useState(false);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const { sidebarOpen, setSidebarOpen, narrow, closeAfterNavigation } = useResponsiveSidebar();
  // 左侧栏宽度跟随拖动分割线。宽度只在拖动/窗口变化时收敛，且渲染时
  // 始终再做一次安全化：窗口变小后旧宽度不能把中间聊天区挤扁。
  const [sidebarWidth, setSidebarWidth] = useState(210);
  const minSidebarWidth = SIDEBAR_MIN_WIDTH;
  const maxSidebarWidth = Math.max(320, Math.round(window.innerWidth * 0.32));
  const safeSidebarWidth = Number.isFinite(sidebarWidth)
    ? Math.min(Math.max(sidebarWidth, minSidebarWidth), maxSidebarWidth)
    : 210;
  const requestedRoute = useAppRoute();
  const desktop = useDesktop();
  const externalBrowserReveals = useRef(new Map<string, string>());
  const sessionPanel = useSessionPanelVisibility(
    !desktop.draft && desktop.workspace.current?.summary.kind === "work"
      ? desktop.workspace.current.summary.id
      : null,
  );
  useInteractionSounds(
    desktop.workspace.preferences.interactionSounds,
    desktop.agentStore,
  );
  const workspaceMode = desktop.workspaceMode;
  const modeReady =
    !desktop.workspace.current ||
    desktop.workspace.current.summary.kind === workspaceMode ||
    (workspaceMode === "chat"
      ? Boolean(desktop.chatDraft)
      : Boolean(desktop.draft));
  const setWorkspaceMode = (mode: "work" | "chat") => {
    void desktop.activateWorkspaceMode(mode).catch(desktop.failure);
  };
  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;
  const { workspace, busy, error, crashed, ready, workspaceReady } = desktop;
  const workspaceError = error || desktop.config?.error;
  const [startupFailure, setStartupFailure] = useState("");
  useEffect(() => {
    if (!ready && !busy && error) setStartupFailure(error);
  }, [ready, busy, error]);
  const onboarding = workspace.onboarding;
  const canEnterApp = workspaceReady && onboarding.completed;
  const startupStateCaptured = useRef(false);
  const skipStartupWorkspaceEntrance = useRef(false);
  if (initialStartupSplash && workspaceReady && !startupStateCaptured.current) {
    startupStateCaptured.current = true;
    skipStartupWorkspaceEntrance.current = onboarding.completed;
  }
  const holdStartupSplash =
    requestedRoute.page === "onboarding" && initialStartupSplash && !ready;
  const route = !workspaceReady
    ? requestedRoute
    : !canEnterApp
      ? requestedRoute.page === "onboarding"
        ? requestedRoute
        : {
            page: "onboarding" as const,
            step: resumeOnboardingStep(onboarding),
          }
      : holdStartupSplash
        ? requestedRoute
        : requestedRoute.page === "onboarding"
          ? { page: "workspace" as const }
          : requestedRoute;
  useEffect(() => {
    if (!ready) return;
    if (!onboarding.completed && requestedRoute.page !== "onboarding")
      navigate(pathForOnboarding(resumeOnboardingStep(onboarding)));
    else if (onboarding.completed && requestedRoute.page === "onboarding")
      navigate("/");
  }, [ready, onboarding.completed, onboarding.step, requestedRoute.page]);
  // 等待初始化完成，再按工作区偏好创建首个 Work 草稿。
  useEffect(() => {
    if (!ready || !canEnterApp || desktopRef.current.workspaceMode !== "work")
      return;
    if (desktopRef.current.draft || desktopRef.current.workspace.current)
      return;
    void desktopRef.current.startDraft();
  }, [ready, canEnterApp, workspace.current, desktop.draft]);
  const displayedSessionId = displayedNotificationSession(
    route.page,
    workspaceMode,
    workspace.current?.summary,
    !!desktop.draft,
    !!desktop.chatDraft,
  );
  const notifications = useNotificationNavigation({
    desktop, ready, canEnterApp, page: route.page, displayedSessionId,
  });
  const onAuthScreen =
    (route.page === "settings" &&
      (route.category === "api" || route.category === "model")) ||
    (route.page === "onboarding" && route.step === "ai");

  const authLoginStatus = useStore(desktop.authStore, state => state.login?.status);
  useEffect(() => {
    if (onAuthScreen) return;
    if (authLoginStatus === "logging_in")
      void desktop.authAction({ action: "cancel" }).catch(desktop.failure);
  }, [onAuthScreen, authLoginStatus]);
  useEffect(() => {
    // 界面语言即时切换：快照里的 locale 一变就同步 i18next 与 <html lang>，
    // 不重载窗口，不影响 Worker、Pi Runtime、流式传输、草稿或审批。
    const snapshotLocale = workspace.locale;
    if (!workspaceReady || !snapshotLocale) return;
    const resolved = resolveUiLocale(snapshotLocale);
    applyUiLocale(resolved, snapshotLocale);
  }, [workspace.locale, workspaceReady]);
  useEffect(() => {
    const onResize = () => {
      // 窗口缩小后把已存宽度收敛回允许范围，避免侧栏霸占窗口。
      setSidebarWidth((value) =>
        Number.isFinite(value)
          ? Math.min(
              Math.max(value, SIDEBAR_MIN_WIDTH),
              Math.max(320, Math.round(window.innerWidth * 0.32)),
            )
          : 210,
      );
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = matchAppShortcut(event);
      if (
        !action ||
        !canEnterApp ||
        conversationSearchOpen ||
        document.querySelector('[role="dialog"]')
      )
        return;
      if (action === "restartOnboarding") {
        if (ready && route.page === "settings") {
          event.preventDefault();
          event.stopPropagation();
          restartOnboarding();
        }
        return;
      }
      const current = desktopRef.current;
      const sessionId = current.workspace.current?.summary.id;
      const agent = sessionId
        ? current.agentStore.getState().agents[sessionId]
        : undefined;
      if (action === "approve" || action === "deny") {
        if (route.page !== "workspace") return;
        const request = agent?.ui.find((item) => item.kind === "confirm");
        if (!request || !agent?.sessionId) return;
        event.preventDefault();
        event.stopPropagation();
        void current
          .agentAction({
            action: "respond",
            sessionId: agent.sessionId,
            id: request.id,
            generation: request.generation,
            value: action === "approve",
          })
          .catch(current.failure);
        return;
      }
      event.preventDefault();
      if (action === "newChat") {
        navigate("/");
        void current
          .activateWorkspaceMode("chat")
          .then(() => current.startChatDraft())
          .catch(current.failure);
      }
      if (action === "newTask") {
        navigate("/");
        void current.startDraft().catch(current.failure);
      }
      if (action === "search") {
        navigate("/");
        setSidebarOpen(true);
        setConversationSearchOpen(true);
      }
      if (action === "switchMode") {
        navigate("/");
        void current
          .activateWorkspaceMode(
            current.workspaceMode === "chat" ? "work" : "chat",
          )
          .catch(current.failure);
      }
      if (action === "openSettings") navigate(pathForSettings("general"));
      if (action === "back") {
        if (route.page === "settings") navigate("/");
        else window.history.back();
      }
      if (
        action === "stop" &&
        route.page === "workspace" &&
        agent?.busy &&
        agent.sessionId
      )
        void current
          .agentAction({
            action: "stop",
            sessionId: agent.sessionId,
            runId: agent.runId,
          })
          .catch(current.failure);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [ready, canEnterApp, route.page, conversationSearchOpen]);

  const submission = useSubmission(desktop);
  const chatSubmission = useChatSubmission(desktop);
  const patchOnboarding = async (next: Partial<OnboardingState>) => {
    const saved = await desktop.workspaceAction({
      action: "setOnboarding",
      onboarding: next,
    });
    if (!saved)
      throw new Error(t("onboarding.connect.verification.errors.save"));
  };
  const goToOnboarding = async (step: OnboardingRouteStep) => {
    await patchOnboarding({ step });
    navigate(pathForOnboarding(step));
  };
  const finishOnboarding = async () => {
    await patchOnboarding({ completed: true, step: "done" });
    navigate("/");
  };
  const replayPending = useRef<Promise<void> | null>(null);
  const replayGuide = (fromWelcome: boolean) => {
    if (replayPending.current) return replayPending.current;
    const pending = replayFirstTaskGuide({
      startDraft: () => desktopRef.current.startDraft(null),
      save: patchOnboarding,
      showWork: () => setWorkspaceMode("work"),
      navigate,
    }, fromWelcome).finally(() => { replayPending.current = null; });
    replayPending.current = pending;
    return pending;
  };
  const restartOnboarding = useEffectEvent(() => {
    void replayGuide(true).catch((failure) => {
      desktop.failure(failure);
      toast.danger(t("onboarding.connect.verification.errors.save"));
    });
  });
  const startFirstTaskGuide = () => replayGuide(false);
  useEffect(() => {
    window.__resetOnboarding = async (
      step: OnboardingRouteStep = "welcome",
    ) => {
      await patchOnboarding({ completed: false, step });
      navigate(pathForOnboarding(step));
      window.location.reload();
    };
    return () => {
      delete window.__resetOnboarding;
    };
  }, []);
  const authHandlers = createAuthHandlers(desktop.authAction);

  const sidebarProps = {
    onSearch: () => setConversationSearchOpen(true),
    desktop,
    pendingSessionTitles: {
      ...submission.pendingSessionTitles,
      ...chatSubmission.pendingSessionTitles,
    },
    width: safeSidebarWidth,
    onCollapse: SIDEBAR_COLLAPSIBLE ? () => setSidebarOpen(false) : undefined,
    onNavigate: closeAfterNavigation,
    openWorkspace: () => {
      setWorkspaceMode("work");
      navigate("/");
    },
    footer: (
      <SidebarFooter onSettings={() => navigate(pathForSettings("general"))}
      />
    ),
    openScheduled: () => {
      setWorkspaceMode("work");
      navigate("/scheduled");
    },
    onMode: (mode: "work" | "chat") => {
      setWorkspaceMode(mode);
      navigate("/");
    },
  };
  const renderSurface = () => {
    const recoveryError = !ready && ((!busy && error) || startupFailure);
    if (recoveryError)
      return <StartupRecovery error={recoveryError} retrying={busy}
        onRetry={() => void (crashed ? desktop.restart() : desktop.refresh())} />;
    if (route.page === "onboarding") {
      return (
        <OnboardingFlow
          desktop={desktop}
          step={route.step}
          startupOnly={initialStartupSplash && !ready}
          goTo={goToOnboarding}
          finishOnboarding={finishOnboarding}
          authHandlers={authHandlers}
        />
      );
    }
    if (!ready)
      return (
        <RouteLoading
          route={route}
          sidebarWidth={safeSidebarWidth}
          showSidebar={route.page === "settings" || sidebarOpen}
        />
      );

    if (route.page === "settings")
      return (
        <SettingsPage
          archivedFocusSessionId={notifications.archivedFocusSessionId}
          desktop={desktop}
          category={route.category}
          width={safeSidebarWidth}
          maxWidth={maxSidebarWidth}
          onCategory={(category) => navigate(pathForSettings(category))}
          onBack={() => navigate("/")}
          onStartFirstTaskGuide={startFirstTaskGuide}
        />
      );

    if (route.page === "scheduled")
      return (
        <div className="workspace-root flex h-screen w-full min-w-0 overflow-hidden bg-background" data-sidebar-collapsible={SIDEBAR_COLLAPSIBLE}>
          <SidebarRail open={sidebarOpen} width={safeSidebarWidth} resizing={sidebarResizing}>
            <Sidebar {...sidebarProps} mode="work" />
            <PanelResizer
              label={t("app.resizeSidebar")}
              width={safeSidebarWidth}
              min={minSidebarWidth}
              max={maxSidebarWidth}
              onResize={setSidebarWidth}
              onDraggingChange={setSidebarResizing}
              testId="sidebar-resizer"
              className="-ml-[6px] z-10 panel-edge-resizer"
            />
          </SidebarRail>
          {SIDEBAR_COLLAPSIBLE && <SidebarDrawerLayer key={route.page} open={sidebarOpen} onClose={() => setSidebarOpen(false)} />}
          <ScheduledTasksPage
            initialDraft={notifications.scheduledDraft}
            onInitialDraftConsumed={notifications.onInitialDraftConsumed}
            initialTaskId={notifications.scheduledFocusTaskId}
            onInitialTaskConsumed={notifications.onInitialTaskConsumed}
            notificationActivation={notifications.scheduledActivation}
            onActivationHandled={notifications.onActivationHandled}
            onVisibleRun={notifications.onVisibleRun}
            onLeaveGuard={notifications.onLeaveGuard}
            desktop={desktop}
            onOpenWorkspace={() => navigate("/")}
            sidebarOpen={sidebarOpen}
            onOpenSidebar={() => setSidebarOpen(true)}
          />
        </div>
      );

    return (
      <div
        className="workspace-root flex h-screen w-full min-w-0 overflow-hidden bg-background" data-sidebar-collapsible={SIDEBAR_COLLAPSIBLE}
        data-testid="workspace-root"
      >
        <SidebarRail open={sidebarOpen} width={safeSidebarWidth} resizing={sidebarResizing} onAnimationComplete={() => window.dispatchEvent(new Event("bosagent:workspace-layout-settled"))}>
          <Sidebar {...sidebarProps} mode={workspaceMode} />
          <PanelResizer
            label={t("app.resizeSidebar")}
            width={safeSidebarWidth}
            min={minSidebarWidth}
            max={maxSidebarWidth}
            onResize={setSidebarWidth}
            onDraggingChange={setSidebarResizing}
            testId="sidebar-resizer"
            className="-ml-[6px] z-10 panel-edge-resizer"
          />
        </SidebarRail>
          {SIDEBAR_COLLAPSIBLE && <SidebarDrawerLayer key={route.page} open={sidebarOpen} onClose={() => setSidebarOpen(false)} />}
        <div className="flex min-w-0 flex-1 flex-col bg-background">
          {workspaceError && (
            <div
              className="z-20 flex flex-wrap items-center justify-between gap-3 border-b border-danger/20 bg-danger-soft px-6 py-3 text-[13px] text-danger-soft-foreground"
              role="alert"
            >
              <CopyableError message={workspaceError} className="flex-1 font-medium" />
              <FailureDiagnosisButton failure={desktop.errorDiagnostic} />
              {error && (
                <button
                  className={`${btn} whitespace-nowrap px-3 py-1.5 text-[11.5px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
                  onClick={() =>
                    void (crashed ? desktop.restart() : desktop.refresh())
                  }
                  disabled={busy}
                >
                  {crashed ? t("app.restartRuntime") : t("app.recheck")}
                </button>
              )}
              <button
                className={`${btn} whitespace-nowrap px-3 py-1.5 text-[11.5px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
                onClick={() => navigate(pathForSettings(error ? "general" : "model"))}
              >
                {t("app.openSettings")}
              </button>
            </div>
          )}
          <WorkspaceModeTransition mode={workspaceMode}>
            {workspaceMode === "chat" ? (
              <ChatPage
                desktop={desktop}
                submission={chatSubmission}
                sendWorkTask={(sessionId, text) =>
                  submission.sendPromptToSession(sessionId, text)
                }
                onDraftScheduledTask={(draft, origin) => {
                  notifications.setScheduledDraft({ draft, origin });
                  setWorkspaceMode("work");
                  navigate("/scheduled");
                }}
                onOpenScheduledTask={(taskId) => {
                  notifications.setScheduledFocusTaskId(taskId);
                  setWorkspaceMode("work");
                  navigate("/scheduled");
                }}
                sidebarOpen={sidebarOpen}
                onToggleSidebar={() => setSidebarOpen(true)}
                configure={() => navigate(pathForSettings("model"))}
              />
            ) : (
              <WorkspacePage
                desktop={desktop}
                externalBrowserReveals={externalBrowserReveals}
                treeVisible={sessionPanel.visible}
                setTreeVisible={sessionPanel.setVisible}
                sidebarOpen={sidebarOpen}
                onToggleSidebar={() => { if (SIDEBAR_COLLAPSIBLE) setSidebarOpen((open) => !open); }}
                narrow={narrow}
                configure={() => navigate(pathForSettings("model"))}
                submission={submission}
                pendingSessionTitle={
                  workspace.current
                    ? submission.pendingSessionTitles[
                        workspace.current.summary.id
                      ]
                    : undefined
                }
              />
            )}
          </WorkspaceModeTransition>
        </div>
        <PendingRequest
          agentStore={desktop.agentStore}
          sessions={desktop.workspace.sessions}
          currentSessionId={workspace.current?.summary.id}
          relatedSessionIds={Object.values(desktop.orchestrations)
            .filter(
              (snapshot) =>
                snapshot.workflow.rootSessionId ===
                workspace.current?.summary.id,
            )
            .flatMap((snapshot) => snapshot.tasks)
            .map((task) => task.sessionId)
            .filter((id): id is string => Boolean(id))}
          agentAction={desktop.agentAction}
          failure={desktop.failure}
        />
      </div>
    );
  };
  const stage = route.page === "onboarding" ? "onboarding" : "workspace";
  return (
    <DoctorProvider desktop={desktop}>
        <MotionConfig reducedMotion="user">
          <WorkspaceModeProvider mode={workspaceMode} ready={modeReady}>
            <AnimatePresence initial={false} mode="wait">
              <StartupStage
                key={stage}
                stage={stage}
                animate={
                  ready &&
                  !(skipStartupWorkspaceEntrance.current && stage === "workspace")
                }
              >
                <PageTransition page={route.page}>
                  {renderSurface()}
                </PageTransition>
              </StartupStage>
            </AnimatePresence>
          </WorkspaceModeProvider>
          <DesktopOverlays
            desktop={desktop}
            desktopRef={desktopRef}
            canEnterApp={canEnterApp}
            searchOpen={conversationSearchOpen}
            onCloseSearch={() => setConversationSearchOpen(false)}
            onOpenSession={(sessionId) => {
              setConversationSearchOpen(false);
              setSidebarOpen(!window.matchMedia(SIDEBAR_COMPACT_QUERY).matches);
              navigate("/");
              void desktop.workspaceAction({ action: "open", sessionId });
            }}
          />
        </MotionConfig>
    </DoctorProvider>
  );
}
