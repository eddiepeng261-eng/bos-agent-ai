import type { CuaCheckpointResult, CuaComputerParams, CuaElementItem, CuaResult, CuaStep, CuaValue } from "../../shared/cua-computer";
import { CUA_LIMITS } from "../../shared/cua-computer";
import { parseActionEffect, parseObservation } from "./cua-catalog";
import { CuaDriverFault, type CuaDriverClient, type DriverReply } from "./cua-driver";
import { mapCuaGesture } from "./cua-gestures";
import { executeCheckpointBatch } from "./cua-checkpoint-batch";
import { CUA_CONDITION_LIMITS, cuaSequenceChecks } from "../../shared/cua-conditions";
import { executeGuardedSequence } from "./cua-guarded-sequence";
import { readTextMatches, verifyNewText } from "./cua-new-text-check";
import { failure, refusedCode } from "./cua-result";

type Gesture = Extract<CuaComputerParams, { action: "act" }>["gesture"];
type Target = Parameters<typeof mapCuaGesture>[0];
type Observation = Parameters<typeof mapCuaGesture>[1] & {
  targetRef: string; ownerEpoch: number; elementItems: CuaElementItem[]; truncated: boolean; capturedAt: string; query?: string;
  foregroundRecommended?: boolean;
};
type SequenceGesture = Extract<CuaComputerParams, { action: "act_sequence" }>["gestures"][number];
type Plan = Parameters<typeof executeCheckpointBatch>[0]["plan"][number];

function elementRef(gesture: Gesture): string | undefined {
  if ((gesture.type === "click" || gesture.type === "double_click") && "elementRef" in gesture.at) return gesture.at.elementRef;
  return gesture.type === "type" ? gesture.elementRef : undefined;
}

function matches(items: CuaElementItem[], wanted: CuaElementItem): CuaElementItem[] {
  return items.filter(item => item.role === wanted.role && item.label === wanted.label);
}

/** Validate the entire plan before input. Later coordinates have no fresh model-visible basis. */
function prepare(target: Target, observation: Observation, gestures: SequenceGesture[], checked: boolean): Plan[] | CuaResult {
  const plan: Plan[] = [];
  for (const [index, supplied] of gestures.entries()) {
    let gesture = supplied;
    const reject = (reason: string) => failure("INVALID_REQUEST", "not_executed", `Step ${index + 1}: ${reason} No actions were executed. Correct the plan; do not repeat it unchanged.`);
    if ((gesture.type === "click" || gesture.type === "double_click") && "label" in gesture.at) {
      const selector = gesture.at;
      const found = observation.elementItems.filter(item => item.label === selector.label && (!selector.role || item.role === selector.role));
      const wait = supplied.waitFor;
      // A known menu/control may appear after an earlier action. It needs an
      // explicit matching positive guard; never invent a current element token.
      if (index > 0 && checked && !observation.truncated && found.length === 0 &&
          selector.role && selector.label !== selector.role && wait && "label" in wait &&
          wait.label === selector.label && wait.role === selector.role && wait.enabled !== false) {
        plan.push({ gesture, deferredTarget: { label: selector.label, role: selector.role } });
        continue;
      }
      if (observation.truncated || found.length !== 1 || found[0]!.label === found[0]!.role)
        return reject("label and optional role must identify exactly one element in the complete observation. A later known named control may instead use a matching label+role waitFor and a final check on Driver 0.44+. If truncated, observe with query first; never guess pixels or cross windows.");
      gesture = { ...gesture, at: { elementRef: found[0]!.elementRef } };
    }
    if (!mapCuaGesture(target, observation, gesture)) return reject("reference or coordinates do not belong to this observation. Use its exact elementRef; for a stale token, observe the target again.");
    const ref = elementRef(gesture);
    if (index > 0 && !ref && gesture.type !== "key" && gesture.type !== "type")
      return reject("later steps require an element reference, keys, or untargeted typing; pixel gestures require a new model observation.");
    const semantic = ref ? observation.elementItems.find(item => item.elementRef === ref) : undefined;
    if (index > 0 && ref && (observation.truncated || !semantic || !semantic.label || semantic.label === semantic.role || matches(observation.elementItems, semantic).length !== 1))
      return reject("the element has no unique role and label. Split here and inspect a new observation.");
    const wait = supplied.waitFor;
    if (checked && semantic && !observation.truncated && (gesture.type === "click" || gesture.type === "double_click") &&
        wait && "label" in wait && wait.label === semantic.label && wait.role === semantic.role &&
        wait.enabled !== false && semantic.label !== semantic.role && matches(observation.elementItems, semantic).length === 1) {
      if (index === 0 && wait.enabled === undefined && wait.selected === undefined &&
          wait.value === undefined && wait.valueContains === undefined) {
        plan.push({ gesture, useObservedToken: true });
        continue;
      }
      plan.push({ gesture, deferredTarget: { label: semantic.label, role: semantic.role } });
      continue;
    }
    plan.push({ gesture, ...(semantic ? { semantic } : {}) });
  }
  return plan;
}

