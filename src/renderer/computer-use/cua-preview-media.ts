import { CUA_STREAM_FIRST_FRAME_TIMEOUT_MS, type CuaPreviewFallbackReason } from "../../shared/cua-ui";

export class CuaPreviewMediaError extends Error {
  constructor(readonly reason: CuaPreviewFallbackReason) { super(reason); }
}

export function cuaCaptureFailure(error: unknown): CuaPreviewFallbackReason {
  if (error instanceof CuaPreviewMediaError) return error.reason;
  const name = error && typeof error === "object" && "name" in error ? error.name : "";
  return name === "NotAllowedError" || name === "SecurityError" ? "permission_denied" : "capture_failed";
}

export function stopCuaMedia(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

/** Renderer-local serialization prevents StrictMode's old request consuming a new grant. */
export function createCuaCaptureQueue() {
  let pending: Promise<unknown> = Promise.resolve();
  return (prepare: () => Promise<void>, capture: () => Promise<MediaStream>, signal: AbortSignal): Promise<MediaStream | null> => {
    const next = pending.then(async () => {
      if (signal.aborted) return null;
      await prepare();
      if (signal.aborted) return null;
      const stream = await capture();
      if (signal.aborted) { stopCuaMedia(stream); return null; }
      return stream;
    });
    pending = next.catch(() => undefined);
    return next;
  };
}

/** Covers preparation, acquisition and playback with one deadline and one owner. */
export function startCuaPreviewMedia(options: {
  video: HTMLVideoElement;
  acquire: (signal: AbortSignal) => Promise<MediaStream | null>;
  onLive: () => void;
  onFailure: (reason: CuaPreviewFallbackReason) => void;
  keepFrame: () => void;
  timeoutMs?: number;
}): () => void {
  const controller = new AbortController();
  let media: MediaStream | null = null;
  let stage: "capture" | "first-frame" = "capture";
  const disposers: Array<() => void> = [];
  const stop = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    clearTimeout(timer);
    options.keepFrame();
    for (const dispose of disposers.splice(0)) dispose();
    stopCuaMedia(media);
    options.video.pause();
    options.video.srcObject = null;
  };
  const fail = (reason: CuaPreviewFallbackReason) => {
    if (controller.signal.aborted) return;
    stop(); options.onFailure(reason);
  };
  const timer = setTimeout(() => fail(stage === "first-frame" ? "no_first_frame" : "capture_failed"), options.timeoutMs ?? CUA_STREAM_FIRST_FRAME_TIMEOUT_MS);
  void (async () => {
    try {
      const stream = await options.acquire(controller.signal);
      if (!stream) return;
      if (controller.signal.aborted) { stopCuaMedia(stream); return; }
      media = stream;
      const track = media.getVideoTracks()[0];
      if (!track || track.readyState === "ended") { fail("track_ended"); return; }
      const ended = () => fail("track_ended");
      track.addEventListener("ended", ended, { once: true });
      disposers.push(() => track.removeEventListener("ended", ended));
      stage = "first-frame";
      const video = options.video;
      const firstFrame = new Promise<void>(resolve => {
        const ready = () => { if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) resolve(); };
        video.addEventListener("loadeddata", ready);
        disposers.push(() => video.removeEventListener("loadeddata", ready));
        ready();
      });
      video.srcObject = media;
      await Promise.all([video.play(), firstFrame]);
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      options.onLive();
    } catch (error) { fail(cuaCaptureFailure(error)); }
  })();
  return stop;
}
