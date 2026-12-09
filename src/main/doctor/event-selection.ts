import type { DiagnosticsEvent } from "../../shared/diagnostics";
import type { DiagnosticFailureReference } from "../../shared/application-errors";
import { matchesDiagnosticFailure } from "../../shared/application-errors";
import { isDiagnosticFailureEvent } from "../../shared/diagnostic-failure-events";
import { evidenceEventsCorrelated } from "../diagnostics/evidence-investigation";

type Entry = { event: DiagnosticsEvent; size: number };
type Context = Entry & { distance: number };
const sizeOf = (event: DiagnosticsEvent) => Buffer.byteLength(JSON.stringify(event)) + 1;

/** Bounded selection shared by pagination and package-capacity recovery.
 * Priorities: explicit fault, other failures, linked context, normal traffic. */
export class DoctorEventSelection {
  readonly issues = new Set<string>();
  private readonly buckets = Array.from({ length: 4 }, () => new Map<string, Entry>());
  private readonly contexts = new Map<string, Context[]>();
  private bytes = 0;
  private contextBytes = 0;
  private contextOwners?: DiagnosticsEvent[];
  private normalFloor?: number;

  constructor(private readonly budget: number, private readonly reference?: DiagnosticFailureReference) {}

  failure(event: DiagnosticsEvent): void {
    if (!isDiagnosticFailureEvent(event)) return;
    const priority = this.reference && matchesDiagnosticFailure(event, this.reference) ? 0 : 1;
    this.offer(event, priority);
  }

  reserve(event: DiagnosticsEvent): boolean {
    this.offer(event, 2);
    return this.buckets.some(bucket => bucket.has(event.eventId));
  }

  normal(event: DiagnosticsEvent): void {
    if (this.buckets.some(bucket => bucket.has(event.eventId))) return;
    // Once a descending tail cannot fit, do not backfill its gap with older rows.
    if (this.normalFloor !== undefined && event.eventSeq <= this.normalFloor) { this.omitted(3); return; }
    this.offer(event, 3);
    if (!this.buckets[3].has(event.eventId)) this.normalFloor = event.eventSeq;
  }

  contextAndNormal(event: DiagnosticsEvent): void {
    if (isDiagnosticFailureEvent(event)) return;
    if (event.name === "diagnostics.loss") { this.offer(event, 2); return; }
    const size = sizeOf(event);
    if (size <= Math.min(this.budget, 64 * 1024)) {
      // Bound correlation work, not the number of failures that fit the export.
      this.contextOwners ??= [
        ...this.buckets[0].values(),
        ...[...this.buckets[1].values()].sort((a, b) => b.event.eventSeq - a.event.eventSeq).slice(0, 64),
      ].map(entry => entry.event);
      if (this.buckets[1].size > 64) this.issues.add("export_context_omitted");
      for (const failure of this.contextOwners) {
        if (!evidenceEventsCorrelated(event, failure)) continue;
        const list = this.contexts.get(failure.eventId) ?? [];
        if (list.some(item => item.event.eventId === event.eventId)) continue;
        const distance = event.name === "host.reply_sync" ? -1 : Math.abs(event.eventSeq - failure.eventSeq);
        const worst = list.length === 6 ? list[list.length - 1] : undefined;
        if (worst && distance >= worst.distance) {
          this.issues.add("export_context_omitted"); continue;
        }
        const nextBytes = this.contextBytes + size - (worst?.size ?? 0);
        if (nextBytes > Math.min(this.budget, 512 * 1024)) {
          this.issues.add("export_context_omitted"); continue;
        }
        if (worst) { list.pop(); this.issues.add("export_context_omitted"); }
        list.push({ event, size, distance });
        list.sort((a, b) => a.distance - b.distance || a.event.eventSeq - b.event.eventSeq);
        this.contextBytes = nextBytes;
        this.contexts.set(failure.eventId, list);
      }
    }
    this.normal(event);
  }

  finish(): DiagnosticsEvent[] {
    const contexts = [...this.contexts.values()].flat()
      .sort((a, b) => a.distance - b.distance || b.event.eventSeq - a.event.eventSeq);
    for (const item of contexts) this.offer(item.event, 2);
    return this.buckets.flatMap(bucket => [...bucket.values()].map(item => item.event))
      .sort((a, b) => a.eventSeq - b.eventSeq);
  }

  private omitted(priority: number): void {
    this.issues.add("export_event_budget");
    if (priority <= 1) this.issues.add("export_failures_omitted");
    if (priority === 2) this.issues.add("export_context_omitted");
  }

  private remove(priority: number, id: string): void {
    const bucket = this.buckets[priority], entry = bucket.get(id);
    if (!entry) return;
    this.bytes -= entry.size;
    bucket.delete(id);
    this.omitted(priority);
  }

  private offer(event: DiagnosticsEvent, priority: number): void {
    for (let old = 0; old < this.buckets.length; old++) {
      const existing = this.buckets[old].get(event.eventId);
      if (!existing) continue;
      if (old > priority) {
        this.buckets[old].delete(event.eventId);
        this.buckets[priority].set(event.eventId, existing);
      }
      return;
    }
    const size = sizeOf(event);
    if (size > this.budget) { this.omitted(priority); return; }
    const victims: Array<[number, Entry]> = [];
    let available = this.budget - this.bytes;
    for (let old = 3; old >= priority && available < size; old--) {
      for (const entry of this.buckets[old].values()) {
        // Contexts are offered nearest-first; later ones cannot displace them.
        if (old === priority && (priority === 2 || entry.event.eventSeq >= event.eventSeq)) continue;
        victims.push([old, entry]); available += entry.size;
        if (available >= size) break;
      }
    }
    if (available < size) { this.omitted(priority); return; }
    for (const [old, entry] of victims) this.remove(old, entry.event.eventId);
    this.buckets[priority].set(event.eventId, { event, size });
    this.bytes += size;
  }
}

export function selectDoctorEvents(events: readonly DiagnosticsEvent[], budget: number, reference?: DiagnosticFailureReference) {
  const selection = new DoctorEventSelection(budget, reference);
  const ordered = [...events].sort((a, b) => a.eventSeq - b.eventSeq);
  for (const event of ordered) selection.failure(event);
  for (const event of ordered) selection.contextAndNormal(event);
  return { events: selection.finish(), issues: selection.issues };
}
