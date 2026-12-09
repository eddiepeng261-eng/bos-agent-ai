import { randomUUID } from "node:crypto";
import type { KeepAwakeStatus } from "../../shared/settings";

export interface KeepAwakeBlocker {
  start(type: "prevent-app-suspension"): number;
  stop(id: number): boolean;
  isStarted(id: number): boolean;
}

export interface KeepAwakeMonitor {
  on(event: "resume", listener: () => void): void;
  removeListener(event: "resume", listener: () => void): void;
}

/** Main-owned lifecycle for this application's single idle-sleep request. */
export class KeepAwakeService {
  private id: number | null = null;
  private disposed = false;
  private revision = 0;
  private status: KeepAwakeStatus["status"];
  private generation = 0;
  private readonly onResume = () => void this.restoreAfterResume();

  constructor(
    private readonly options: {
      blocker: KeepAwakeBlocker;
      monitor: KeepAwakeMonitor;
      enabled(): Promise<boolean>;
      publish(snapshot: KeepAwakeStatus): void;
      onFailure(operationId: string): void;
      recordOperation?(fields: {
        operationId: string;
        operation: "start" | "stop";
        trigger: "startup" | "setting" | "resume" | "quit";
        outcome: "registered" | "removed" | "already-removed";
      }): void;
      platform: NodeJS.Platform;
    },
  ) {
    this.status = options.platform === "darwin" ? "inactive" : "unsupported";
  }

  snapshot(): KeepAwakeStatus {
    return { revision: this.revision, status: this.status };
  }

  async initialize(enabled: boolean): Promise<void> {
    if (this.options.platform !== "darwin") return;
    this.options.monitor.on("resume", this.onResume);
    this.reconcile(enabled, "startup");
  }

  reconcile(
    enabled: boolean,
    trigger: "startup" | "setting" | "resume" = "setting",
  ): KeepAwakeStatus {
    if (this.disposed || this.options.platform !== "darwin") return this.snapshot();
    this.generation += 1;
    const operationId = randomUUID();
    try {
      if (enabled) {
        if (this.id !== null && this.options.blocker.isStarted(this.id)) {
          this.setStatus("active");
        } else {
          this.id = this.options.blocker.start("prevent-app-suspension");
          this.setStatus("active");
          this.recordOperation({ operationId, operation: "start", trigger, outcome: "registered" });
        }
      } else {
        this.release(trigger, operationId);
      }
    } catch {
      this.setStatus("error");
      this.recordFailure(operationId);
    }
    return this.snapshot();
  }

  async retry(): Promise<KeepAwakeStatus> {
    if (this.disposed || this.options.platform !== "darwin") return this.snapshot();
    const generation = ++this.generation;
    const operationId = randomUUID();
    try {
      const enabled = await this.options.enabled();
      if (!this.disposed && generation === this.generation) this.reconcile(enabled);
    } catch {
      if (!this.disposed && generation === this.generation) {
        this.setStatus("error");
        this.recordFailure(operationId);
      }
    }
    return this.snapshot();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation += 1;
    const operationId = randomUUID();
    this.options.monitor.removeListener("resume", this.onResume);
    try {
      this.release("quit", operationId);
    } catch {
      this.recordFailure(operationId);
    }
  }

  private release(trigger: "startup" | "setting" | "resume" | "quit", operationId: string): void {
    if (this.id !== null) {
      const id = this.id;
      // false means the ID is no longer registered; that is already released.
      const stopped = this.options.blocker.stop(id);
      this.id = null;
      this.recordOperation({
        operationId,
        operation: "stop",
        trigger,
        outcome: stopped ? "removed" : "already-removed",
      });
    }
    this.setStatus("inactive");
  }

  private async restoreAfterResume(): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.generation;
    const operationId = randomUUID();
    try {
      const enabled = await this.options.enabled();
      if (this.disposed || generation !== this.generation) return;
      if (!enabled) {
        if (this.id !== null) this.reconcile(false, "resume");
      } else if (this.id === null || !this.options.blocker.isStarted(this.id)) {
        this.id = null;
        this.reconcile(true, "resume");
      }
    } catch {
      if (!this.disposed && generation === this.generation) {
        this.setStatus("error");
        this.recordFailure(operationId);
      }
    }
  }

  private setStatus(status: KeepAwakeStatus["status"]): void {
    if (this.status === status) return;
    this.status = status;
    this.revision += 1;
    try { this.options.publish(this.snapshot()); } catch { /* State observers cannot fail power behavior. */ }
  }

  private recordOperation(fields: Parameters<NonNullable<typeof this.options.recordOperation>>[0]): void {
    try { this.options.recordOperation?.(fields); } catch { /* Logs cannot change power behavior. */ }
  }

  private recordFailure(operationId: string): void {
    try { this.options.onFailure(operationId); } catch { /* Diagnostics cannot change power behavior. */ }
  }
}
