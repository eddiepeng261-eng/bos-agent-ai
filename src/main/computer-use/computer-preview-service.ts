import { randomUUID } from "node:crypto";
import type { CuaPreviewState } from "../../shared/cua-computer";
import type { CuaDesktopService } from "./cua-desktop-service";
import { imageSize } from "./artifacts";
import { CuaDriverFault, cuaSessionLabel, type CuaDriverClient } from "./cua-driver";
import type { DesktopControl } from "./desktop-host";

export type PreviewFrame = {
  mimeType: "image/png";
  data: string;
  width: number;
  height: number;
  capturedAt: string;
};

/** Why a `show` produced no preview; the tool reports it instead of guessing. */
export type PreviewShowResult =
  | { ok: true; state: CuaPreviewState }
  | { ok: false; reason: "dismissed" | "unavailable" };

type PendingFrame = {
  promise: Promise<PreviewFrame | null>;
  controller: AbortController;
};

const PREVIEW_EDGE = 960;

/**
 * One preview entry per session. It never takes ownership, never carries input
 * and never enters artifacts, history or the model context.
 */
export class ComputerPreviewService {
  private readonly entries = new Map<string, CuaPreviewState & { targetKind: "window" | "display" }>();
  private readonly viewers = new Map<string, Set<string>>();
  private readonly pending = new Map<string, PendingFrame>();
  /** A dismissed target stays closed for this owner; a new owner may show again. */
  private readonly dismissed = new Map<string, { targetRef: string; ownerEpoch: number }>();
  private revision = 0;
  private disposed = false;

  constructor(
    private readonly options: {
      driver: CuaDriverClient;
      control: DesktopControl;
      desktop: CuaDesktopService;
      publish: (state: CuaPreviewState | null, sessionId: string) => void;
      /** Only a macOS single window with an installed Electron host gets a live stream. */
      nativeStream?: boolean;
      /** Drops the one-time media grant when this entry stops collecting. */
      invalidateStream?: (previewId: string) => void;
    },
  ) {}

  /**
   * The exact native window a live stream may capture. Every identity is
   * re-checked against the live entry, owner and Driver window directory; no
   * renderer-provided window id, pid or title is involved.
   */
  streamTarget(
    sessionId: string,
    previewId: string,
    ownerEpoch: number,
  ): { windowId: bigint } | null {
    const entry = this.entries.get(sessionId);
    if (
      this.disposed ||
      !entry ||
      entry.id !== previewId ||
      entry.ownerEpoch !== ownerEpoch ||
      entry.transport !== "native-stream" ||
      entry.status !== "running" ||
      entry.targetKind !== "window"
    )
      return null;
    if (!(this.viewers.get(previewId)?.size ?? 0)) return null;
    const owner = this.options.control.owner(sessionId);
    if (!owner || owner.epoch !== ownerEpoch) return null;
    const target = this.options.desktop.resolveTarget(entry.targetRef);
    return target ? { windowId: target.windowId } : null;
  }

  /**
   * One-way downgrade. A native stream never retries itself and never widens
   * a failed single window into a whole-display capture; it falls back to the
   * same target's snapshot transport at most once per entry.
   */
  fallback(
    sessionId: string,
    previewId: string,
    ownerEpoch: number,
    reason: string,
  ): boolean {
    const entry = this.entries.get(sessionId);
    if (
      !entry ||
      entry.id !== previewId ||
      entry.ownerEpoch !== ownerEpoch ||
      entry.transport !== "native-stream" ||
      entry.status !== "running"
    )
      return false;
    this.invalidate(previewId);
    entry.transport = "snapshot";
    entry.errorCode = reason;
    entry.revision = ++this.revision;
    this.publish(sessionId);
    return true;
  }

  /** Periodic liveness check; runs only for entries with an active viewer. */
  checkTargets(): void {
    for (const [sessionId, entry] of this.entries) {
      if (entry.transport !== "native-stream" || entry.status !== "running") continue;
      if (!(this.viewers.get(entry.id)?.size ?? 0)) continue;
      const owner = this.options.control.owner(sessionId);
      if (owner?.epoch === entry.ownerEpoch && this.options.desktop.resolveTarget(entry.targetRef))
        continue;
      this.invalidate(entry.id);
      entry.status = "error";
      entry.errorCode = "TARGET_CLOSED";
      entry.revision = ++this.revision;
      this.publish(sessionId);
    }
  }

