import type { CuaCheckpointResult, CuaComputerParams, CuaElementItem, CuaErrorCode, CuaStep } from "../../shared/cua-computer";
import type { CuaDriverClient, DriverReply } from "./cua-driver";
import { CUA_LIMITS } from "../../shared/cua-computer";
import { mapCuaGesture } from "./cua-gestures";
import { parseCuaBatchReport } from "./cua-batch-report";
import { batchWindowObservation } from "./cua-batch-observation";
import { CuaSessionEndedFault } from "./cua-driver-errors";
import { CUA_CONDITION_LIMITS, type CuaBatchCheckpoint, type CuaCondition } from "../../shared/cua-conditions";

export type { CuaBatchCheckpoint } from "../../shared/cua-conditions";
function predicates(check: CuaBatchCheckpoint): CuaCondition[] {
  return "conditions" in check ? check.conditions : [{ text: check.text }];
}
function nativeCondition(condition: CuaCondition, defaultTimeout: number): Record<string, unknown> {
  return {
    ...("text" in condition ? { text: condition.text } : {
      name: condition.label,
      ...(condition.role !== undefined ? { role: condition.role } : {}),
      ...(condition.value !== undefined ? { value: condition.value } : {}),
      ...(condition.valueContains !== undefined ? { value_contains: condition.valueContains } : {}),
      ...(condition.enabled !== undefined ? { enabled: condition.enabled } : {}),
      ...(condition.selected !== undefined ? { selected: condition.selected } : {}),
    }),
    timeout_ms: condition.timeoutMs ?? defaultTimeout,
  };
}

type Gesture = Extract<CuaComputerParams, { action: "act" }>["gesture"];
type Plan = {
  gesture: Gesture;
  semantic?: CuaElementItem;
  useObservedToken?: true;
  // Only prepare's guarded, later named clicks may resolve during the batch.
  deferredTarget?: Pick<CuaElementItem, "role" | "label">;
};
export type CuaBatchReason = "accepted" | "schema" | "total" | "executed" | "index" | "target_missing" |
  "target_mismatch" | "summary" | "checkpoint" | "preflight" | "transport" | "cancelled";
export type CuaBatchCounts = { planned: number; reported: number; executed: number; accepted: number;
  failedStep?: number; failurePhase?: "find" | "wait_for" | "time_budget" | "action" | "expect" | "unknown";
  failureCause?: CuaErrorCode | "CHECKPOINT_FAILED" | "unknown" };

function failurePhase(value: string | undefined): NonNullable<CuaBatchCounts["failurePhase"]> {
  return value === "find" || value === "wait_for" || value === "time_budget" || value === "action" || value === "expect" ? value : "unknown";
}

