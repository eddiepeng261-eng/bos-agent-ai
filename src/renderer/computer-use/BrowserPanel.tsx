import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  RotateCw,
  Square,
} from "lucide-react";
import { btn, btnIcon, btnPrimary } from "../ui";
import type { ComputerUseBrowserProjection as ComputerUseSnapshot } from "../../shared/computer-use";
import type { ComputerUseUiCommand, ComputerUseUiResult } from "../../shared/computer-use";
import type { ComputerControlPhase } from "../../shared/computer-use";
import type { SessionView } from "../../shared/workspace";

// React Aria modals omit aria-modal, so include the HeroUI backdrops.
const modalSelector = [
  "dialog[open]",
  ':is([role="dialog"], [role="alertdialog"])[aria-modal="true"]',
  '[data-slot="modal-backdrop"]',
  '[data-slot="alert-dialog-backdrop"]',
  '[data-slot="drawer-backdrop"]',
].join(", ");

function desktopPhaseKey(phase: ComputerControlPhase) {
  switch (phase) {
    case "observing":
      return "computerUse.phaseObserving" as const;
    case "acting":
      return "computerUse.phaseActing" as const;
    case "user_control":
      return "computerUse.phaseUserControl" as const;
    case "waiting_resource":
      return "computerUse.phaseWaitingResource" as const;
    case "waiting_user":
      return "computerUse.phaseWaitingUser" as const;
    case "waiting_permission":
      return "computerUse.phaseWaitingPermission" as const;
    case "preparing":
      return "computerUse.phasePreparing" as const;
    case "disconnected":
      return "computerUse.phaseDisconnected" as const;
    case "stopping":
      return "computerUse.phaseStopping" as const;
    default:
      return "computerUse.phaseIdle" as const;
  }
}

