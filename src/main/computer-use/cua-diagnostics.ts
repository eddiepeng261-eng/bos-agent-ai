import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomUUID } from "node:crypto";
import type { DesktopLogSink } from "../desktop-log";
import { diagnosticsRunReference, diagnosticsSessionReference } from "../diagnostics/omp-adapter";
import { CUA_LIMITS } from "../../shared/cua-computer";
import { parseActionEffect } from "./cua-catalog";
import { parseJson, spawnOnce } from "./cua-driver-io";
import { isEndedSessionRefusal } from "./cua-driver-errors";

import type { CuaBatchReason, CuaBatchCounts } from "./cua-checkpoint-batch";

type Scope = { operationRef: string; sessionRef: string; runRef: string; generation: number };
type Request = { sessionId: string; runId: string; generation: number };
type Run = typeof spawnOnce;
const causes = ["screenshot_context_missing", "window_never_read", "px_frame_mismatch", "px_capture_unavailable", "capture_expired", "stale_capture", "ax_window_unresolved", "ax_app_launching", "screen_locked", "background_unavailable", "foreground_unavailable", "bring_to_front_exact_window_unverified", "bring_to_front_process_unverified", "window_id_not_found", "window_owner_pid_mismatch", "permission_denied", "timeout"] as const;
const obj = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Metadata only: never pass raw Driver output, input, screenshot or window text to the sink. */
export class CuaDiagnostics {
  private readonly scope = new AsyncLocalStorage<Scope>();
  private readonly instance = randomUUID();
  private generation = 0;
  constructor(private readonly log: Pick<DesktopLogSink, "record">) {}

  within<T>(request: Request, action: () => T): T {
    return this.scope.run({ operationRef: randomUUID(), sessionRef: diagnosticsSessionReference(request.sessionId),
      runRef: diagnosticsRunReference(request.runId), generation: request.generation }, action);
  }

  withOwner<T>(request: Request, action: () => T): T {
    return this.scope.getStore() ? action() : this.within(request, action);
  }

  async connect(action: () => Promise<void>): Promise<void> {
    this.event("connect", "started");
    try { await action(); this.event("connect", "succeeded"); }
    catch (error) { this.event("connect", "failed"); throw error; }
  }

  event(phase: string, outcome: string): void {
    try { this.log.record("computer.cua.lifecycle", { ...this.scope.getStore(), instanceRef: this.instance, driverGeneration: this.generation, phase, outcome }); }
    catch { /* Diagnostics never affect desktop control. */ }
  }

  batch(reason: CuaBatchReason, counts: CuaBatchCounts): void {
    try { this.log.record("computer.cua.batch", { ...this.scope.getStore(), instanceRef: this.instance,
      driverGeneration: this.generation, reason, ...counts }); } catch { /* Best effort. */ }
  }

  wrap(run: Run = spawnOnce): Run {
    return async (bin, argv, input, timeout, signal) => {
      const start = Date.now();
      const operation = argv[0] === "call" ? argv[1] ?? "unknown" : argv[0] ?? "unknown";
      try {
        const result = await run(bin, argv, input, timeout, signal);
        try { this.record(operation, input, result, Date.now() - start); } catch { /* Preserve the Driver result. */ }
        if (argv[0] === "stop" && result.code === 0) this.generation++;
        return result;
      } catch (error) {
        const killed = (error as { killed?: boolean })?.killed === true;
        const code = (error as { code?: unknown })?.code;
        const reason = typeof code === "string" && ["ECONNREFUSED", "ENOENT", "ETIMEDOUT", "EACCES", "EPIPE"].includes(code) ? code : "unknown";
        this.safe({ operation, outcome: signal?.aborted ? "cancelled" : killed ? "timeout" : "transport_failed", reason, durationMs: Date.now() - start });
        throw error;
      }
    };
  }

