import { randomUUID } from "node:crypto";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";

/** Tracks only observed message boundaries within one process generation. */
export class SubagentMessageIdentity {
  private readonly active = new Map<string, string | null>();

  tag(event: BosagentRuntimeEvent): BosagentRuntimeEvent {
    if (event.type !== "runtime.subagent-stream" || event.event.type !== "runtime.message" || event.event.role !== "assistant") return event;
    const {phase} = event.event;
    if (phase === "start") {
      if (this.active.has(event.nativeId)) this.active.set(event.nativeId, null);
      else if (this.active.size < 4096) this.active.set(event.nativeId, randomUUID());
    }
    const sourceMessageId = this.active.get(event.nativeId);
    if (phase === "end") this.active.delete(event.nativeId);
    return sourceMessageId ? {...event, sourceMessageId} : event;
  }
}