  state(sessionId: string): CuaPreviewState | null {
    const entry = this.entries.get(sessionId);
    return entry ? { ...entry } : null;
  }

  /** Same owner and target reuse the entry; a new target replaces it. */
  show(
    sessionId: string,
    input: { targetRef: string; targetKind: "window" | "display"; label: string },
  ): PreviewShowResult {
    if (this.disposed) return { ok: false, reason: "unavailable" };
    const owner = this.options.control.owner(sessionId);
    if (!owner) return { ok: false, reason: "unavailable" };
    // The user closed this target inside this ownership: same entry never reopens.
    const dismissed = this.dismissed.get(sessionId);
    if (
      dismissed &&
      dismissed.targetRef === input.targetRef &&
      dismissed.ownerEpoch === owner.epoch
    )
      return { ok: false, reason: "dismissed" };
    const current = this.entries.get(sessionId);
    if (current && current.targetRef === input.targetRef && current.ownerEpoch === owner.epoch) {
      if (current.label === input.label) return { ok: true, state: { ...current } };
      current.label = input.label;
      current.revision = ++this.revision;
      this.publish(sessionId);
      return { ok: true, state: { ...current } };
    }
    if (current) this.invalidate(current.id);
    const entry: CuaPreviewState & { targetKind: "window" | "display" } = {
      id: randomUUID(),
      revision: ++this.revision,
      sessionId,
      runId: owner.runId,
      ownerEpoch: owner.epoch,
      targetRef: input.targetRef,
      targetKind: input.targetKind,
      label: input.label,
      // macOS single windows may use a live native stream. Displays and all
      // other platforms stay on snapshots; the choice belongs to Main alone.
      transport:
        this.options.nativeStream && input.targetKind === "window"
          ? "native-stream"
          : "snapshot",
      status: "running",
    };
    this.entries.set(sessionId, entry);
    this.publish(sessionId);
    return { ok: true, state: { ...entry } };
  }

  finish(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    entry.status = "finished";
    entry.revision = ++this.revision;
    this.invalidate(entry.id);
    this.publish(sessionId);
  }

