import { createHash } from "node:crypto";

/** Opaque, stable references. The model never sees or supplies native ids. */
function ref(prefix: string, ...parts: (string | number | bigint)[]): string {
  return `${prefix}_${createHash("sha256")
    .update(parts.map((part) => String(part)).join("\u0000"))
    .digest("hex")
    .slice(0, 16)}`;
}

export type AppEntry = {
  appRef: string;
  name: string;
  pid: number | null;
  running: boolean;
  launchPath?: string;
  bundleId?: string;
};
export type WindowEntry = {
  targetRef: string;
  appRef: string | null;
  appName: string;
  pid: number;
  windowId: bigint;
  title: string;
  minimized: boolean;
  onScreen?: boolean;
  onCurrentSpace?: boolean;
};
export type ElementEntry = {
  elementRef: string;
  role: string;
  label: string;
};

export function appRefOf(name: string, launchPath?: string, bundleId?: string): string {
  return ref("app", name.trim().toLowerCase(), launchPath ?? bundleId ?? "");
}
export function windowRefOf(pid: number, windowId: bigint): string {
  return ref("win", pid, windowId);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A process id must stay exact; a rounded handle would address another app. */
export function safePid(value: unknown): number | null {
  const number = finite(value);
  return number !== null && Number.isSafeInteger(number) && number > 0 ? number : null;
}

/**
 * Window handles exceed `Number.MAX_SAFE_INTEGER` on macOS, so the Driver emits
 * them as integers that must not round-trip through `number`. JSON parsing can
 * already have lost precision, so a decimal string is the only lossless form.
 */
export function safeWindowId(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === "string" && /^\d+$/.test(value)) {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The Driver answers with an MCP envelope: `structuredContent` holds the typed
 * payload and `content[].text` may carry a human summary. Only documented
 * envelopes are understood; anything else stays a closed failure.
 */
export function structuredOf(data: Record<string, unknown>): Record<string, unknown> {
  const nested = asRecord(data.structuredContent) ?? asRecord(data.structured_content);
  return nested ?? data;
}

/** `list_apps` → `{apps: AppInfo[]}`. */
export function parseApps(
  data: Record<string, unknown>,
  limit: number,
): { items: AppEntry[]; truncated: boolean } {
  const source = structuredOf(data);
  const rows = list(source.apps);
  const items: AppEntry[] = [];
  for (const row of rows) {
    const item = asRecord(row);
    if (!item) continue;
    const name = text(item.name ?? item.app_name, 200).trim();
    if (!name) continue;
    const launchPath = text(item.launch_path ?? item.launchPath, 4096) || undefined;
    const bundleId = text(item.bundle_id ?? item.bundleId, 200) || undefined;
    items.push({
      appRef: appRefOf(name, launchPath, bundleId),
      name,
      pid: safePid(item.pid),
      running: item.running === true,
      ...(launchPath ? { launchPath } : {}),
      ...(bundleId ? { bundleId } : {}),
    });
    if (items.length >= limit) return { items, truncated: true };
  }
  return { items, truncated: rows.length > items.length };
}

/** `list_windows` → `{windows: WindowInfo[]}`. Only addressable windows pass. */
export function parseWindows(
  data: Record<string, unknown>,
  limit: number,
): { items: WindowEntry[]; truncated: boolean } {
  const source = structuredOf(data);
  const rows = list(source.windows);
  const items: WindowEntry[] = [];
  for (const row of rows) {
    const item = asRecord(row);
    if (!item) continue;
    const pid = safePid(item.pid);
    const windowId = safeWindowId(item.window_id ?? item.windowId);
    if (pid === null || windowId === null) continue;
    const appName = text(item.app_name ?? item.appName, 200).trim();
    items.push({
      targetRef: windowRefOf(pid, windowId),
      // A window app reference names a running process, not a possibly localized name.
      appRef: appName ? ref("app", pid) : null,
      appName,
      pid,
      windowId,
      title: text(item.title, 300),
      minimized: item.minimized === true,
      ...(typeof item.is_on_screen === "boolean" ? { onScreen: item.is_on_screen } : {}),
      ...(typeof item.on_current_space === "boolean" ? { onCurrentSpace: item.on_current_space } : {}),
    });
    if (items.length >= limit) return { items, truncated: true };
  }
  return { items, truncated: rows.length > items.length };
}

export type ParsedObservation = {
  elements: ElementEntry[];
  truncated: boolean;
  snapshotId: string | null;
  /** Present when the Driver bound this frame to an action capture. */
  captureId: string | null;
  width: number | null;
  height: number | null;
  /** The Driver's own frame check; a false frame is never handed to the model. */
  frameValid: boolean;
  degraded: boolean;
  degradedReason: string | null;
  /**
   * The Driver states that the only remaining route is a foreground action,
   * typically because the window has no addressable AX surface (minimized,
   * other Space, app still launching). This is a report, not a mode switch:
   * input still goes out as background unless the user approved otherwise.
   */
  foregroundRecommended: boolean;
};

/**
 * The Driver recounts which delivery routes it refused for this window. Only
 * its own `escalation.recommended` with every listed route refused means the
 * foreground is the one remaining path; anything else is not a recommendation.
 */
function foregroundRecommended(source: Record<string, unknown>): boolean {
  const escalation = asRecord(source.escalation);
  if (!escalation || text(escalation.recommended, 40).toLowerCase() !== "foreground") return false;
  const routes = list(asRecord(source.background_input)?.routes);
  if (!routes.length) return true;
  return routes.every((row) => text(asRecord(row)?.status, 40).toLowerCase() === "refused");
}

/**
 * `get_window_state`. Elements without a token are skipped: an unusable token
 * would only produce a stale click. `screenshot_frame_valid` is the Driver's
 * own proof that the pixels match the window.
 */
export function parseObservation(data: Record<string, unknown>, limit: number): ParsedObservation {
  const source = structuredOf(data);
  const rows = list(source.elements);
  const elements: ElementEntry[] = [];
  for (const row of rows) {
    const item = asRecord(row);
    if (!item) continue;
    const token = text(item.element_token ?? item.elementToken, 160);
    if (!token) continue;
    const role = text(item.role, 80);
    const label = text(item.label ?? item.value ?? item.value_description, 200) || role;
    elements.push({ elementRef: token, role, label });
    if (elements.length >= limit) break;
  }
  const width = safePid(source.screenshot_width ?? source.screenshotWidth);
  const height = safePid(source.screenshot_height ?? source.screenshotHeight);
  return {
    elements,
    truncated: source.truncated === true || rows.length > elements.length,
    snapshotId: text(source.snapshot_id ?? source.snapshotId, 160) || null,
    captureId: text(source.capture_id ?? source.captureId, 160) || null,
    width,
    height,
    // Absent means the Driver made no frame claim; the pixels are then unusable.
    frameValid: (source.screenshot_frame_valid ?? source.screenshotFrameValid) === true,
    degraded: source.degraded === true,
    degradedReason: text(source.degraded_reason ?? source.degradedReason, 300) || null,
    foregroundRecommended: foregroundRecommended(source),
  };
}

/** `get_screen_size` → `{width,height}`. */
export function parseScreenSize(
  data: Record<string, unknown>,
): { width: number; height: number } | null {
  const source = structuredOf(data);
  const width = safePid(source.width);
  const height = safePid(source.height);
  return width && height ? { width, height } : null;
}

/** An `ActionResult` reports the effect, not merely that the call returned. */
export function parseActionEffect(data: Record<string, unknown>): {
  effect: "confirmed" | "partial" | "unverifiable" | "suspected_noop" | "refused";
  errorCode: string | null;
} {
  const source = structuredOf(data);
  const action = asRecord(source.action) ?? source;
  const raw = action.effect ?? source.effect;
  const effect =
    typeof raw === "string"
      ? raw.toLowerCase()
      : typeof raw === "number"
        ? ["confirmed", "partial", "unverifiable", "suspected_noop", "refused"][raw] ?? "unverifiable"
        : "";
  const error = asRecord(action.error) ?? asRecord(source.error);
  const errorCode = text(error?.code, 120) || null;
  if (effect === "refused" || errorCode) {
    return { effect: "refused", errorCode };
  }
  if (effect === "confirmed" || effect === "partial") return { effect, errorCode };
  if (effect === "suspected_noop") return { effect: "suspected_noop", errorCode };
  // `landed_on_target` is the Driver's verdict on whether the input reached the
  // intended window; false or absent is not a confirmed action.
  if (source.landed_on_target === false) return { effect: "suspected_noop", errorCode };
  return { effect: "unverifiable", errorCode };
}
