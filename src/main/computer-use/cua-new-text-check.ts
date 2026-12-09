import { setTimeout as sleep } from "node:timers/promises";
import { CUA_LIMITS, type CuaCheckpointResult } from "../../shared/cua-computer";
import { CUA_CONDITION_LIMITS, type CuaNewTextCondition } from "../../shared/cua-conditions";
import { asRecord, structuredOf, type WindowEntry } from "./cua-catalog";
import type { CuaDriverClient } from "./cua-driver";

type ReadContext = {
  driver: CuaDriverClient;
  target: Pick<WindowEntry, "pid" | "windowId">;
  driverSession: string;
  signal: AbortSignal;
  stillOwner: () => boolean;
};

export async function readTextMatches(context: ReadContext, check: CuaNewTextCondition, readMs = 2_000): Promise<number | "incomplete" | null> {
  const { target, signal, stillOwner } = context;
  if (signal.aborted || !stillOwner()) return null;
  try {
    const reply = await context.driver.invoke("get_window_state", {
      // Evidence reads must not replace the action's element tokens or frame.
      session: `${context.driverSession}c`, pid: target.pid, window_id: String(target.windowId),
      tree_format: "elements", include_accessibility_tree: true, include_screenshot: false,
      max_elements: CUA_LIMITS.observationElements, query: check.text, timeout_ms: Math.max(100, readMs),
    }, signal, readMs);
    if (signal.aborted || !stillOwner()) return null;
    const state = structuredOf(reply.data);
    if (state.pid !== target.pid || String(state.window_id) !== String(target.windowId) ||
        reply.degraded || state.degraded === true || state.degraded_reason || state.truncated === true ||
        !Array.isArray(state.elements) || state.elements.length > CUA_LIMITS.observationElements)
      return null;
    if (state.elements_complete === false) return "incomplete";
    return state.elements.map(asRecord).filter(row => row?.role === check.role &&
      typeof row.label === "string" && row.label.trim() === check.text).length;
  } catch {
    return null;
  }
}

export async function verifyNewText(context: ReadContext, check: CuaNewTextCondition, before: number, budgetMs: number): Promise<CuaCheckpointResult["status"]> {
  if (budgetMs <= 0) return "not_checked";
  const waitMs = Math.min(budgetMs, check.timeoutMs ?? CUA_CONDITION_LIMITS.expectMs);
  const deadline = performance.now() + waitMs;
  let count: number | null;
  do {
    const readMs = waitMs === 0 ? Math.min(2_000, budgetMs) : Math.max(1, Math.min(2_000, Math.floor(deadline - performance.now())));
    const observed = await readTextMatches(context, check, readMs);
    count = typeof observed === "number" ? observed : null;
    if (context.signal.aborted || !context.stillOwner()) return "not_checked";
    if (waitMs > 0 && performance.now() > deadline) return "not_checked";
    if (count !== null && count > before) return "verified";
    const left = Math.floor(deadline - performance.now());
    if (left <= 0) break;
    try { await sleep(Math.min(left, 250), undefined, { signal: context.signal }); }
    catch { return "not_checked"; }
  } while (performance.now() < deadline);
  return count === null ? "not_checked" : "failed";
}
