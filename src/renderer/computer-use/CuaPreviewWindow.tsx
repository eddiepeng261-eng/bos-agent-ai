import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { CuaPreviewState } from "../../shared/cua-computer";
import type { AgentStateView } from "../../shared/agent";
import type { ComputerUseUiCommand, ComputerUseUiResult } from "../../shared/computer-use";
import { CubeIcon } from "../ui/CubeIcon";
import { desktopApi } from "../desktop-api";
import { useCuaPreviewStream } from "./useCuaPreviewStream";
import { cuaActivity } from "./cua-activity";
import { navigate } from "../router";
import {
  CUA_PREVIEW_INSET,
  clampToBounds,
  dragTo,
  type Point,
} from "./cua-preview-position";

const FRAME_INTERVAL_MS = 800;

function viewerId(): string {
  return crypto.randomUUID();
}

type KeptFrame = { previewId: string | null; data: string; capturedAt: string };

/**
 * A kept still may only be shown for the exact entry it was captured from.
 * Switching targets or sessions never renders the previous window's pixels
 * under a new label.
 */
export function visiblePreviewFrame(
  previewId: string | null,
  frame: { data: string; capturedAt: string } | null,
  kept: KeptFrame | null,
): KeptFrame | null {
  if (frame) return { previewId, data: frame.data, capturedAt: frame.capturedAt };
  return kept && kept.previewId === previewId ? kept : null;
}

/**
 * Snapshot refresh reads only while the window is shown. Main stays
 * single-flight, so a slow frame never queues a second capture. The key is the
 * resource identity (`sessionId`, runId, previewId, ownerEpoch, targetRef), so
 * a replaced callback or a new frame revision cannot invalidate live pixels.
 */
function previewFrameQueryOptions(
  sessionId: string | null,
  preview: Readonly<CuaPreviewState> | null,
) {
  return queryOptions({
    queryKey: [
      "cua-preview-frame",
      sessionId ?? "",
      preview?.id ?? "",
      preview?.runId ?? "",
      preview?.ownerEpoch ?? 0,
      preview?.targetRef ?? "",
    ] as const,
    queryFn: async ({
      queryKey: [, session, id, , epoch],
      signal,
    }): Promise<{ data: string; capturedAt: string } | null> => {
      if (!session || !id) return null;
      // The bridge is read per call, so no callback identity enters the key.
      const result = await desktopApi().computerUse({
        action: "cuaPreviewFrame",
        sessionId: session,
        previewId: id,
        ownerEpoch: epoch,
      });
      signal.throwIfAborted();
      const frame = result.kind === "cuaPreviewFrame" ? result.frame : null;
      return frame ? { data: frame.data, capturedAt: frame.capturedAt } : null;
    },
    networkMode: "always",
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    // No placeholder from a different key: a new target starts with no pixels.
  });
}

/**
 * Floating read-only preview of the window the agent owns, shown in the corner
 * of the conversation. No input, no artifact writes, no model context: closing
 * stops collection but not the agent. It never moves or collapses the details
 * panel, and it is not a tab, so it cannot steal the panel's selection.
 *
 * The title strip is the drag handle. A drag stays inside the conversation
 * stage, so the card can never be thrown somewhere it cannot be grabbed again.
 */