function DesktopControlRow({
  sessionId,
  snapshot,
  onCommand,
}: {
  sessionId: string;
  snapshot: ComputerUseSnapshot;
  onCommand: (command: ComputerUseUiCommand) => Promise<ComputerUseUiResult>;
}) {
  const { t } = useTranslation();
  const desktop = snapshot.desktop;
  const takenOver = desktop.phase === "user_control";
  if (desktop.phase === "idle") return null;
  if (
    desktop.phase === "preparing" &&
    !desktop.appName &&
    !desktop.error &&
    !desktop.waitingReason &&
    !desktop.actionResult
  )
    return null;
  const controllable =
    desktop.phase === "observing" ||
    desktop.phase === "acting" ||
    desktop.phase === "waiting_resource" ||
    desktop.phase === "waiting_permission";
  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 py-1"
      data-testid="computer-desktop-status"
    >
      {takenOver ? (
        <button
          type="button"
          className={`${btnPrimary} px-2 py-1 text-[11px] enabled:cursor-pointer`}
          onClick={() => void onCommand({ action: "desktopResume", sessionId }).catch(() => {})}
        >
          {t("computerUse.resume")}
        </button>
      ) : (
        <button
          type="button"
          className={`${btn} px-2 py-1 text-[11px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
          disabled={!controllable}
          onClick={() => void onCommand({ action: "desktopTakeover", sessionId }).catch(() => {})}
        >
          {t("computerUse.takeover")}
        </button>
      )}
      <span className="min-w-0 flex-1 truncate text-[11px] text-muted">
        {desktop.appName
          ? `${t("computerUse.controlling", { app: desktop.appName })} · ${t(desktopPhaseKey(desktop.phase))}`
          : `${t(desktopPhaseKey(desktop.phase))} · ${t("computerUse.noDesktopTarget")}`}
        {desktop.actionResult === "unknown"
          ? ` · ${t("computerUse.actionUnconfirmed")}`
          : ""}
        {desktop.waitingReason ? ` · ${desktop.waitingReason}` : ""}
        {desktop.error ? ` · ${desktop.error}` : ""}
      </span>
    </div>
  );
}

export function BrowserPanel({
  session,
  snapshot,
  overlay,
  visible,
  onCommand,
}: {
  session: SessionView | null;
  snapshot: ComputerUseSnapshot;
  overlay: boolean;
  visible: boolean;
  busy?: boolean;
  onCommand: (command: ComputerUseUiCommand) => Promise<ComputerUseUiResult>;
}) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement>(null);
  const [preview, setDesktopPreview] = useState<{ sessionId: string; token: string; dataUrl: string } | null>(null);
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const [urlDraft, setUrlDraft] = useState<{ targetId: string | null; value: string } | null>(null);
  const url = urlDraft && urlDraft.targetId === snapshot.activeTargetId
    ? urlDraft.value
    : snapshot.url === "about:blank" ? "" : snapshot.url;
  const previewToken = snapshot.desktop.previewToken;
  const previewSessionId = session?.summary.id ?? null;
  const desktopPreview = preview?.sessionId === previewSessionId && preview.token === previewToken ? preview.dataUrl : null;
  useEffect(() => {
    if (!visible || !previewSessionId || !previewToken) {
      setDesktopPreview(null);
      return;
    }
    let cancelled = false;
    void onCommandRef
      .current({ action: "desktopPreview", sessionId: previewSessionId })
      .then((result) => {
        if (cancelled) return;
        setDesktopPreview(result.kind === "artifact" ? { sessionId: previewSessionId, token: previewToken, dataUrl: result.preview.dataUrl } : null);
      })
      .catch(() => {
        if (!cancelled) setDesktopPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [previewSessionId, previewToken, visible]);
  const sessionId = session?.summary.id ?? null;
  useLayoutEffect(() => () => {
    if (sessionId)
      void onCommandRef.current({
        action: "layout", sessionId, visible: false, overlay: false, bounds: null,
      }).catch(() => {});
  }, [sessionId]);
  useLayoutEffect(() => {
    const node = hostRef.current;
    if (!sessionId || !node) return;
    const { body } = node.ownerDocument;
    const readModal = () => visible && !overlay &&
      Array.from(body.querySelectorAll(modalSelector)).some((modal) =>
        // The narrow inspector is itself a modal and owns this browser host.
        !modal.contains(node) && modal.checkVisibility({ visibilityProperty: true }),
      );
    let modalOpen = readModal();
    const send = () => {
      const rect = node.getBoundingClientRect();
      void onCommandRef.current({
        action: "layout",
        sessionId,
        visible,
        overlay: overlay || modalOpen,
        bounds:
          visible && rect.width >= 40 && rect.height >= 40
            ? {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
              }
            : null,
      }).catch(() => {});
    };
    send();
    // Portal dialogs are outside the panel. Yield the native view while any is open.
    const modalObserver = visible && !overlay ? new MutationObserver(() => {
      const open = readModal();
      if (open === modalOpen) return;
      modalOpen = open;
      send();
    }) : null;
    modalObserver?.observe(body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open", "role", "aria-modal", "hidden", "data-slot"],
    });
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(send, 50);
    });
    observer.observe(node);
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(send, 50);
    };
    // A sibling sidebar can move this host without changing its size.
    const onLayoutSettled = () => onResize();
    window.addEventListener("resize", onResize);
    window.addEventListener(
      "bosagent:workspace-layout-settled",
      onLayoutSettled,
    );
    return () => {
      clearTimeout(resizeTimer);
      modalObserver?.disconnect();
      observer.disconnect();
      window.removeEventListener("resize", onResize);
      window.removeEventListener(
        "bosagent:workspace-layout-settled",
        onLayoutSettled,
      );
    };
  }, [overlay, sessionId, visible]);
  if (!sessionId) {
    return (
      <p className="m-0 px-3 pt-4 text-[12.5px] text-muted">
        {t("computerUse.emptySession")}
      </p>
    );
  }
  const hasPage = !!snapshot.url;
  const chrome = (action: "back" | "forward" | "reload" | "stop") => {
    void onCommand({ action: "chromeAction", sessionId, chrome: action });
  };
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="computer-use-panel"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        <button
          type="button"
          className={`${btnIcon} h-7 w-7 p-0 enabled:cursor-pointer disabled:cursor-not-allowed!`}
          disabled={!snapshot.canGoBack}
          title={t("computerUse.back")}
          aria-label={t("computerUse.back")}
          onClick={() => chrome("back")}
        >
          <ChevronLeft size={14} />
        </button>
        <button
          type="button"
          className={`${btnIcon} h-7 w-7 p-0 enabled:cursor-pointer disabled:cursor-not-allowed!`}
          disabled={!snapshot.canGoForward}
          title={t("computerUse.forward")}
          aria-label={t("computerUse.forward")}
          onClick={() => chrome("forward")}
        >
          <ChevronRight size={14} />
        </button>
        <button
          type="button"
          className={`${btnIcon} h-7 w-7 p-0 enabled:cursor-pointer disabled:cursor-not-allowed!`}
          disabled={!hasPage}
          title={
            snapshot.isLoading
              ? t("computerUse.stopLoading")
              : t("computerUse.reload")
          }
          aria-label={
            snapshot.isLoading
              ? t("computerUse.stopLoading")
              : t("computerUse.reload")
          }
          onClick={() => chrome(snapshot.isLoading ? "stop" : "reload")}
        >
          {snapshot.isLoading ? <Square size={12} /> : <RotateCw size={14} />}
        </button>
        <form
          className="flex min-w-0 flex-1"
          onSubmit={(event) => {
            event.preventDefault();
            const next = url.trim();
            if (!next) return;
            setUrlDraft(null);
            void onCommand({
              action: "navigate",
              sessionId,
              url: next,
            });
          }}
        >
          <input
            className="h-7 min-w-0 flex-1 rounded-full border border-border bg-background px-2.5 text-[12px] outline-none"
            value={url}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder={t("computerUse.urlPlaceholder")}
            aria-label={t("computerUse.urlPlaceholder")}
            onChange={(event) => setUrlDraft({ targetId: snapshot.activeTargetId, value: event.target.value })}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={() => setUrlDraft(null)}
          />
        </form>
        <button
          type="button"
          className={`${btnIcon} h-7 w-7 p-0 enabled:cursor-pointer disabled:cursor-not-allowed!`}
          disabled={!snapshot.url}
          title={t("computerUse.openExternal")}
          aria-label={t("computerUse.openExternal")}
          onClick={() => void onCommand({ action: "openExternal", sessionId })}
        >
          <ExternalLink size={14} />
        </button>
      </div>

      <DesktopControlRow
        sessionId={sessionId}
        snapshot={snapshot}
        onCommand={onCommand}
      />
      <div
        ref={hostRef}
        data-testid="computer-use-host"
        className="relative min-h-0 flex-1 bg-overlay"
      >
        {desktopPreview && !hasPage ? (
          <>
            <img
              alt={snapshot.desktop.appName || t("computerUse.desktopTitle")}
              className="absolute inset-0 h-full w-full object-contain"
              data-testid="computer-desktop-preview"
              src={desktopPreview}
            />
            {snapshot.desktop.previewAt ? (
              <p className="absolute bottom-2 left-2 m-0 rounded bg-overlay px-1.5 py-0.5 text-[11px] text-muted">
                {t("computerUse.previewSampled", {
                  time: snapshot.desktop.previewAt,
                })}
                {snapshot.desktop.appName ? ` · ${snapshot.desktop.appName}` : ""}
              </p>
            ) : null}
          </>
        ) : null}
        {hasPage || desktopPreview ? null : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-6 text-center">
            <p className="m-0 text-[13px] font-semibold text-foreground">
              {t("computerUse.emptyTitle")}
            </p>
            <p className="m-0 max-w-[240px] text-[12px] text-muted">
              {t("computerUse.emptyBody")}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
