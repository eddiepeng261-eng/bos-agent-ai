import { setTimeout as sleep } from "node:timers/promises";
import { CUA_LIMITS, type CuaCheckpointResult, type CuaErrorCode, type CuaStep } from "../../shared/cua-computer";
import { CUA_CONDITION_LIMITS, type CuaCondition } from "../../shared/cua-conditions";
import { asRecord, parseActionEffect, structuredOf } from "./cua-catalog";
import { executeCheckpointBatch, type CuaBatchCheckpoint } from "./cua-checkpoint-batch";
import type { DriverReply } from "./cua-driver";
import { CuaDriverFault } from "./cua-driver-errors";
import { mapCuaGesture } from "./cua-gestures";
import { refusedCode } from "./cua-result";

type Batch = Parameters<typeof executeCheckpointBatch>[0] & { checks: CuaBatchCheckpoint[] };
type Guard = Extract<CuaCondition, { label: string }>;

// The read and direct input share Main's window and Driver session. Native
// run_steps can re-find stale tokens or route clicks to an app menu on refusal.
async function waitForExactControl(
  args: Batch, guard: Guard, role: string, batchDeadline: number,
): Promise<{ token: string } | { code: CuaErrorCode }> {
  const waitMs = guard.timeoutMs ?? CUA_CONDITION_LIMITS.waitMs;
  const deadline = Math.min(batchDeadline, performance.now() + waitMs);
  const { target, observation, signal } = args;
  try {
    while (!signal.aborted && args.stillOwner()) {
      // A zero wait still takes one bounded sample. Positive waits cap the
      // poll loop, including the time to obtain a usable read.
      const remaining = Math.ceil((waitMs === 0 ? batchDeadline : deadline) - performance.now());
      if (remaining <= 0) return { code: "TIMEOUT" };
      const readMs = Math.min(remaining, 2_000);
      const reply = await args.driver.invoke("get_window_state", {
        session: observation.driverSession, pid: target.pid, window_id: String(target.windowId),
        tree_format: "elements", include_accessibility_tree: true, include_screenshot: false,
        max_elements: CUA_LIMITS.observationElements, query: guard.label,
        timeout_ms: Math.max(100, readMs),
      }, signal, readMs);
      if (signal.aborted || !args.stillOwner()) break;
      if (waitMs > 0 && performance.now() >= deadline) return { code: "TIMEOUT" };
      const state = structuredOf(reply.data);
      if (state.pid !== target.pid || String(state.window_id) !== String(target.windowId))
        return { code: "TARGET_CLOSED" };
      const reason = typeof state.degraded_reason === "string" ? state.degraded_reason.toLowerCase() : "";
      if (reason.includes("screen_locked")) return { code: "DESKTOP_UNAVAILABLE" };
      // macOS Driver can explicitly decline to attest completeness even for a healthy walk.
      if (args.driver.platformKind?.() === "macos" && state.elements_complete === false &&
          !reply.degraded && state.degraded !== true && !reason && state.truncated !== true && Array.isArray(state.elements))
        return { code: "UNSUPPORTED_OPERATION" };
      const incomplete = reply.degraded || state.degraded === true || !!reason || state.truncated === true ||
        state.elements_complete === false || !Array.isArray(state.elements);
      if (incomplete && waitMs === 0)
        return { code: "STALE_OBSERVATION" };
      const exact = (incomplete ? [] : state.elements as unknown[]).map(asRecord).filter(row => row?.role === role &&
        typeof row.label === "string" && row.label.trim() === guard.label);
      if (exact.length > 1) return { code: "STALE_OBSERVATION" };
      const row = exact[0];
      const token = row?.element_token ?? row?.elementToken;
      const value = typeof row?.value === "string" ? row.value.trim() : undefined;
      if (row && typeof token === "string" && token &&
          (guard.enabled === undefined || row.enabled === guard.enabled) &&
          (guard.selected === undefined || row.selected === guard.selected) &&
          (guard.value === undefined || value === guard.value) &&
          (guard.valueContains === undefined || value?.toLowerCase().includes(guard.valueContains.toLowerCase())))
        return { token };
      const pause = Math.floor(deadline - performance.now());
      if (pause <= 0) return { code: "TIMEOUT" };
      await sleep(Math.min(pause, 250), undefined, { signal });
      if (performance.now() >= deadline) return { code: "TIMEOUT" };
    }
  } catch (error) {
    if (!signal.aborted && args.stillOwner())
      return { code: error instanceof CuaDriverFault ? error.code : "DRIVER_ERROR" };
  }
  return { code: signal.aborted ? "CANCELLED" : "STALE_EPOCH" };
}