  attach(sessionId: string, previewId: string, viewerId: string): boolean {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.id !== previewId) return false;
    const viewers = this.viewers.get(previewId) ?? new Set<string>();
    viewers.add(viewerId);
    this.viewers.set(previewId, viewers);
    return true;
  }

  detach(sessionId: string, previewId: string, viewerId: string): boolean {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.id !== previewId) return false;
    const viewers = this.viewers.get(previewId);
    viewers?.delete(viewerId);
    // StrictMode unmounts one viewer while its replacement is already attached.
    // Only the last viewer leaving ends collection; an old cleanup must not
    // abort the frame the new viewer is waiting for.
    if (!viewers?.size) this.invalidate(previewId);
    return true;
  }

  dismiss(sessionId: string, previewId: string): boolean {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.id !== previewId) return false;
    this.dismissed.set(sessionId, {
      targetRef: entry.targetRef,
      ownerEpoch: entry.ownerEpoch,
    });
    this.invalidate(previewId);
    this.viewers.delete(previewId);
    this.entries.delete(sessionId);
    this.publish(sessionId);
    return true;
  }

  /** Visibility-gated single-flight read. Hidden previews capture nothing. */
  frame(sessionId: string, previewId: string, ownerEpoch: number): Promise<PreviewFrame | null> {
    const entry = this.entries.get(sessionId);
    if (
      !entry ||
      entry.id !== previewId ||
      entry.ownerEpoch !== ownerEpoch ||
      entry.status !== "running" ||
      // A healthy native stream does not also ask the Driver for screenshots.
      // The preview session must never contend with an Agent capture.
      entry.transport !== "snapshot" ||
      this.disposed
    )
      return Promise.resolve(null);
    if (!(this.viewers.get(previewId)?.size ?? 0)) return Promise.resolve(null);
    if (this.pending.has(previewId)) return Promise.resolve(null);
    const owner = this.options.control.owner(sessionId);
    if (!owner || owner.epoch !== ownerEpoch) {
      // Ownership moved on: the entry ends with its last frame, not an error.
      entry.status = "finished";
      entry.errorCode = "STALE_EPOCH";
      entry.revision = ++this.revision;
      this.publish(sessionId);
      return Promise.resolve(null);
    }
    const controller = new AbortController();
    // A capture belongs to exactly one entry and one visibility segment. Any
    // finish/detach/dismiss/show aborts it, and a late reply is discarded.
    const current = (): boolean =>
      !controller.signal.aborted &&
      this.pending.get(previewId)?.controller === controller &&
      this.entries.get(sessionId) === entry &&
      entry.status === "running" &&
      (this.viewers.get(previewId)?.size ?? 0) > 0;
    const promise = this.capture(entry, owner.runId, sessionId, controller.signal)
      .then((frame) => {
        if (!frame || !current()) return null;
        entry.capturedAt = frame.capturedAt;
        return frame;
      })
      .catch((error: unknown) => {
        if (!current()) return null;
        const code = error instanceof CuaDriverFault ? error.code : "CAPTURE_FAILED";
        if (code === "TARGET_CLOSED" || code === "PERMISSION_DENIED" || code === "STALE_EPOCH") {
          entry.status = code === "STALE_EPOCH" ? "finished" : "error";
          entry.errorCode = code;
          entry.revision = ++this.revision;
          this.publish(sessionId);
        }
        return null;
      })
      .finally(() => {
        if (this.pending.get(previewId)?.controller === controller)
          this.pending.delete(previewId);
      });
    this.pending.set(previewId, { promise, controller });
    return promise;
  }

  /** Stop collecting for a session without touching its Agent ownership. */
  stopCapture(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry) this.invalidate(entry.id);
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) this.invalidate(entry.id);
    for (const pending of this.pending.values()) pending.controller.abort();
    this.pending.clear();
    this.viewers.clear();
    this.entries.clear();
    this.dismissed.clear();
  }

  /** Ends both transports for an entry: aborts a snapshot read and burns a grant. */
  private invalidate(previewId: string): void {
    this.clearFrames(previewId);
    this.options.invalidateStream?.(previewId);
  }

  private clearFrames(previewId: string): void {
    // Hiding, finishing or replacing an entry must stop the underlying
    // capture, not just forget its promise. A late reply then finds no current
    // entry and cannot resurrect a finished preview.
    const pending = this.pending.get(previewId);
    if (!pending) return;
    this.pending.delete(previewId);
    pending.controller.abort();
  }

  private async capture(
    entry: CuaPreviewState & { targetKind: "window" | "display" },
    runId: string,
    sessionId: string,
    signal: AbortSignal,
  ): Promise<PreviewFrame | null> {
    // A dedicated preview session keeps Agent element tokens and captures valid.
    const session = `${cuaSessionLabel(sessionId, runId)}p`;
    const reply =
      entry.targetKind === "window"
        ? await this.captureWindow(entry.targetRef, session, signal)
        : await this.options.driver.invoke(
            "get_desktop_state",
            { session, max_image_dimension: PREVIEW_EDGE },
            signal,
          );
    // A degraded reply is a failed read, even if bytes were written; showing
    // it would present stale or unproven pixels as a fresh frame.
    if (reply.degraded || !reply.image || reply.image.mimeType !== "image/png") return null;
    const size = imageBounds(Buffer.from(reply.image.base64, "base64"));
    if (!size) return null;
    return {
      mimeType: "image/png",
      data: reply.image.base64,
      width: size.width,
      height: size.height,
      capturedAt: new Date().toISOString(),
    };
  }

  private async captureWindow(targetRef: string, session: string, signal: AbortSignal) {
    const target = this.options.desktop.resolveTarget(targetRef);
    if (!target) throw new CuaDriverFault("TARGET_CLOSED");
    return this.options.driver.invoke(
      "get_window_state",
      {
        session,
        pid: target.pid,
        window_id: target.windowId.toString(),
        include_accessibility_tree: false,
        include_screenshot: true,
        // The Driver's display-only read does not register an action capture
        // or replace the Agent snapshot. Preview pixels can never ground input.
        display_only: true,
        max_elements: 0,
        max_image_dimension: PREVIEW_EDGE,
      },
      signal,
    );
  }

  private publish(sessionId: string): void {
    const state = this.entries.get(sessionId);
    this.options.publish(state ? { ...state } : null, sessionId);
  }
}

function imageBounds(bytes: Buffer): { width: number; height: number } | null {
  // Reuse the artifact store's format check; a frame with no readable bounds
  // is not a usable preview frame.
  try {
    const size = imageSize(bytes, "image/png");
    return size.width > 0 && size.height > 0 ? size : null;
  } catch {
    return null;
  }
}
