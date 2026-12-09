import { randomUUID } from "node:crypto";
import { CUA_LIMITS, type CuaElementItem, type CuaErrorCode, type CuaResult, type CuaValue, type CuaWindowItem } from "../../shared/cua-computer";
import type { CuaDriverClient, DriverReply } from "./cua-driver";
import { cuaSessionLabel } from "./cua-driver";
import { parseObservation, structuredOf } from "./cua-catalog";
import type { CuaAppDirectory } from "./cua-app-directory";
import type { CuaCapture } from "./cua-capture";
import { batchWindowObservation } from "./cua-batch-observation";
import { CuaObservationHealth, observationValue } from "./cua-observation-health";
import type { DesktopOwner } from "./desktop-host";
import { failure } from "./cua-result";
import { CuaDriverFault, CuaSessionEndedFault } from "./cua-driver-errors";

const CANDIDATE_LIMIT = 3;
const CANDIDATE_ELEMENTS = 96;
const CONTROL_ROLES = new Set([
  "button", "textfield", "textarea", "searchfield", "combobox", "checkbox", "radiobutton",
  "link", "menuitem", "tab", "tabitem", "listitem", "treeitem", "popupbutton",
]);
type WindowList = Extract<CuaValue, { kind: "windows" }>;
type CandidateAccessibility = NonNullable<CuaWindowItem["accessibility"]>;

export type CuaObservationRecord = {
  id: string;
  sessionId: string;
  targetRef: string;
  ownerEpoch: number;
  driverSession: string;
  snapshotId: string | null;
  /** `get_window_state` capture id; pixel actions must bind this exact frame. */
  captureId: string | null;
  width: number;
  height: number;
  capturedAt: string;
  elements: Set<string>;
  elementItems: CuaElementItem[];
  truncated: boolean;
  foregroundRecommended?: boolean;
  query?: string;
};


/** Owns observations, capture identity and recovery health for each ownership segment. */
export class CuaObservations {
  private readonly records = new Map<string, CuaObservationRecord>();
  readonly health = new CuaObservationHealth();
  constructor(private readonly driver: CuaDriverClient, private readonly catalog: CuaAppDirectory,
    private readonly capture: CuaCapture, private readonly stillOwner: (owner: DesktopOwner) => boolean) {}

  get(id: string): CuaObservationRecord | undefined { return this.records.get(id); }
  consume(id: string): void { this.records.delete(id); }
  clear(): void { this.records.clear(); }
  clearFor(sessionId: string, epoch: number | null): void {
    this.health.clear(sessionId);
    for (const [id, record] of this.records)
      if (record.sessionId === sessionId && (epoch === null || record.ownerEpoch === epoch)) this.records.delete(id);
  }

  private async read(owner: DesktopOwner, args: Record<string, unknown>, signal: AbortSignal): Promise<DriverReply> {
    try { return await this.driver.invoke("get_window_state", args, signal); }
    catch (error) {
      if (!(error instanceof CuaSessionEndedFault)) throw error;
      // The native idle lifecycle is shorter than a human approval can take.
      // Only a live Main owner may resume its exact label. This retries a read,
      // never an input, and a second refusal escapes instead of looping.
      const check = () => {
        if (signal.aborted) throw new CuaDriverFault("CANCELLED");
        if (!this.stillOwner(owner)) throw new CuaDriverFault("STALE_EPOCH");
      };
      check();
      await this.driver.invoke("start_session", { session: args.session }, signal);
      check();
      return this.driver.invoke("get_window_state", args, signal);
    }
  }