export async function executeGuardedSequence(args: Batch): ReturnType<typeof executeCheckpointBatch> {
  const deadline = performance.now() + (args.timeoutMs ?? CUA_CONDITION_LIMITS.batchMs);
  const steps: CuaStep[] = args.plan.map((_, index) => ({ index, status: "not_executed" }));
  const checkpoints: CuaCheckpointResult[] = args.checks.map(check => ({ afterStep: check.afterStep, status: "not_checked" }));
  const interrupted = () => args.signal.aborted ? "CANCELLED" : !args.stillOwner() ? "STALE_EPOCH" : undefined;
  let reply: DriverReply | undefined;
  for (let start = 0; start < args.plan.length;) {
    const error = interrupted();
    if (error) return { steps, checkpoints, error };
    const item = args.plan[start]!;
    let end = start + 1;
    let verifyDispatch = false;

    if (item.deferredTarget) {
      // A failed guard must return a current observation, never the previous batch's.
      reply = undefined;
      const hasCheckpoint = args.checks.some(check => check.afterStep === end);
      const gesture = item.gesture;
      const guard = args.input.gestures[start]?.waitFor;
      if ((gesture.type !== "click" && gesture.type !== "double_click") || !guard || !("label" in guard))
        return { steps, checkpoints, error: "INVALID_REQUEST" };
      const bound = await waitForExactControl(args, guard, item.deferredTarget.role, deadline);
      if ("code" in bound) { steps[start]!.code = bound.code; break; }
      const stop = interrupted();
      if (stop) return { steps, checkpoints, error: stop };
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0) { steps[start]!.code = "TIMEOUT"; break; }
      const call = mapCuaGesture(args.target, { ...args.observation, elements: new Set([bound.token]) },
        { ...gesture, at: { elementRef: bound.token } })!;
      const step = steps[start]!;
      step.status = "unknown";
      try {
        const result = await args.driver.invoke(call.tool, call.args, args.signal, remaining);
        const stopAfterInput = interrupted();
        if (stopAfterInput) {
          await args.cancel().catch(() => undefined);
          return { steps, checkpoints, error: stopAfterInput };
        }
        const effect = parseActionEffect(result.data);
        if (effect.effect === "confirmed") step.status = "confirmed";
        else if (effect.effect === "refused") {
          step.status = "not_executed";
          step.code = refusedCode(effect.errorCode);
        } else {
          step.code = effect.effect === "suspected_noop" ? "ACTIVATION_BLOCKED" : "OUTCOME_UNKNOWN";
          const resultData = structuredOf(result.data);
          const reportedEffect = (asRecord(resultData.action) ?? resultData).effect;
          // A native AX click can acknowledge dispatch without verifying its effect.
          // Only this explicit acknowledgement can proceed to read-only verification.
          verifyDispatch = hasCheckpoint && effect.effect === "unverifiable" &&
            (reportedEffect === "unverifiable" || reportedEffect === 2);
        }
      } catch (error) {
        step.code = error instanceof CuaDriverFault ? error.code : "OUTCOME_UNKNOWN";
        if (error instanceof CuaDriverFault && error.outcome === "not_executed") step.status = "not_executed";
        else {
          const stopAfterInput = interrupted();
          await args.cancel().catch(() => undefined);
          return { steps, checkpoints, error: stopAfterInput ?? "OUTCOME_UNKNOWN" };
        }
      }
      if (step.status !== "confirmed" && !verifyDispatch) break;
      if (!hasCheckpoint) { start = end; continue; }
    } else {
      // Keep contiguous ordinary steps in one native call.
      while (end < args.plan.length && !args.plan[end]!.deferredTarget) end++;
    }

    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) {
      if (steps[start]!.status === "not_executed") steps[start]!.code = "TIMEOUT";
      return { steps, checkpoints, error: "TIMEOUT" };
    }
    const selected = args.checks.filter(check => check.afterStep > start && check.afterStep <= end);
    const batch = await executeCheckpointBatch({
      ...args,
      input: { ...args.input, gestures: args.input.gestures.slice(start, end) },
      checks: selected.map(check => ({ ...check, afterStep: check.afterStep - start })),
      plan: args.plan.slice(start, end), checkOnly: !!item.deferredTarget, timeoutMs: remaining,
    });
    if (!item.deferredTarget) {
      for (const step of batch.steps) steps[start + step.index] = { ...step, index: start + step.index };
    }
    for (const check of batch.checkpoints) {
      const original = checkpoints.find(row => row.afterStep === start + check.afterStep);
      if (original) original.status = check.status;
    }
    reply = batch.reply;
    if (batch.error) return { steps, checkpoints, error: batch.error };
    if (batch.steps.some(step => step.status !== "dispatched") ||
        batch.checkpoints.some(check => check.status !== "verified")) break;
    if (verifyDispatch) steps[start] = { index: start, status: "dispatched" };
    start = end;
  }
  return { steps, checkpoints, reply };
}
