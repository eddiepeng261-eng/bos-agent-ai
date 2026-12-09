import { randomUUID } from "node:crypto";
import type { AgentState } from "../../shared/agent.js";

/** Snapshot transport only; execution and notification observers stay lossless. */
export class AgentStateDelivery {
  private readonly pending = new Map<string, AgentState>();
  private readonly sent = new Map<string, number>();
  private readonly waiters = new Set<{
    key: string;
    sequence: number;
    finish(): void;
  }>();
  private inFlight: string | undefined;
  constructor(
    private readonly send: (state: AgentState, deliveryId: string) => void,
  ) {}
  offer(state: AgentState): void {
    // Replacing an existing Map entry keeps its position: busy children cannot
    // starve another session. No intermediate transcript versions are retained.
    this.pending.set(state.sessionId ?? "", state);
    this.flush();
  }
  acknowledge(deliveryId: string): void {
    if (deliveryId !== this.inFlight) return;
    this.inFlight = undefined;
    this.flush();
  }
  reset(): void {
    this.pending.clear();
    this.inFlight = undefined;
    this.sent.clear();
    for (const waiter of this.waiters) waiter.finish();
  }
  /** Keep the existing first-reply paint barrier behind actual IPC publication.
   * Its bounded wait must never make an unresponsive UI stop execution. */
  whenSent({ sessionId, sequence }: AgentState): Promise<void> {
    const key = sessionId ?? "";
    if ((this.sent.get(key) ?? -1) >= sequence) return Promise.resolve();
    return new Promise((resolve) => {
      const waiter = {
        key,
        sequence,
        finish: () => {
          clearTimeout(timer);
          this.waiters.delete(waiter);
          resolve();
        },
      };
      const timer = setTimeout(waiter.finish, 250);
      this.waiters.add(waiter);
    });
  }
  private flush(): void {
    if (this.inFlight) return;
    const next = this.pending.entries().next();
    if (next.done) return;
    const [key, state] = next.value;
    this.pending.delete(key);
    const id = randomUUID();
    this.inFlight = id;
    try {
      this.send(state, id);
      this.sent.set(key, state.sequence);
      for (const waiter of this.waiters)
        if (waiter.key === key && waiter.sequence <= state.sequence)
          waiter.finish();
    } catch {
      this.reset();
    }
    // No timeout retry: an unresponsive Renderer must not accumulate IPCs.
    // Navigation resets credit; subscriptions republish current facts.
  }
}