  async inspectCandidates(owner: DesktopOwner, listed: WindowList, signal: AbortSignal): Promise<WindowList | CuaResult> {
    const visible = (item: CuaWindowItem) => Number(item.onScreen === true && item.onCurrentSpace !== false);
    const candidates = [...listed.items].sort((a, b) => visible(b) - visible(a)).slice(0, CANDIDATE_LIMIT);
    const evidence = new Map<string, CandidateAccessibility>();
    const budget = AbortSignal.any([signal, AbortSignal.timeout(2_400)]);
    for (const { targetRef } of candidates) {
      if (signal.aborted) return failure("CANCELLED");
      if (!this.stillOwner(owner)) return failure("STALE_EPOCH");
      if (budget.aborted) break;
      const deadline = AbortSignal.any([budget, AbortSignal.timeout(800)]);
      evidence.set(targetRef, await this.inspectCandidate(owner, targetRef, deadline));
    }
    if (signal.aborted) return failure("CANCELLED");
    if (!this.stillOwner(owner)) return failure("STALE_EPOCH");
    const items = listed.items.map(item => {
      const accessibility = evidence.get(item.targetRef);
      return accessibility ? { ...item, accessibility } : item;
    });
    const hasControls = (item: CuaWindowItem) => Number(item.accessibility === "controls_found");
    return { ...listed, items: items.sort((a, b) => hasControls(b) - hasControls(a)) };
  }

  private async inspectCandidate(owner: DesktopOwner, targetRef: string, signal: AbortSignal): Promise<CandidateAccessibility> {
    const target = this.catalog.windows.get(targetRef);
    if (!target) return "unresolved";
    const windowId = target.windowId.toString();
    try {
      const reply = await this.read(owner, {
        // Keep these disposable AX reads out of the input snapshot session.
        session: `${cuaSessionLabel(owner.sessionId, owner.runId)}c`,
        pid: target.pid, window_id: windowId, tree_format: "elements",
        include_accessibility_tree: true, include_screenshot: false,
        max_elements: CANDIDATE_ELEMENTS, timeout_ms: 600,
      }, signal);
      const state = structuredOf(reply.data);
      const parsed = parseObservation(reply.data, CANDIDATE_ELEMENTS);
      if (signal.aborted || state.pid !== target.pid || String(state.window_id ?? state.windowId) !== windowId ||
          reply.degraded || parsed.degraded || parsed.degradedReason || parsed.foregroundRecommended || !parsed.elements.length)
        return "unresolved";
      if (parsed.elements.some(element => CONTROL_ROLES.has(element.role.toLowerCase().replace(/^ax|[ _-]/g, ""))))
        return "controls_found";
      return parsed.truncated ? "unresolved" : "no_controls_found";
    } catch (error) {
      if (error instanceof CuaDriverFault && error.code === "DRIVER_DISCONNECTED") throw error;
      return "unresolved";
    }
  }

