import { z } from 'zod';
import type { HostDiagnosticsAdapter } from '../diagnostics/host-adapter.js';
import { diagnosticsOperationReference, diagnosticsRunReference, diagnosticsSessionReference, diagnosticsToolReference, diagnosticsReference } from '../diagnostics/omp-adapter.js';
import { validateComputerOperation, type ComputerOperationFields } from '../../shared/diagnostics-performance.js';

const timingSchema = z.object({
  operationId: z.string().uuid(), operation: z.string().max(32), runId: z.string().uuid(),
  generation: z.number().int().nonnegative(), sequence: z.number().int().positive(),
  toolCallId: z.string().min(1).max(256).optional(), phase: z.enum(['prepare', 'execute', 'probe']),
  outcome: z.enum(['returned', 'failed', 'cancelled', 'unknown']), startedAt: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
}).strict();
const snapshotSchema = z.object({ producerId: z.string().uuid(), droppedCount: z.number().int().nonnegative(),
  records: z.array(timingSchema).max(128) }).strict();

/** Consumes the bounded runtime timing snapshot only after the existing status RPC.
 * No extra poll, no business retry and no inference from the host's current run. */
class ComputerTimings {
  private readonly cursors = new Map<string, number>();
  observe(sessionId: string, generation: string, result: unknown, diagnostics: HostDiagnosticsAdapter): void {
    if (!result || typeof result !== 'object' || !('timings' in result)) return;
    const parsed = snapshotSchema.safeParse(result.timings);
    if (!parsed.success) return;
    const snapshot = parsed.data, key = `${sessionId}:${snapshot.producerId}`;
    if (!this.cursors.has(key) && this.cursors.size >= 64) this.cursors.delete(this.cursors.keys().next().value!);
    let cursor = this.cursors.get(key) ?? 0;
    for (const item of snapshot.records) {
      if (item.sequence <= cursor) continue;
      const fields: ComputerOperationFields = {
        operationRef: diagnosticsOperationReference(item.operationId), operation: item.operation as ComputerOperationFields['operation'],
        ...(item.toolCallId ? { toolCallId: diagnosticsToolReference(item.toolCallId, generation) } : {}),
        phase: item.phase, outcome: item.outcome, startedAt: item.startedAt, durationMs: item.durationMs, droppedCount: snapshot.droppedCount,
      };
      validateComputerOperation(fields as unknown as Record<string, unknown>);
      if (!diagnostics.recordComputerOperation({ sessionId: diagnosticsSessionReference(sessionId),
        runId: diagnosticsRunReference(item.runId), processGeneration: diagnosticsReference("process", generation), generation: item.generation, hostOperationId: fields.operationRef }, fields)) break;
      cursor = item.sequence;
      this.cursors.set(key, cursor);
    }
  }
}

const observers = new WeakMap<HostDiagnosticsAdapter, ComputerTimings>();
export function recordComputerTimings(result: unknown, sessionId: string, generation: string, diagnostics?: HostDiagnosticsAdapter): void {
  if (!diagnostics) return;
  try {
    let observer = observers.get(diagnostics);
    if (!observer) { observer = new ComputerTimings(); observers.set(diagnostics, observer); }
    observer.observe(sessionId, generation, result, diagnostics);
  } catch { /* Metadata must never alter an RPC response. */ }
}
