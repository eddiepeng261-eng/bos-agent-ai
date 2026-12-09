import { randomUUID } from "node:crypto";
import { DiagnosticsError } from "../shared/diagnostics";
import type { DesktopLogFields, DesktopLogLevel, DesktopLogSink } from "./desktop-log";
import { UpdateError, updateErrorFields } from "./updates/errors";

type CloseTask = () => unknown | Promise<unknown>;
export interface ShutdownPlan {
  critical: Readonly<Record<string, CloseTask>>;
  diagnostics: Readonly<Record<string, CloseTask>>;
  seal(clean: boolean, signal: AbortSignal): void | Promise<void>;
}
const DIAGNOSTIC_CODES = new Set([
  "invalid", "invalid_cursor", "expired", "corrupt", "unauthorized", "unsupported",
  "capacity", "busy", "writer_unavailable",
]);

/** Main owns one shutdown attempt. Evidence health is never installation safety. */
export class DesktopShutdown {
  private readonly operationId = randomUUID();
  private readonly cleanupTimeoutMs: number;
  private plan?: ShutdownPlan;
  private closing?: Promise<boolean>;
  private finishing?: Promise<void>;

  constructor(private readonly log: DesktopLogSink, options: { cleanupTimeoutMs?: number } = {}) {
    this.cleanupTimeoutMs = options.cleanupTimeoutMs ?? 2000;
  }

  async run(plan: ShutdownPlan, strict = false): Promise<void> {
    if (!this.plan) {
      this.plan = plan;
      this.closing = this.closeTasks(plan.critical, true);
    }
    const clean = await this.closing;
    if (strict && !clean) throw new UpdateError("shutdown_services_failed");
    // The updater calls finish only after its critical shutdown deadline ends.
    if (!strict) await this.finish();
  }

  finish(signal?: AbortSignal): Promise<void> {
    this.finishing ??= this.finishOnce(signal);
    return this.finishing;
  }

  private record(event: string, fields: DesktopLogFields, level: DesktopLogLevel): void {
    try { this.log.record(event, { ...fields, operationId: this.operationId }, level); }
    catch { /* Evidence failure cannot change shutdown results. */ }
  }

  private async closeTasks(tasks: Readonly<Record<string, CloseTask>>, critical: boolean): Promise<boolean> {
    const results = await Promise.all(Object.entries(tasks).map(async ([component, close]) => {
      try {
        const result = await close();
        if (!critical && result && typeof result === "object" && "status" in result && result.status === "partial") {
          const failure = "failure" in result && typeof result.failure === "string" && DIAGNOSTIC_CODES.has(result.failure) ? result.failure : "unknown";
          this.record("desktop.shutdown.service.failed", { component, critical, errorCode: "diagnostics_partial", failure }, "warn");
          return false;
        }
        this.record("desktop.shutdown.service.closed", { component, critical }, "info");
        return true;
      } catch (error) {
        const fields = error instanceof DiagnosticsError ? { errorCode: error.code } : updateErrorFields(error);
        this.record("desktop.shutdown.service.failed", { component, critical, ...fields }, critical ? "error" : "warn");
        return false;
      }
    }));
    return results.every(Boolean);
  }

  private async finishOnce(signal?: AbortSignal): Promise<void> {
    const plan = this.plan;
    if (!plan) return;
    const clean = await this.closing;
    const controller = new AbortController();
    const started = performance.now();
    let resolveAbort!: () => void;
    const interrupted = new Promise<void>((resolve) => { resolveAbort = resolve; });
    const abort = () => {
      if (!controller.signal.aborted) {
        controller.abort();
        this.record("desktop.shutdown.service.failed", { component: "diagnostics", critical: false, errorCode: "cleanup_timeout" }, "warn");
      }
      resolveAbort();
    };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, this.cleanupTimeoutMs);
    const work = (async () => {
      if (controller.signal.aborted) return;
      const evidenceClean = await this.closeTasks(plan.diagnostics, false);
      // A late writer must not turn an already abandoned shutdown into a clean boot.
      if (controller.signal.aborted) return;
      try { await plan.seal(Boolean(clean) && evidenceClean, controller.signal); }
      catch (error) {
        this.record("desktop.shutdown.service.failed", { component: "evidence", critical: false, ...updateErrorFields(error) }, "warn");
      }
      if (controller.signal.aborted) return;
      try {
        const remaining = Math.max(1, this.cleanupTimeoutMs - (performance.now() - started));
        if (!await this.log.flush(remaining))
          this.record("desktop.shutdown.service.failed", { component: "desktop_log", critical: false, errorCode: "flush_incomplete" }, "warn");
      } catch {
        this.record("desktop.shutdown.service.failed", { component: "desktop_log", critical: false, errorCode: "flush_failed" }, "warn");
      }
    })();
    try {
      await Promise.race([work, interrupted]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
}
