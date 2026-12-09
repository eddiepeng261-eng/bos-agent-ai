import type { CuaValue } from "../../shared/cua-computer";
import type { DesktopOwner } from "./desktop-host";
import type { ParsedObservation } from "./cua-catalog";
import type { CuaCapture } from "./cua-capture";

type Status = "window_unresolved" | "app_launching";
type Health = { status?: Status; recoveryRequired?: true; foregroundRecommended?: true };
type Entry = { runId: string; epoch: number; targetRef: string; status: Status; count: number; foreground: boolean };

/** Per-owner, per-target consecutive unresolved observations; released with the owner. */
export class CuaObservationHealth {
  private entries = new Map<string, Entry>();
  private current(owner: DesktopOwner, targetRef: string): Entry | undefined {
    const value = this.entries.get(owner.sessionId);
    return value && value.runId === owner.runId && value.epoch === owner.epoch && value.targetRef === targetRef ? value : undefined;
  }
  blocked(owner: DesktopOwner, targetRef: string): boolean {
    return (this.current(owner, targetRef)?.count ?? 0) >= 2;
  }
  /** The Driver's last statement that only a foreground action can reach this window. */
  foregroundRoute(owner: DesktopOwner, targetRef: string): boolean {
    return this.current(owner, targetRef)?.foreground === true;
  }
  clearTarget(owner: DesktopOwner, targetRef: string): boolean {
    if (!this.current(owner, targetRef)) return false;
    this.entries.delete(owner.sessionId); return true;
  }
  record(owner: DesktopOwner, targetRef: string, parsed: ParsedObservation): Health {
    const reason = (parsed.degradedReason ?? "").toLowerCase();
    const status: Status | undefined = reason.includes("ax_window_unresolved") ? "window_unresolved" : reason.includes("ax_app_launching") ? "app_launching" : undefined;
    if (!status) { this.entries.delete(owner.sessionId); return {}; }
    const old = this.current(owner, targetRef);
    const count = old && old.status === status ? old.count + 1 : 1;
    this.entries.set(owner.sessionId, { runId: owner.runId, epoch: owner.epoch, targetRef, status, count, foreground: parsed.foregroundRecommended });
    return {
      status,
      ...(count >= 2 ? { recoveryRequired: true as const } : {}),
      ...(parsed.foregroundRecommended ? { foregroundRecommended: true as const } : {}),
    };
  }
  clear(sessionId: string): void { this.entries.delete(sessionId); }
}

export function observationValue(targetRef: string, observationId: string, parsed: ParsedObservation,
  image: ReturnType<CuaCapture["encode"]> | null, saved: boolean, width: number, height: number,
  health: Health): CuaValue {
  return { kind: "observation", targetRef, observationId, elements: parsed.elements, truncated: parsed.truncated,
    ...(health.status ? { accessibilityStatus: health.status } : {}),
    ...(health.recoveryRequired ? { recoveryRequired: true } : {}),
    ...(health.foregroundRecommended ? { foregroundRecommended: true } : {}),
    ...(image ? { image: image.image, imageSaved: saved } : {}),
    ...(width ? { width } : {}), ...(height ? { height } : {}) };
}