function rebind(gesture: Gesture, ref: string): Gesture {
  if (gesture.type === "click" || gesture.type === "double_click") return { ...gesture, at: { elementRef: ref } };
  if (gesture.type === "type") return { ...gesture, elementRef: ref };
  return gesture;
}

/** One owner-held command performs input and readback; never replays uncertain input. */
export async function runCuaSequence(args: {
  input: Extract<CuaComputerParams, { action: "act" | "act_sequence" }>;
  observation: Observation | undefined;
  target: Target | undefined;
  epoch: number;
  driverSession: string;
  delivery?: "background" | "foreground";
  driver: CuaDriverClient;
  signal: AbortSignal;
  stillOwner: () => boolean;
  forget: () => void;
  observe: (batchReply?: DriverReply, readSignal?: AbortSignal) => Promise<CuaValue | CuaResult>;
  cancel: () => Promise<unknown>;
  diagnostic?: Parameters<typeof executeCheckpointBatch>[0]["diagnostic"];
  recoverForeground?: (prepare?: boolean) => Promise<boolean | void>;
}): Promise<CuaValue | CuaResult> {
  const { input, target, signal } = args;
  const observation = args.observation ? { ...args.observation, delivery: args.delivery ?? "background" as const } : undefined;
  if (!observation || observation.targetRef !== input.targetRef || observation.ownerEpoch !== args.epoch || observation.driverSession !== args.driverSession)
    return failure("STALE_OBSERVATION");
  if (!target) return failure("TARGET_CLOSED");
  const { checks: declared, expectNew, error: invalidChecks } = cuaSequenceChecks(input);
  if (invalidChecks)
    return failure("INVALID_REQUEST", "not_executed", `${invalidChecks} No actions executed; the supplied observation is still valid.`);
  const gestures = input.action === "act" ? [input.gesture] : input.gestures;
  const checked = !!declared && args.driver.supportsBatchRead?.() === true;
  const plan = prepare(target, observation, gestures, checked);
  if (!Array.isArray(plan)) return plan;
  const pixels = gestures.some(gesture => gesture.type === "move" || gesture.type === "scroll" || gesture.type === "drag" ||
    ((gesture.type === "click" || gesture.type === "double_click") && "x" in gesture.at));
  const captureAge = Date.now() - Date.parse(observation.capturedAt);
  // Keep a margin before the Driver's observed capture-expiry boundary.
  if (pixels && (!Number.isFinite(captureAge) || captureAge < 0 || captureAge >= 50_000))
    return failure("STALE_OBSERVATION", "not_executed", "The pixel capture is too old. Observe again and choose from the new image; no input was sent.");
  let steps: CuaStep[] = plan.map((_, index) => ({ index, status: "not_executed" }));
  const interrupted = () => signal.aborted ? "CANCELLED" : !args.stillOwner() ? "STALE_EPOCH" : null;
  const outcome = () => steps.some(step => step.status !== "not_executed") ? "unknown" : "not_executed";
  if (input.action === "act_sequence" && input.gestures.some(gesture => gesture.waitForText || gesture.waitFor || gesture.expect || gesture.expectNew) && !args.driver.supportsBatchRead?.())
    return failure("UNSUPPORTED_OPERATION", "not_executed", "Structured conditions and waits require Cua Driver 0.44 or later. No actions executed.");
  if (declared) {
    const reject = (reason: string) => failure("INVALID_REQUEST", "not_executed", `${reason} No actions executed; the supplied observation is still valid. Repeated clicks on the same unique element are allowed.`);
    const ambiguous = plan.findIndex(item => item.semantic && (observation.truncated || !item.semantic.label || item.semantic.label === item.semantic.role || matches(observation.elementItems, item.semantic).length !== 1));
    if (ambiguous !== -1) return reject(`Step ${ambiguous + 1} has no unique role and label in the complete observation. Split here and inspect a fresh observation.`);
  }
  let checkpoints: CuaCheckpointResult[] | undefined;
  const newTextCheck: CuaCheckpointResult | undefined = expectNew ? { afterStep: plan.length, status: "not_checked" } : undefined;
  let batchReply: DriverReply | undefined;
  let foregroundRecovery: "activated" | "unconfirmed" | undefined;
  args.forget();
  if (args.delivery === "foreground" && args.recoverForeground &&
      (observation.foregroundRecommended || args.driver.sessionState().display === "quartz")) {
    // On macOS, keep the approved window in front so action-scoped delivery
    // doesn't return to the previous app. Rebind input on the new observation.
    try { if (await args.recoverForeground(true) !== false) foregroundRecovery = "activated"; }
    catch { foregroundRecovery = "unconfirmed"; }
  }
  if (foregroundRecovery) {
    checkpoints = declared?.map(({ afterStep }) => ({ afterStep, status: "not_checked" }));
    if (newTextCheck) checkpoints?.push(newTextCheck);
  } else if (input.action === "act_sequence" && declared) {
    const deadline = performance.now() + CUA_CONDITION_LIMITS.batchMs;
    const readContext = { target, driver: args.driver, driverSession: args.driverSession, signal, stillOwner: args.stillOwner };
    const before = expectNew ? await readTextMatches(readContext, expectNew) : null;
    if (expectNew && typeof before !== "number")
      return failure(interrupted() ?? (before === "incomplete" ? "UNSUPPORTED_OPERATION" : "STALE_OBSERVATION"), "not_executed",
        before === "incomplete" ? "The Driver did not attest a complete same-window baseline for expectNew. No input was sent. Use other reliable evidence if available." :
          "Could not read a complete same-window baseline for expectNew. No input was sent.", steps,
        [...declared.map(({ afterStep }) => ({ afterStep, status: "not_checked" as const })), newTextCheck!]);
    let cleanupConfirmed = false;
    const cancel = async () => {
      const result = await args.cancel();
      cleanupConfirmed = !!result && typeof result === "object" && "confirmed" in result && result.confirmed === true;
    };
    const batchArgs = { ...args, input, checks: declared, plan, observation, target, cancel,
      ...(expectNew && { timeoutMs: Math.max(1, Math.floor(deadline - performance.now())) }) };
    const batch = plan.some(item => item.deferredTarget)
      ? await executeGuardedSequence(batchArgs)
      : await executeCheckpointBatch(batchArgs);
    steps = batch.steps; checkpoints = batch.checkpoints;
    if (newTextCheck) checkpoints.push(newTextCheck);
    batchReply = batch.reply;
    if (batch.error) {
      if (batch.error === "OUTCOME_UNKNOWN" && cleanupConfirmed && !interrupted()) {
        const budget = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
        try {
          await args.driver.connect(budget);
          if (!budget.aborted && !interrupted()) {
            const fresh = await args.observe(undefined, budget);
            if (!budget.aborted && !interrupted() && "kind" in fresh && fresh.kind === "observation" && fresh.targetRef === input.targetRef)
              return { ...fresh, inputOutcome: "unknown", steps, checkpoints };
          }
        } catch { /* The original outcome stays unknown if the readback fails. */ }
      }
      return failure(batch.error, outcome(), undefined, steps, checkpoints);
    }
    const last = steps.at(-1)?.status;
    if (expectNew && newTextCheck && typeof before === "number" && (last === "confirmed" || last === "dispatched")) {
      newTextCheck.status = await verifyNewText(readContext, expectNew, before, Math.floor(deadline - performance.now()));
      // Native batch readback can precede the appearance of the new row.
      batchReply = undefined;
    }
  } else for (const [index, item] of plan.entries()) {
    const stop = interrupted();
    if (stop) return failure(stop, outcome(), undefined, steps, checkpoints);
    let gesture = item.gesture;
    // Tokens belong to snapshots. Rebind original unique semantics only in the
    // same window, never by position or with an old token/pixel fallback.
    if (index > 0 && item.semantic) {
      try {
        const reply = await args.driver.invoke("get_window_state", {
          session: observation.driverSession, pid: target.pid, window_id: target.windowId.toString(),
          tree_format: "elements", include_accessibility_tree: true, include_screenshot: false,
          max_elements: CUA_LIMITS.observationElements, timeout_ms: 2_000,
          ...(observation.query ? { query: observation.query } : {}),
        }, signal);
        const stop = interrupted();
        if (stop) return failure(stop, outcome(), undefined, steps, checkpoints);
        const fresh = parseObservation(reply.data, CUA_LIMITS.observationElements);
        const found = matches(fresh.elements, item.semantic);
        if (fresh.degraded || fresh.truncated || found.length !== 1) {
          steps[index]!.code = "STALE_OBSERVATION";
          break;
        }
        gesture = rebind(gesture, found[0]!.elementRef);
      } catch (error) {
        steps[index]!.code = error instanceof CuaDriverFault ? error.code : "DRIVER_ERROR";
        break;
      }
    }
    const ref = elementRef(gesture);
    const call = mapCuaGesture(target, { ...observation, elements: new Set(ref ? [ref] : []) }, gesture)!;
    // Mark unknown before dispatch: a thrown transport reply cannot prove no input.
    steps[index]!.status = "unknown";
    try {
      const reply = await args.driver.invoke(call.tool, call.args, signal);
      const effect = parseActionEffect(reply.data);
      if (effect.effect === "confirmed") steps[index]!.status = "confirmed";
      else {
        if (effect.effect === "refused") steps[index] = { index, status: "not_executed", code: refusedCode(effect.errorCode) };
        else steps[index]!.code = effect.effect === "suspected_noop" ? "ACTIVATION_BLOCKED" : "OUTCOME_UNKNOWN";
        break;
      }
    } catch (error) {
      if (error instanceof CuaDriverFault && error.outcome === "not_executed") steps[index]!.status = "not_executed";
      steps[index]!.code = error instanceof CuaDriverFault ? error.code : "OUTCOME_UNKNOWN";
      break;
    }
  }
  const stop = interrupted();
  if (stop) return failure(stop, outcome(), undefined, steps, checkpoints);
  if (!foregroundRecovery && args.delivery === "foreground" && args.recoverForeground && steps.some(step => step.code === "ACTIVATION_BLOCKED")) {
    // Activating a window can change its geometry and content, even on a
    // partial native result. Always discard the pre-activation batch capture.
    batchReply = undefined;
    try { await args.recoverForeground(); foregroundRecovery = "activated"; }
    catch { foregroundRecovery = "unconfirmed"; }
    const stopped = interrupted();
    if (stopped) return failure(stopped, outcome(), undefined, steps, checkpoints);
  }
  let observed: CuaValue | CuaResult;
  const unconfirmedFocus = () => failure("ACTIVATION_BLOCKED", outcome(),
    "Main could not verify focus for this exact window. Further input is blocked for this control segment.", steps, checkpoints);
  try { observed = await args.observe(batchReply, foregroundRecovery || expectNew ? signal : undefined); }
  catch (error) {
    // Observation failure does not erase input progress or its native cause.
    // The overall outcome still comes from the steps, never the read's default
    // not_executed outcome (input may already have reached the application).
    const stopped = interrupted();
    if (stopped) return failure(stopped, outcome(), undefined, steps, checkpoints);
    if (foregroundRecovery === "unconfirmed") return unconfirmedFocus();
    return failure(error instanceof CuaDriverFault ? error.code : "OUTCOME_UNKNOWN", outcome(), undefined, steps, checkpoints);
  }
  const stoppedAfterRead = interrupted();
  if (stoppedAfterRead) return failure(stoppedAfterRead, outcome(), undefined, steps, checkpoints);
  if (foregroundRecovery === "unconfirmed" && (!("kind" in observed) || observed.kind !== "observation"))
    return unconfirmedFocus();
  if ("ok" in observed)
    return failure(observed.ok ? "OUTCOME_UNKNOWN" : observed.error.code, outcome(), "Input progress is attached, but fresh readback failed. Do not replay input; observe the same target before continuing.", steps, checkpoints);
  if (observed.kind !== "observation") return failure("OUTCOME_UNKNOWN", outcome(), undefined, steps, checkpoints);
  return { ...observed, steps, ...(checkpoints ? { checkpoints } : {}), ...(foregroundRecovery ? { foregroundRecovery } : {}) };
}
