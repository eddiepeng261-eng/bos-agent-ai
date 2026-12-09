/** Run budget primitives shared by the scheduled task service and its tests. */
import type { ScheduledPromptResult } from "./scheduled-ports";
import { readScheduledRunReport } from "./scheduled-run-report";

/** A single run may spend at most this long actively executing. */
export const DEFAULT_RUN_TIMEOUT_MS = 30 * 60_000;
/** How long a timeout-triggered stop may take before the outcome is unknown. */
export const DEFAULT_STOP_CONFIRM_MS = 60_000;
/** How often a run that waits for the user rechecks its session. */
export const DEFAULT_WAITING_POLL_MS = 5_000;

export interface ScheduledRunLimits {
  /** Wall-clock budget for one run's active execution. `0` disables the limit. */
  readonly runTimeoutMs?: number;
  /** Grace period for a timeout-triggered stop to be confirmed. */
  readonly stopConfirmMs?: number;
  /** How long a blocked trigger waits before it is skipped. */
  readonly deferWindowMs?: number;
  /** How often a waiting run rechecks whether the session still waits. */
  readonly waitingPollMs?: number;
}

/**
 * Resolve with the work result, or `null` once `ms` elapses. A non-positive
 * budget disables the bound. The timer is always cleared, so a settled run
 * never keeps a deadline alive.
 */
export function deadlineRace<T>(
  work: Promise<T>,
  ms: number,
): Promise<{ value: T } | null> {
  if (!(ms > 0)) return work.then((value) => ({ value }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
    timer.unref();
  });
  return Promise.race([work.then((value) => ({ value })), expiry]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function runTimeoutLabel(ms: number): string {
  const minutes = ms / 60_000;
  return minutes >= 1
    ? `${Number.isInteger(minutes) ? minutes : minutes.toFixed(1)} 分钟`
    : `${Math.round(ms / 1000)} 秒`;
}

export interface TimedOutRunOutcome {
  /** `failed` once the stop is confirmed; `unknown` while the result is not. */
  readonly status: "failed" | "unknown";
  readonly error: string;
  readonly output: string | null;
  readonly outputTruncated: boolean | null;
  readonly cursor: string | null;
}

/**
 * Stop a run that exceeded its budget and describe the real outcome.
 *
 * A stop is only reported as a timeout failure when the execution actually
 * settled afterwards. Otherwise the run keeps an unknown outcome instead of
 * being rewritten as a plain failure.
 */
export async function settleTimedOutRun(input: {
  readonly sessionId: string | null;
  readonly done: Promise<ScheduledPromptResult>;
  readonly stop?: (sessionId: string) => Promise<void>;
  readonly graceMs: number;
  readonly timeoutMs: number;
  readonly maxOutputChars: number;
}): Promise<TimedOutRunOutcome> {
  const label = runTimeoutLabel(input.timeoutMs);
  try {
    if (input.sessionId && input.stop)
      await deadlineRace(input.stop(input.sessionId), input.graceMs);
  } catch {
    // The stop could not be issued; the execution may still end on its own.
  }
  let settled: { value: ScheduledPromptResult } | null = null;
  try {
    settled = await deadlineRace(input.done, input.graceMs);
  } catch {
    // The execution ended with an error rather than a clean stop. That is a
    // known end of the run, so it is still reported as a timeout failure.
    settled = { value: { status: "failed", output: "" } };
  }
  if (!settled)
    return {
      // Not an interruption: the run may still be going. Spec 8.4 keeps this
      // apart from a normal failure so it never counts as one.
      status: "unknown",
      error: `本轮执行超过 ${label} 上限，且未能确认执行已停止，结果未知。`,
      output: null,
      outputTruncated: null,
      cursor: null,
    };
  const result = settled.value;
  const { report, output } = readScheduledRunReport(result.output, result.report);
  return {
    status: "failed",
    error: `本轮执行超过 ${label} 上限，已停止；如需更长执行时间，请拆分任务或缩小单轮范围。`,
    output: output.slice(-input.maxOutputChars) || null,
    outputTruncated: output.length > input.maxOutputChars,
    cursor: report?.cursor ?? null,
  };
}
