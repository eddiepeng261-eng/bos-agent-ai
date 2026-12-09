import { useEffect, useRef, useState, type RefObject } from "react";
import type { CuaPreviewState } from "../../shared/cua-computer";
import type { ComputerUseUiCommand, ComputerUseUiResult } from "../../shared/computer-use";
import {
  CUA_STREAM_MAX_EDGE,
  CUA_STREAM_MAX_FPS,
  type CuaPreviewFallbackReason,
} from "../../shared/cua-ui";

import { createCuaCaptureQueue, CuaPreviewMediaError, startCuaPreviewMedia } from "./cua-preview-media";

const captureQueue = createCuaCaptureQueue();

export type CuaStreamPhase = "idle" | "preparing" | "live" | "failed";

/** The window itself is chosen in Main; Chromium only receives these limits. */
export function cuaStreamMediaConstraints(): DisplayMediaStreamOptions {
  return {
    audio: false,
    video: {
      width: { max: CUA_STREAM_MAX_EDGE },
      height: { max: CUA_STREAM_MAX_EDGE },
      frameRate: { max: CUA_STREAM_MAX_FPS },
    },
  };
}

/** A healthy native stream must never also run the snapshot query. */
export function shouldStartCuaStream(
  preview: Readonly<CuaPreviewState> | null,
  live: boolean,
): boolean {
  return (
    !!preview &&
    live &&
    preview.transport === "native-stream" &&
    preview.status === "running"
  );
}

export function cuaStreamFallbackReason(
  stage: "prepare" | "capture" | "first-frame" | "track",
): CuaPreviewFallbackReason {
  switch (stage) {
    case "prepare":
      return "prepare_failed";
    case "capture":
      return "capture_failed";
    case "first-frame":
      return "no_first_frame";
    case "track":
      return "track_ended";
  }
}

/**
 * Owns the MediaStream locally. Nothing here enters the message store, SDK,
 * artifacts or a React Query cache; unmount stops every track. First frame is
 * proven before the UI claims "live", and any failure is a one-way downgrade.
 */
export function useCuaPreviewStream(options: {
  sessionId: string | null;
  preview: Readonly<CuaPreviewState> | null;
  live: boolean;
  /** Viewer confirmed by Main; the media element mounts first, flow starts after. */
  ready?: boolean;
  onCommand?: (command: ComputerUseUiCommand) => Promise<ComputerUseUiResult>;
}): { videoRef: RefObject<HTMLVideoElement | null>; canvasRef: RefObject<HTMLCanvasElement | null>; hasStill: boolean; capturedAt?: string; phase: CuaStreamPhase; native: boolean } {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [still, setStill] = useState<{ previewId: string; capturedAt: string } | null>(null);
  const [phase, setPhase] = useState<CuaStreamPhase>("idle");
  const command = useRef(options.onCommand);
  command.current = options.onCommand;
  const previewId = options.preview?.id ?? null;
  const ownerEpoch = options.preview?.ownerEpoch ?? 0;
  const native = shouldStartCuaStream(options.preview, options.live);
  const start = native && (options.ready ?? true);

  useEffect(() => {
    const sessionId = options.sessionId;
    if (!start || !sessionId || !previewId) return;
    const video = videoRef.current;
    if (!video) return;
    let disposed = false;
    const send = (payload: ComputerUseUiCommand) => command.current?.(payload) ?? Promise.resolve({ kind: "ok" } as const);
    setPhase("preparing");
    const stop = startCuaPreviewMedia({
      video,
      acquire: signal => captureQueue(async () => {
        const grant = await send({ action: "prepareCuaPreviewStream", sessionId, previewId, ownerEpoch });
        if (grant.kind !== "cuaPreviewStreamGrant" || !grant.granted) throw new CuaPreviewMediaError(grant.kind === "cuaPreviewStreamGrant" ? grant.reason ?? "prepare_failed" : "prepare_failed");
      }, () => {
        if (!navigator.mediaDevices?.getDisplayMedia) throw new CuaPreviewMediaError("capture_failed");
        return navigator.mediaDevices.getDisplayMedia(cuaStreamMediaConstraints());
      }, signal),
      onLive: () => { if (!disposed) setPhase("live"); },
      onFailure: reason => {
        if (disposed) return;
        setPhase("failed");
        void send({ action: "fallbackCuaPreview", sessionId, previewId, ownerEpoch, reason }).catch(() => undefined);
      },
      keepFrame: () => {
        const canvas = canvasRef.current;
        if (!canvas || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
        try {
          canvas.width = video.videoWidth; canvas.height = video.videoHeight;
          const context = canvas.getContext("2d");
          if (!context) return;
          context.drawImage(video, 0, 0);
          setStill({ previewId, capturedAt: new Date().toISOString() });
        } catch { /* unavailable pixels never become a claimed last frame */ }
      },
    });
    return () => { disposed = true; stop(); setPhase("idle"); };
  }, [start, options.sessionId, previewId, ownerEpoch]);

  return { videoRef, canvasRef, hasStill: still?.previewId === previewId, capturedAt: still?.previewId === previewId ? still.capturedAt : undefined, phase: start ? phase : "idle", native };
}