  async observe(
    owner: DesktopOwner,
    callId: string,
    targetRef: string,
    query: string | undefined,
    signal: AbortSignal,
    batchReply?: DriverReply,
  ): Promise<CuaValue | CuaResult> {
    const target = this.catalog.windows.get(targetRef);
    if (!target) return failure("TARGET_CLOSED");
    const startedAt = new Date().toISOString();
    let reply = batchWindowObservation(batchReply, target) ?? await this.read(
      owner,
      {
        session: cuaSessionLabel(owner.sessionId, owner.runId),
        pid: target.pid,
        window_id: target.windowId.toString(),
        tree_format: "elements",
        include_accessibility_tree: true,
        include_screenshot: true,
        max_elements: CUA_LIMITS.observationElements,
        // Coordinates always come from the same capture the model sees.
        max_image_dimension: CUA_LIMITS.imageEdge,
        timeout_ms: 2_000,
        ...(query ? { query } : {}),
      },
      signal,
    );
    if (signal.aborted) return failure("CANCELLED");
    if (!this.stillOwner(owner)) return failure("STALE_EPOCH");
    const parsed = parseObservation(reply.data, CUA_LIMITS.observationElements);
    // A valid screenshot is also returned on the lock screen. It never grants
    // input authority and must not be used to bypass the Driver's lock refusal.
    if (parsed.degradedReason?.toLowerCase().includes("screen_locked")) {
      this.clearFor(owner.sessionId, owner.epoch); return failure("DESKTOP_UNAVAILABLE");
    }
    if (parsed.foregroundRecommended && !parsed.captureId && parsed.frameValid && reply.image) {
      // Degraded AX reads can return pixels without registering an input frame.
      // Register a fresh window-only PNG read before exposing pixels to the model,
      // not after it has already chosen coordinates; no input is retried here.
      const pixelReply = await this.read(owner, {
        session: cuaSessionLabel(owner.sessionId, owner.runId), pid: target.pid, window_id: target.windowId.toString(),
        include_accessibility_tree: false, include_screenshot: true, display_only: false,
        screenshot_format: "png", max_image_dimension: CUA_LIMITS.imageEdge,
      }, signal);
      if (signal.aborted) return failure("CANCELLED");
      if (!this.stillOwner(owner)) return failure("STALE_EPOCH");
      const state = structuredOf(pixelReply.data);
      if (state.pid !== target.pid || String(state.window_id) !== String(target.windowId)) return failure("TARGET_CLOSED");
      const pixels = parseObservation(pixelReply.data, CUA_LIMITS.observationElements);
      if (pixels.degradedReason?.toLowerCase().includes("screen_locked")) {
        this.clearFor(owner.sessionId, owner.epoch); return failure("DESKTOP_UNAVAILABLE");
      }
      if (!pixels.frameValid || !pixelReply.image) return failure("CAPTURE_FAILED");
      // Keep the original AX limitation, but ground all coordinates and any
      // optional capture reference in the fresh image actually returned.
      Object.assign(parsed, { captureId: pixels.captureId, width: pixels.width, height: pixels.height, frameValid: pixels.frameValid });
      reply = pixelReply;
    }
    // The Driver's own frame check is authoritative: a stale or mismatched
    // frame is never handed to the model, even when bytes were written.
    const image = reply.image && parsed.frameValid ? this.capture.encode(reply.image) : null;
    if (!image && parsed.degraded) {
      // The Driver names the cause; a locked screen needs the user, not a retry.
      const reason = (parsed.degradedReason ?? "").toLowerCase();
      const code: CuaErrorCode = reason.includes("screen_locked")
        ? "DESKTOP_UNAVAILABLE"
        : reason.includes("permission") || reason.includes("capture")
          ? "PERMISSION_DENIED"
          : "CAPTURE_FAILED";
      return failure(code, "not_executed");
    }
    const observationId = randomUUID();
    // Pixel gestures are only meaningful against a valid image; without one,
    // the record has no bounds and coordinate calls are rejected in mapGesture.
    const width = image ? (parsed.width ?? image.width) : 0;
    const height = image ? (parsed.height ?? image.height) : 0;
    this.records.set(observationId, {
      id: observationId,
      sessionId: owner.sessionId,
      targetRef,
      ownerEpoch: owner.epoch,
      driverSession: cuaSessionLabel(owner.sessionId, owner.runId),
      snapshotId: parsed.snapshotId,
      // Without a valid image there is no pixel basis for coordinate input.
      captureId: image ? parsed.captureId : null,
      width,
      height,
      capturedAt: startedAt,
      elements: new Set(parsed.elements.map((item) => item.elementRef)),
      elementItems: parsed.elements,
      truncated: parsed.truncated,
      foregroundRecommended: parsed.foregroundRecommended,
      ...(query ? { query } : {}),
    });
    // One observation per target keeps stale element tokens from staying usable.
    for (const [id, record] of this.records)
      if (id !== observationId && record.targetRef === targetRef && record.ownerEpoch === owner.epoch)
        this.records.delete(id);
    const saved = image ? this.capture.trySave(owner, callId, image) : false;
    return observationValue(targetRef, observationId, parsed, image, saved, width, height, this.health.record(owner, targetRef, parsed));
  }

}
