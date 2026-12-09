import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import type {
  NotificationActivation,
  NotificationPresence,
} from "../../shared/notifications";
import type { ScheduledDraftSeed } from "../../shared/scheduled";
import type { DesktopController } from "../useDesktop";
import { navigate, pathForSettings } from "../router";
import { createNotificationNavigationController } from "./navigation";

/** Own notification navigation and window presence for the Renderer lifetime. */
export function useNotificationNavigation({
  desktop,
  ready,
  canEnterApp,
  page,
  displayedSessionId,
}: {
  desktop: DesktopController;
  ready: boolean;
  canEnterApp: boolean;
  page: NotificationPresence["page"];
  displayedSessionId: string | null;
}) {
  const { t } = useTranslation();
  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;
  const [archivedFocusSessionId, setArchivedFocusSessionId] =
    useState<string>();
  const [scheduledActivation, setScheduledActivation] =
    useState<NotificationActivation | null>(null);
  const [scheduledDraft, setScheduledDraft] =
    useState<ScheduledDraftSeed | null>(null);
  const [scheduledFocusTaskId, setScheduledFocusTaskId] = useState<
    string | null
  >(null);
  const onInitialDraftConsumed = useCallback(
    () => setScheduledDraft(null),
    [],
  );
  const onInitialTaskConsumed = useCallback(
    () => setScheduledFocusTaskId(null),
    [],
  );
  const [visibleScheduledRun, setVisibleScheduledRun] = useState<{
    taskId: string;
    runId: string;
  } | null>(null);
  const [navigationRetry, setNavigationRetry] = useState(0);
  const notificationNavigation = useRef(
    createNotificationNavigationController(),
  );
  const leaveGuard = useRef<(() => Promise<boolean>) | null>(null);
  const scheduledOpen = useRef<{
    id: string;
    resolve: (result: "opened" | "unavailable") => void;
  } | null>(null);

  const activation = useStore(
    desktop.notificationStore,
    (state) => state.pendingActivation,
  );
  useEffect(() => {
    if (scheduledOpen.current && scheduledOpen.current.id !== activation?.id) {
      scheduledOpen.current.resolve("unavailable");
      scheduledOpen.current = null;
    }
    setScheduledActivation((previous) =>
      previous?.id === activation?.id ? previous : null,
    );
    if (!ready || !canEnterApp || !activation) return;
    void notificationNavigation.current
      .handle(activation, {
        canLeave: () => leaveGuard.current?.() ?? Promise.resolve(true),
        openSession: async (id, active) => {
          const current = desktopRef.current;
          const snapshot = await current.workspaceAction({ action: "list" });
          if (snapshot?.archivedSessions.some((session) => session.id === id))
            return "archived";
          if (!snapshot?.sessions.some((session) => session.id === id))
            return "unavailable";
          if (!active()) return "unavailable";
          const opened = await current.workspaceAction({
            action: "open",
            sessionId: id,
          });
          return opened?.current?.summary.id === id ? "opened" : "unavailable";
        },
        showWorkspace: () => navigate("/"),
        openScheduledRun: async (_taskId, _runId, active) => {
          await desktopRef.current.scheduledTaskAction({ action: "list" });
          if (!active()) return "unavailable";
          navigate("/scheduled");
          scheduledOpen.current?.resolve("unavailable");
          setScheduledActivation(activation);
          return new Promise((resolve) => {
            scheduledOpen.current = { id: activation.id, resolve };
          });
        },
        openSettings: () => {
          navigate(pathForSettings("notifications"));
          requestAnimationFrame(() => {
            const section = document.getElementById("notification-settings");
            const advanced = section?.closest("details");
            if (advanced) advanced.open = true;
            section?.focus();
          });
        },
        openArchivedList: (id) => {
          setArchivedFocusSessionId(id);
          navigate(pathForSettings("archived"));
        },
        unavailable: (kind) => {
          if (kind === "session")
            desktopRef.current.failure(
              new Error(t("notifications.unavailableTarget")),
            );
        },
        ack: async (id) => {
          await desktopRef.current.notificationAction({
            action: "ackActivation",
            activationId: id,
          });
          setScheduledActivation((previous) =>
            previous?.id === id ? null : previous,
          );
        },
      })
      .catch(desktopRef.current.failure);
  }, [ready, canEnterApp, activation, navigationRetry, t]);
  useEffect(() => {
    const report = () => {
      void desktopRef.current
        .notificationAction({
          action: "setPresence",
          presence: {
            ready: ready && canEnterApp,
            page: canEnterApp ? page : "onboarding",
            visible: document.visibilityState === "visible",
            sessionId: displayedSessionId,
            scheduledRun: page === "scheduled" ? visibleScheduledRun : null,
          },
        })
        .catch(desktopRef.current.failure);
    };
    report();
    document.addEventListener("visibilitychange", report);
    window.addEventListener("focus", report);
    window.addEventListener("blur", report);
    return () => {
      document.removeEventListener("visibilitychange", report);
      window.removeEventListener("focus", report);
      window.removeEventListener("blur", report);
    };
  }, [ready, canEnterApp, page, displayedSessionId, visibleScheduledRun]);
  useEffect(
    () => () => {
      scheduledOpen.current?.resolve("unavailable");
      void desktopRef.current
        .notificationAction({
          action: "setPresence",
          presence: {
            ready: false,
            page: "workspace",
            visible: false,
            sessionId: null,
            scheduledRun: null,
          },
        })
        .catch(() => {});
    },
    [],
  );
  return {
    archivedFocusSessionId,
    scheduledActivation,
    scheduledDraft,
    setScheduledDraft,
    onInitialDraftConsumed,
    scheduledFocusTaskId,
    setScheduledFocusTaskId,
    onInitialTaskConsumed,
    onVisibleRun: setVisibleScheduledRun,
    onActivationHandled: (id: string, available: boolean) => {
      if (scheduledOpen.current?.id === id) {
        scheduledOpen.current.resolve(available ? "opened" : "unavailable");
        scheduledOpen.current = null;
      }
    },
    onLeaveGuard: (guard: (() => Promise<boolean>) | null) => {
      leaveGuard.current = guard;
      if (!guard) setNavigationRetry((value) => value + 1);
    },
  };
}