export function CuaPreviewWindow({
  sessionId,
  preview,
  visible,
  onCommand,
  onClose,
  agent,
  onDockedChange,
}: {
  sessionId: string | null;
  preview: Readonly<CuaPreviewState> | null;
  visible: boolean;
  onCommand?: (command: ComputerUseUiCommand) => Promise<ComputerUseUiResult>;
  onClose?: () => void;
  agent?: AgentStateView;
  /** The docked corner is shared with the file-changes card. */
  onDockedChange?: (docked: boolean) => void;
}) {
  const { t } = useTranslation();
  const viewer = useMemo(viewerId, []);
  const [detached, setDetached] = useState(false);
  const [attached, setAttached] = useState<string | null>(null);
  const attachedRef = useRef<string | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  /** null means "docked at the top-right corner", which survives resizing. */
  const [position, setPosition] = useState<Point | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ origin: Point; start: Point } | null>(null);
  // Report docked changes so the parent can yield the shared top-right corner;
  // unmount releases it.
  const onDockedChangeRef = useRef(onDockedChange);
  onDockedChangeRef.current = onDockedChange;
  const docked = position === null;
  useEffect(() => {
    const report = onDockedChangeRef.current;
    if (!report) return;
    report(docked);
    return () => report(false);
  }, [docked]);
  const previewId = preview?.id ?? null;
  const live = visible && !detached && !!sessionId && !!preview;
  const running = preview?.status === "running";
  // A media grant is refused until Main knows this exact viewer is subscribed.
  const stream = useCuaPreviewStream({
    sessionId,
    preview,
    live,
    ready: attached === previewId,
    onCommand,
  });

  // One viewer per mount; a hidden window detaches so nothing is captured.
  useEffect(() => {
    if (!sessionId || !previewId || !visible || detached) return;
    if (attachedRef.current === previewId) return;
    attachedRef.current = previewId;
    let active = true;
    void Promise.resolve(
      onCommand?.({ action: "attachCuaPreview", sessionId, previewId, viewerId: viewer }),
    )
      .catch(() => undefined)
      .then(() => {
        if (active) setAttached(previewId);
      });
    return () => {
      active = false;
      if (attachedRef.current !== previewId) return;
      attachedRef.current = null;
      setAttached((current) => (current === previewId ? null : current));
      void onCommand?.({ action: "detachCuaPreview", sessionId, previewId, viewerId: viewer });
    };
  }, [detached, onCommand, previewId, sessionId, viewer, visible]);

  const query = useQuery({
    ...previewFrameQueryOptions(sessionId, preview),
    enabled: live && running && preview?.transport === "snapshot",
    // A healthy native stream has no snapshot timer at all.
    refetchInterval:
      live && running && preview?.transport === "snapshot" ? FRAME_INTERVAL_MS : false,
  });

  const frame = query.data ?? null;
  const [kept, setKept] = useState<KeptFrame | null>(null);
  useEffect(() => {
    if (frame) setKept({ previewId, data: frame.data, capturedAt: frame.capturedAt });
  }, [frame, previewId]);
  // A kept still belongs to its entry; it is labelled as not live and is never
  // reused for a different target or session.
  const shownFrame = visiblePreviewFrame(previewId, frame, kept);
  const shown = shownFrame?.data ?? null;
  const statusKey =
    preview?.status === "finished"
      ? "previewFinished"
      : !live && running
        ? "previewPaused"
      : preview?.status === "error"
        ? "previewPaused"
        : preview?.status === "paused"
          ? "previewPaused"
          : preview?.transport === "native-stream"
            ? stream.phase === "live"
              ? "previewLive"
              : "previewWaiting"
            : "previewSnapshot";
  // A finished or errored entry will never produce the frame it is waiting for.
  const ended = preview?.status === "finished" || preview?.status === "error";
  const activity = cuaActivity(preview, agent);
  // An ended run says nothing: the check mark is the whole statement.
  const placeholder = ended
    ? null
    : !preview
      ? t("computerUse.previewEmpty")
      : t("computerUse.previewWaiting");
  // Keep a dragged card inside the stage when the panel or window shrinks.
  const placed = (() => {
    if (!position) return null;
    const card = cardRef.current;
    const stage = stageOf(card);
    if (!card || !stage) return position;
    return clampToBounds(
      position,
      { width: card.offsetWidth, height: card.offsetHeight },
      { width: stage.clientWidth, height: stage.clientHeight },
    );
  })();

  return (
    <section
      ref={cardRef}
      className={`cua-preview-window absolute z-30 flex w-[340px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border border-border bg-overlay text-overlay-foreground shadow-overlay ${
        placed ? "" : "right-3 top-3"
      }`}
      style={
        placed
          ? { left: placed.x, top: placed.y, right: "auto" }
          : undefined
      }
      data-testid="cua-preview-window"
      data-state={preview?.status ?? "empty"}
      data-stale={shown && !frame ? "true" : undefined}
      aria-label={preview?.label || t("computerUse.previewWindowTitle")}
      onPointerDown={(event) => {
        // Only the title strip drags; the picture stays read-only.
        if (event.button !== 0) return;
        if (!(event.target as HTMLElement).closest("[data-cua-drag-handle]")) return;
        if ((event.target as HTMLElement).closest("[data-cua-no-drag]")) return;
        const card = cardRef.current;
        const stage = stageOf(card);
        if (!card || !stage) return;
        const rect = card.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        drag.current = {
          origin: { x: rect.left - stageRect.left, y: rect.top - stageRect.top },
          start: { x: event.clientX, y: event.clientY },
        };
        setDragging(true);
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        const card = cardRef.current;
        const stage = stageOf(card);
        if (!state || !card || !stage) return;
        setPosition(
          dragTo(
            state.origin,
            { x: event.clientX - state.start.x, y: event.clientY - state.start.y },
            { width: card.offsetWidth, height: card.offsetHeight },
            { width: stage.clientWidth, height: stage.clientHeight },
          ),
        );
      }}
      onPointerUp={(event) => {
        if (!drag.current) return;
        drag.current = null;
        setDragging(false);
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // The pointer capture was already released with the gesture.
        }
      }}
      onPointerCancel={() => {
        drag.current = null;
        setDragging(false);
      }}
    >
      <header
        data-cua-drag-handle
        className={`flex h-6 shrink-0 touch-none select-none items-center gap-1.5 pl-2.5 pr-1 ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
        title={t("computerUse.previewDragHint")}
      >
        <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium leading-none text-foreground">
          {preview?.label || t("computerUse.previewWindowTitle")}
        </span>
        {/* Only the window name and the close control are visible. The state
            still reaches assistive tech without occupying the title strip. */}
        <span className="sr-only" role="status" data-testid="cua-preview-activity">
          {activity
            ? t(`computerUse.activity.${activity}`)
            : preview
              ? t(`computerUse.${statusKey}`)
              : t("computerUse.previewEmpty")}
        </span>
        {onClose && (
          <button
            type="button"
            data-cua-no-drag
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted transition enabled:cursor-pointer enabled:hover:bg-hover enabled:hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
            data-testid="cua-preview-close"
            aria-label={t("computerUse.previewClose")}
            title={t("computerUse.previewClose")}
            onClick={() => {
              setDetached(true);
              onClose();
            }}
          >
            <X size={13} aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-[light-dark(#f5f5f5,var(--bg-surface))]">
        <canvas
          ref={stream.canvasRef}
          className="absolute inset-0 h-full w-full object-contain"
          data-testid="cua-preview-last-frame"
          hidden={!stream.hasStill || !!shown || (stream.native && stream.phase === "live")}
        />
        {stream.native && stream.phase !== "failed" ? (
          <>
            <video
              ref={stream.videoRef}
              className="absolute inset-0 h-full w-full object-contain"
              data-testid="cua-preview-stream"
              data-live={stream.phase === "live" ? "true" : undefined}
              autoPlay
              muted
              playsInline
            />
            {stream.phase !== "live" && placeholder && (
              <p
                className="absolute inset-0 grid place-items-center px-4 text-center text-[11.5px] text-muted"
                data-testid="cua-preview-empty"
              >
                {placeholder}
              </p>
            )}
          </>
        ) : shown ? (
          <img
            className="absolute inset-0 h-full w-full object-contain"
            data-testid="cua-preview-frame"
            src={`data:image/png;base64,${shown}`}
            alt={preview?.label ?? ""}
            draggable={false}
          />
        ) : !stream.hasStill && placeholder ? (
          <p
            className="absolute inset-0 grid place-items-center px-4 text-center text-[11.5px] text-muted"
            data-testid="cua-preview-empty"
          >
            {placeholder}
          </p>
        ) : null}
        {ended && (
          <div className="absolute inset-0 grid place-items-center bg-black/10" data-testid="cua-preview-done" aria-hidden="true">
            <span className="flex h-[52px] w-[52px] items-center justify-center rounded-full bg-[light-dark(rgb(255_255_255/0.82),rgb(0_0_0/0.55))] text-status-success shadow-overlay">
              <CubeIcon name="check" size={26} />
            </span>
          </div>
        )}
      </div>
      {running && preview?.errorCode === "permission_denied" && (
        <button type="button" className="px-3 py-2 text-left text-xs text-link"
          onClick={() => navigate("/settings/computer-use")}>
          {t("computerUse.previewPermissionAction")}
        </button>
      )}
      <span className="sr-only" data-testid="cua-preview-status">
        {preview ? t(`computerUse.${statusKey}`) : t("computerUse.previewEmpty")}
      </span>
      <span className="sr-only" data-testid="cua-preview-hint">
        {t("computerUse.previewStopHint")}
      </span>
    </section>
  );
}

/** The conversation stage this card is positioned inside. */
function stageOf(card: HTMLElement | null): HTMLElement | null {
  return (card?.offsetParent as HTMLElement | null) ?? null;
}

export { CUA_PREVIEW_INSET };
