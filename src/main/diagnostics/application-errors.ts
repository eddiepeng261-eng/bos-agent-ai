import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { IPC_CHANNELS, HEALTH_CHECK_CHANNEL } from '../../shared/channels.js';
import { failureStages, type DiagnosticFailureReference } from '../../shared/application-errors.js';
import { captureDiagnosticErrorChain, classifyDiagnosticFailure, isDiagnosticCancellation } from '../../shared/diagnostics-failure.js';
import { ensureUserFacingError, parseUserFacingError, UserFacingError } from '../../shared/user-error.js';
import type { OmpConversationOptions } from '../omp/conversation-contract.js';
import type { HostDiagnosticsAdapter } from './host-adapter.js';
import type { DiagnosticsFields } from '../../shared/diagnostics.js';
import { diagnosticsOperationReference, diagnosticsReference, diagnosticsRunReference, diagnosticsSessionReference } from './omp-adapter.js';

type Operation = { id: string; observed?: DiagnosticFailureReference;
  record?: (error: unknown, stage: 'ipc' | 'ipc_result') => DiagnosticFailureReference };
const operation = new AsyncLocalStorage<Operation>();

/** Call before converting an exception into a typed fallback; keep its original cause. */
export function observeCaughtApplicationFailure(error: unknown): DiagnosticFailureReference | undefined {
  const current = operation.getStore();
  if (!current) return undefined;
  return current.observed ??= current.record?.(error, 'ipc_result');
}
export function applicationFailureResult<C extends string>(error: unknown, code: C) {
  const diagnostic = observeCaughtApplicationFailure(error);
  return { ok: false as const, code, ...(diagnostic ? { diagnostic } : {}) };
}
function isFailureResult(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const result = value as { ok?: unknown; success?: unknown; type?: unknown };
  return result.ok === false || result.success === false || ['unavailable', 'failed', 'error'].includes(String(result.type));
}
const channels = new Set<string>([...Object.values(IPC_CHANNELS), HEALTH_CHECK_CHANNEL]);
export function diagnosticOperationId(): string { return operation.getStore()?.id ?? randomUUID(); }

export function hostBoundaryRecorder(host: () => HostDiagnosticsAdapter | undefined) {
  return (...args: Parameters<typeof recordHostBoundaryFailure> extends [unknown, ...infer A] ? A : never) => recordHostBoundaryFailure(host(), ...args);
}

export function recordHostBoundaryFailure(host: HostDiagnosticsAdapter | undefined, sessionId: string,
  boundary: DiagnosticsFields['host.failure']['boundary'], outcome: DiagnosticsFields['host.failure']['outcome'],
  runId?: string, reasonCode: DiagnosticsFields['host.failure']['reasonCode'] = 'unknown', processGeneration?: string): void {
  host?.recordFailure({ sessionId: diagnosticsSessionReference(sessionId),
    ...(runId ? { runId: diagnosticsRunReference(runId) } : {}),
    ...(processGeneration ? { processGeneration: diagnosticsReference('process', processGeneration) } : {}),
  }, { boundary, outcome, reasonCode });
}

/** Explicit registration facade. Does not patch Electron, inspect request bodies or replay commands. */
export function createObservedIpc<E>(ipc: { handle(channel: string, listener: (event: E, ...args: unknown[]) => unknown): void },
  options: { appBootId: string; host(): HostDiagnosticsAdapter | undefined }) {
  return { handle(channel: string, listener: (event: E, ...args: unknown[]) => unknown): void {
    ipc.handle(channel, (event, ...args) => operation.run({ id: randomUUID() }, async () => {
      const current = operation.getStore()!;
      const operationId = diagnosticsOperationReference(diagnosticOperationId());
      const record = (error: unknown, stage: 'ipc' | 'ipc_result'): DiagnosticFailureReference => {
        let recorded = false;
        const observedAt = Date.now();
        try {
          recorded = options.host()?.recordFailure({ hostOperationId: operationId }, {
            boundary: 'ipc', stage, channel: channels.has(channel) ? channel as typeof IPC_CHANNELS[keyof typeof IPC_CHANNELS] : 'other',
            outcome: parseUserFacingError(error)?.kind === 'cancelled' || isDiagnosticCancellation(error) ? 'cancelled' : 'failed',
            ...classifyDiagnosticFailure(error), errorChain: captureDiagnosticErrorChain(error),
          }) ?? false;
        } catch { /* Preserve the original operation result when diagnostics is unavailable. */ }
        return { appBootId: options.appBootId, operationId, observedAt, recorded };
      };
      current.record = record;
      try {
        const result = await listener(event, ...args);
        // Typed result contracts stay intact; their failure is still visible in the application journal.
        if (isFailureResult(result) && !current.observed) current.observed = record(result, 'ipc_result');
        return result;
      } catch (error) {
        const diagnostic = current.observed ?? record(error, 'ipc');
        const detail = ensureUserFacingError(error, parseUserFacingError(error)?.outcome ?? 'unknown').detail;
        throw new UserFacingError({ ...detail, diagnostic }, error);
      }
    }));
  } };
}

/** Keep facts the conversation boundary already has, before the failed session can be discarded. */
export function recordConversationFailure(host: HostDiagnosticsAdapter | undefined,
  detail: Parameters<NonNullable<OmpConversationOptions['logFailure']>>[0]): void {
  try {
    const scope = { sessionId: diagnosticsSessionReference(detail.sessionId),
      hostOperationId: diagnosticsOperationReference(diagnosticOperationId()),
      ...(detail.runId ? { runId: diagnosticsRunReference(detail.runId) } : {}) };
    const stage = failureStages.find(value => value === detail.stage) ?? 'unknown';
    host?.recordFailure(scope, { boundary: 'session_start', stage,
      outcome: detail.cancelled ? 'cancelled' : 'failed',
      ...(parseUserFacingError(detail.error)?.code === 'model_unavailable'
        ? { reasonCode: 'not_found' as const } : classifyDiagnosticFailure(detail.error)),
      errorChain: captureDiagnosticErrorChain(detail.error),
      ...(detail.requestId ? { requestRef: diagnosticsReference('request', detail.requestId) } : {}) });
    if (detail.cleanupError) host?.recordFailure(scope, { boundary: 'cleanup', stage: 'stopSession', outcome: 'failed',
      ...classifyDiagnosticFailure(detail.cleanupError), errorChain: captureDiagnosticErrorChain(detail.cleanupError) });
  } catch { /* Diagnostics must not replace the business failure. */ }
}