  private record(operation: string, input: string | null, result: { code: number; stdout: string; stderr: string }, durationMs: number): void {
    // Only a bounded, fixed vocabulary is extracted from structured result codes.
    const parsed = result.stdout.length <= 262_144 ? parseJson(result.stdout) : null;
    const data = obj(parsed?.structuredContent ?? parsed?.structured_content ?? parsed);
    let request: Record<string, unknown> = {};
    try { request = obj(input ? JSON.parse(input) : {}); } catch { /* Invalid input is not logged. */ }
    if (operation === "get_window_state" && request.display_only === true && request.include_accessibility_tree === false &&
        result.code === 0 && parsed && data.isError !== true && data.ok !== false && data.success !== false && data.status !== "error" && data.status !== "refused" && !data.error && !data.refusal && data.screenshot_frame_valid === true) return;
    const error = obj(data.error); const refusal = obj(data.refusal);
    const nativeSteps = operation === "run_steps" && Array.isArray(data.steps) && data.steps.length <= CUA_LIMITS.sequenceSteps ? data.steps : [];
    const failedRow = obj(nativeSteps.find(row => obj(row).ok === false));
    const content = result.code !== 0 || data.isError === true ? obj(Array.isArray(data.content) ? data.content[0] : {}).text : undefined;
    const rawCode = [error.code, error.message, refusal.code, refusal.reason, data.code, data.reason, data.error, data.degraded_reason, data.truncation_reason, typeof failedRow.code === "string" ? failedRow.code.slice(0, 256) : undefined, typeof failedRow.message === "string" ? failedRow.message.slice(0, 4096) : undefined, typeof content === "string" ? content.slice(0, 4096) : undefined, result.stderr.slice(0, 4096)]
      .filter((item): item is string => typeof item === "string").join(" ").toLowerCase();
    const cause = isEndedSessionRefusal(operation, result.code === 1 ? result.stderr : "", parsed) ? "session_ended" : causes.find(code => rawCode.includes(code)) ?? "unknown";
    const steps = Array.isArray(request.steps) ? request.steps : [];
    const stepCapture = steps.map(step => obj(obj(step).args).capture_id).find(value => typeof value === "string");
    const requestCapture = request.capture_id ?? stepCapture;
    const captureBound = typeof requestCapture === "string";
    const capture = captureBound ? requestCapture : data.capture_id;
    const target = typeof request.pid === "number" && Number.isSafeInteger(request.pid) &&
      (typeof request.window_id === "number" || typeof request.window_id === "string") && /^\d{1,24}$/.test(String(request.window_id))
      ? `${request.pid}:${request.window_id}` : null;
    const ref = (value: string) => createHmac("sha256", this.instance).update(value).digest("hex").slice(0, 20);
    const rawEffect = obj(data.action).effect ?? data.effect;
    const knownEffect = typeof rawEffect === "number" ? Number.isInteger(rawEffect) && rawEffect >= 0 && rawEffect <= 4 :
      typeof rawEffect === "string" && rawEffect.length <= 24 && ["confirmed", "partial", "unverifiable", "suspected_noop", "refused"].includes(rawEffect.toLowerCase());
    const elements = Array.isArray(data.elements) ? data.elements.length : undefined;
    const version = operation === "--version" ? /^cua-driver\s+(\d+\.\d+\.\d+)/i.exec(result.stdout.trim())?.[1] : undefined;
    this.safe({ operation, outcome: result.code === 0 && data.isError !== true && data.ok !== false && data.success !== false && data.status !== "error" && data.status !== "refused" && data.landed_on_target !== false && !data.error && !data.refusal ? "returned" : "failed",
      exitCode: result.code, durationMs, cause, captureBound,
      ...(["click", "double_click", "type_text", "press_key", "scroll", "drag"].includes(operation) && knownEffect ? { effect: parseActionEffect(data).effect } : {}), ...(elements !== undefined ? { elements } : {}),
      ...(version ? { driverVersion: version } : {}),
      ...(operation === "get_window_state" ? { readMode: request.include_accessibility_tree === false ? "pixels" : "accessibility",
        displayOnly: request.display_only === true, actionCaptureAvailable: typeof data.capture_id === "string" } : {}),
      ...(target ? { targetRef: ref(target) } : {}),
      ...(typeof capture === "string" && capture.length <= 256 ? { captureRef: ref(capture) } : {}),
      ...(typeof data.truncated === "boolean" ? { truncated: data.truncated } : {}),
      ...(typeof data.degraded === "boolean" ? { degraded: data.degraded } : {}),
      ...(typeof data.elements_complete === "boolean" ? { elementsComplete: data.elements_complete } : {}),
      ...(typeof data.screenshot_frame_valid === "boolean" ? { frameValid: data.screenshot_frame_valid } : {}) });
  }

  private safe(fields: Record<string, string | number | boolean>): void {
    try { this.log.record("computer.cua.driver", { ...this.scope.getStore(), instanceRef: this.instance, driverGeneration: this.generation, ...fields }); }
    catch { /* Diagnostics never affect desktop control. */ }
  }
}