/** Named, window-bound gestures with declared checkpoints; no token retry or foreground fallback. */
export async function executeCheckpointBatch(args: {
  input: Extract<CuaComputerParams, { action: "act_sequence" }>;
  checks?: CuaBatchCheckpoint[];
  plan: Plan[];
  target: Parameters<typeof mapCuaGesture>[0];
  observation: Parameters<typeof mapCuaGesture>[1];
  driver: CuaDriverClient;
  signal: AbortSignal;
  stillOwner: () => boolean;
  cancel: () => Promise<unknown>;
  timeoutMs?: number;
  checkOnly?: boolean;
  diagnostic?: (reason: CuaBatchReason, counts: CuaBatchCounts) => void;
}): Promise<{ steps: CuaStep[]; checkpoints: CuaCheckpointResult[]; error?: CuaErrorCode; reply?: DriverReply }> {
  const checks = args.checks ?? args.input.checkpoints ?? [];
  const steps: CuaStep[] = args.plan.map((_, index) => ({ index, status: "unknown" }));
  const checkpoints: CuaCheckpointResult[] = checks.map(check => ({ afterStep: check.afterStep, status: "not_checked" }));
  let cancelling: Promise<unknown> | undefined;
  const cancel = () => { cancelling ??= args.cancel().catch(() => undefined); };
  args.signal.addEventListener("abort", cancel, { once: true });
  try {
    if (args.signal.aborted || !args.stillOwner()) return { steps: steps.map(step => ({ ...step, status: "not_executed" })), checkpoints, error: args.signal.aborted ? "CANCELLED" : "STALE_EPOCH" };
    const payload = args.plan.map((item, index) => {
      const expect = checks.filter(check => check.afterStep === index + 1)
        .flatMap(check => predicates(check).map(condition => nativeCondition(condition, CUA_CONDITION_LIMITS.expectMs)));
      if (args.checkOnly) return { expect };
      const call = mapCuaGesture(args.target, args.observation, item.gesture)!;
      const { element_token, ...params } = call.args;
      const { semantic } = item;
      const selector = semantic ? { role: semantic.role, name: semantic.label } :
        element_token !== undefined ? { element_token } : {};
      const step = item.useObservedToken ? undefined : args.input.gestures[index];
      const wait = step?.waitFor ? nativeCondition(step.waitFor, CUA_CONDITION_LIMITS.waitMs) :
        step?.waitForText ? nativeCondition({ text: step.waitForText }, CUA_CONDITION_LIMITS.expectMs) : undefined;
      return { tool: call.tool, args: { ...params, ...selector }, ...(wait ? { wait_for: wait } : {}), ...(expect.length ? { expect } : {}) };
    });
    const reply = await args.driver.invoke("run_steps", {
      pid: args.target.pid, window_id: args.target.windowId.toString(), session: args.observation.driverSession,
      delivery_mode: args.observation.delivery ?? "background", foreground_fallback: false,
      steps: payload,
      ...(args.driver.supportsBatchRead?.() ? { observe: { since: null, include_screenshot: true, include_accessibility_tree: true, tree_format: "elements", max_elements: CUA_LIMITS.observationElements, max_image_dimension: CUA_LIMITS.imageEdge, ...(args.observation.query ? { query: args.observation.query } : {}) } } : {}),
    }, args.signal, args.timeoutMs ?? CUA_CONDITION_LIMITS.batchMs);
    if (args.signal.aborted || !args.stillOwner()) {
      cancel();
      return { steps, checkpoints, error: args.signal.aborted ? "CANCELLED" : "STALE_EPOCH" };
    }
    const report = parseCuaBatchReport(reply.data);
    const failed = report?.steps.find(row => row.index === report.failed_step);
    const diagnostic = (reason: CuaBatchReason) => {
      try { args.diagnostic?.(reason, { planned: steps.length, reported: report?.reportedSteps ?? 0,
        executed: report?.executed ?? 0, accepted: steps.filter(step => step.status !== "unknown").length,
        ...(report && !report.ok && report.failed_step !== null ? {
          failedStep: report.failed_step,
          failurePhase: failurePhase(failed?.phase),
          failureCause: failed?.failureCode && failed.failureCode !== "DRIVER_ERROR" ? failed.failureCode :
            failed?.phase === "expect" ? "CHECKPOINT_FAILED" : "unknown",
        } : {}),
      }); }
      catch { /* Diagnostics cannot change progress or cancellation. */ }
    };
    const reject = (reason: CuaBatchReason) => {
      diagnostic(reason); cancel(); return { steps, checkpoints, error: "OUTCOME_UNKNOWN" as const };
    };
    if (!report) return reject("schema");
    if (report.total !== steps.length) return reject("total");
    // Inputs are window-bound by Main. A complete failed report also carries
    // attributable progress when its same-window readback is valid. A failed
    // check must not erase delivered typing just because its row omits target.
    // Explicit conflicting targets always reject, even with a correct final image.
    const final = report.steps.at(-1);
    const finalCheckCount = checks.filter(check => check.afterStep === args.plan.length).reduce((sum, check) => sum + predicates(check).length, 0);
    const sameWindowReadback = args.driver.supportsBatchRead?.() && !!batchWindowObservation(reply, args.target);
    const exactReadback = sameWindowReadback &&
      report.ok && report.invalidStep === undefined && report.steps.length === steps.length &&
      report.executed === steps.length && report.failed_step === null && (finalCheckCount === 0 || (final?.expect?.length === finalCheckCount && final.expect.every(item => item.ok)));
    const completedFailure = !report.ok && report.invalidStep === undefined && report.steps.length > 0 &&
      report.steps.length <= steps.length && report.executed === report.steps.length &&
      report.failed_step === report.steps.length - 1 && final?.ok === false &&
      failurePhase(final.phase) !== "unknown" && report.steps.slice(0, -1).every(row => row.ok) &&
      (final.phase !== "expect" || checks.some(check => check.afterStep === report.steps.length));
    const attributableFailure = sameWindowReadback && completedFailure;
    for (const [index, row] of report.steps.entries()) {
      if (row.index !== index || !steps[index]) return reject("index");
      const beforeInput = !row.ok && ["find", "wait_for", "time_budget"].includes(row.phase ?? "");
      if (row.target) {
        if (row.target.window.pid !== args.target.pid || String(row.target.window.window_id) !== String(args.target.windowId))
          return reject("target_mismatch");
      } else if (!(exactReadback && row.ok) && !attributableFailure && !beforeInput)
        return reject("target_missing");
      if (!beforeInput && (row.wait_for?.ok === false ||
          (!args.checkOnly && !args.plan[index]?.useObservedToken && args.input.gestures[index]?.waitFor && row.wait_for?.ok !== true))) return reject("checkpoint");
      const step = steps[index]!;
      step.status = row.ok || row.phase === "expect" ? "dispatched" : beforeInput ? "not_executed" : "unknown";
      if (!row.ok && row.phase !== "expect") step.code = row.phase === "find" ? "STALE_OBSERVATION" :
        row.phase === "wait_for" || row.phase === "time_budget" ? "TIMEOUT" : row.failureCode && row.failureCode !== "DRIVER_ERROR" ? row.failureCode : "OUTCOME_UNKNOWN";
      for (const check of checkpoints.filter(check => check.afterStep === index + 1)) {
        const expected = checks.filter(check => check.afterStep === index + 1).reduce((sum, check) => sum + predicates(check).length, 0);
        if (row.ok && row.expect?.length === expected && row.expect.every(item => item.ok)) check.status = "verified";
        else if (row.phase === "expect" || row.expect?.some(item => !item.ok)) check.status = "failed";
      }
    }
    if (report.invalidStep !== undefined) return reject("schema");
    if (report.executed !== report.steps.length) return reject("executed");
    if ((report.ok && (report.failed_step !== null || report.executed !== steps.length || report.steps.some(row => !row.ok))) ||
        (!report.ok && (report.failed_step !== report.steps.length - 1 || !report.steps.length ||
          report.steps.at(-1)!.ok || report.steps.slice(0, -1).some(row => !row.ok)))) return reject("summary");
    for (let index = report.steps.length; index < steps.length; index++) steps[index]!.status = "not_executed";
    if (report.ok && checkpoints.some(check => check.status !== "verified")) return reject("checkpoint");
    diagnostic("accepted");
    return { steps, checkpoints, reply };
  } catch (error) {
    if (error instanceof CuaSessionEndedFault && !args.signal.aborted && args.stillOwner()) {
      // This is the daemon's pre-dispatch lifecycle guard, not a lost batch
      // reply. Preserve zero input and let the sequence obtain a fresh read.
      for (const step of steps) step.status = "not_executed";
      if (steps[0]) steps[0].code = error.code;
      try { args.diagnostic?.("preflight", { planned: steps.length, reported: 0, executed: 0,
        accepted: 0, failureCause: error.code }); } catch { /* Best effort. */ }
      return { steps, checkpoints };
    }
    try { args.diagnostic?.(args.signal.aborted ? "cancelled" : "transport", {
      planned: steps.length, reported: 0, executed: 0, accepted: 0 }); } catch { /* Best effort. */ }
    cancel(); return { steps, checkpoints, error: args.signal.aborted ? "CANCELLED" : "OUTCOME_UNKNOWN" };
  }
  finally {
    args.signal.removeEventListener("abort", cancel);
    if (cancelling) await cancelling;
  }
}
