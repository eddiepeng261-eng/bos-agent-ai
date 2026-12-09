import type { ScheduledTask } from "../shared/scheduled";

type Blocker = "task_running" | "source_busy";

/** Longest gap between rechecks while a trigger is held. */
const MAX_POLL_MS = 5_000;

interface HeldTrigger {
  readonly scheduledFor: string;
  readonly deadline: number;
  readonly blocker: Blocker;
}

export interface DeferralHost {
  readonly deferWindowMs: number;
  isActive(taskId: string): boolean;
  isSourceBusy(task: ScheduledTask): boolean;
  findTask(taskId: string): ScheduledTask | undefined;
  recordSkip(task: ScheduledTask, scheduledFor: string, blocker: Blocker): Promise<void>;
  /** The plan changed or stopped while its trigger was waiting. */
  recordCancelled(
    task: ScheduledTask,
    scheduledFor: string,
    reason: "task_changed" | "task_paused",
  ): Promise<void>;
  admit(task: ScheduledTask, scheduledFor: string): Promise<void>;
  recordHold(task: ScheduledTask, blocker: Blocker): void;
}

/**
 * Triggers that fired but could not start: the source conversation was busy, or
 * the task was still running. A held trigger keeps its original due time, so the
 * schedule is not consumed; repeated due times merge into the latest one, and a
 * trigger older than the wait window is skipped and recorded (spec 7.1).
 */
export class ScheduledDeferrals {
  private readonly held = new Map<string, HeldTrigger>();

  constructor(private readonly host: DeferralHost) {}

  get size(): number {
    return this.held.size;
  }

  has(taskId: string): boolean {
    return this.held.has(taskId);
  }

  /** Recheck cadence, short enough that a short window is still polled. */
  get pollMs(): number {
    return Math.min(
      MAX_POLL_MS,
      Math.max(50, Math.round(this.host.deferWindowMs / 10)),
    );
  }

  /** Holds a trigger, or records the skip when it is already past the window. */
  async hold(
    task: ScheduledTask,
    scheduledFor: string,
    blocker: Blocker,
  ): Promise<void> {
    if (Date.now() - Date.parse(scheduledFor) > this.host.deferWindowMs) {
      await this.host.recordSkip(task, scheduledFor, blocker);
      return;
    }
    const previous = this.held.get(task.id);
    const latest =
      previous && previous.scheduledFor > scheduledFor
        ? previous.scheduledFor
        : scheduledFor;
    this.held.set(task.id, {
      scheduledFor: latest,
      deadline: Date.parse(latest) + this.host.deferWindowMs,
      blocker,
    });
    this.host.recordHold(task, blocker);
  }

  /** Starts held triggers once their blocker clears, or skips them when stale. */
  async drain(): Promise<void> {
    for (const [taskId, entry] of [...this.held]) {
      const task = this.host.findTask(taskId);
      // A retargeted, disabled or removed task drops its held trigger. A removed
      // plan has nothing left to record against; the other two keep a trace.
      if (!task) {
        this.held.delete(taskId);
        continue;
      }
      if (!task.enabled || task.nextRunAt !== entry.scheduledFor) {
        this.held.delete(taskId);
        await this.host.recordCancelled(
          task,
          entry.scheduledFor,
          task.enabled ? "task_changed" : "task_paused",
        );
        continue;
      }
      if (Date.now() > entry.deadline) {
        this.held.delete(taskId);
        await this.host.recordSkip(task, entry.scheduledFor, entry.blocker);
        continue;
      }
      if (this.host.isActive(taskId) || this.host.isSourceBusy(task)) continue;
      this.held.delete(taskId);
      try {
        await this.host.admit(task, entry.scheduledFor);
      } catch {
        // A rejected admission keeps the due time, so the next tick records it.
      }
    }
  }
}
