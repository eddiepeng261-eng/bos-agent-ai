import { z } from 'zod';

const processSignals = ['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGILL', 'SIGFPE',
  'SIGHUP', 'SIGQUIT', 'SIGTRAP', 'SIGPIPE', 'SIGSYS', 'SIGXCPU', 'SIGXFSZ'] as const;
export function diagnosticProcessSignal(value: unknown): typeof processSignals[number] | undefined {
  return processSignals.find(signal => signal === value);
}
export const processLifecycleSchema = z.object({
  phase: z.enum(['spawned', 'ready', 'stop_requested', 'signal_sent', 'exit_confirmed', 'stop_returned', 'timeout', 'interrupted']),
  outcome: z.enum(['succeeded', 'failed', 'cancelled', 'outcome_unknown']),
  signal: z.enum(processSignals).optional(),
  exitCode: z.number().int().safe().optional(),
  stderrBytes: z.number().int().nonnegative().safe().optional(),
}).strict().readonly();
export type ProcessLifecycleFields = z.infer<typeof processLifecycleSchema>;
export function encodeProcessLifecycle(f: ProcessLifecycleFields): ProcessLifecycleFields {
  return { phase: f.phase, outcome: f.outcome, ...(f.signal ? { signal: f.signal } : {}),
    ...(f.exitCode !== undefined ? { exitCode: f.exitCode } : {}), ...(f.stderrBytes !== undefined ? { stderrBytes: f.stderrBytes } : {}) };
}
