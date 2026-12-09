export interface ComputerTimingRecord {
  operationId: string; operation: string; runId: string | null; generation: number; sequence: number;
  toolCallId?: string; phase: 'prepare' | 'execute' | 'probe'; startedAt: number; durationMs: number;
  outcome: 'returned' | 'failed' | 'cancelled' | 'unknown';
}
export function timeComputerEntry(enter: (...args: any[]) => Promise<{ signal: AbortSignal; finish(): void }>, context: () => unknown): (...args: any[]) => Promise<{ signal: AbortSignal; finish(): void }>;
export function timeComputerProbe<T extends (...args: any[]) => Promise<unknown>>(probe: T): T;
export function noteComputerResult(params: unknown, result: unknown): void;
export function computerTimings(): { producerId: string; records: ComputerTimingRecord[]; droppedCount: number };
