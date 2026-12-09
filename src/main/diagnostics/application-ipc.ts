import type { IpcMain, IpcMainInvokeEvent, BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { IPC_CHANNELS } from '../../shared/channels.js';
import { applicationFailuresReadSchema, applicationFailuresResultSchema, applicationFailureReportSchema } from '../../shared/application-diagnostics.js';
import type { SharedDiagnosticsRead, SharedDiagnosticsResult } from '../../shared/diagnostics-ui.js';
import { diagnosticsOperationReference } from './omp-adapter.js';
import type { HostDiagnosticsAdapter } from './host-adapter.js';
import { rendererPhoneTurnSchema } from '../../shared/phone-turn-diagnostics.js';
import { assertTrustedOmpIpcSender } from '../ipc.js';

export function registerApplicationDiagnostics(options: {
  ipc: Pick<IpcMain, 'handle'>; window(): BrowserWindow | null | undefined; appBootId: string;
  host(): HostDiagnosticsAdapter | undefined;
  flush(): Promise<boolean>;
  read(request: SharedDiagnosticsRead): Promise<SharedDiagnosticsResult>;
}) {
  const authorize = (event: IpcMainInvokeEvent) => {
    assertTrustedOmpIpcSender(event, options.window(), 'BOSAGENT_DIAGNOSTICS_UNAUTHORIZED');
  };
  options.ipc.handle(IPC_CHANNELS.diagnosticsPhoneTurn, (event, raw: unknown) => {
    authorize(event);
    const { sessionId, requestId, generation, ...fields } = rendererPhoneTurnSchema.parse(raw);
    return options.host()?.recordPhoneTurn({ sessionId, requestId, generation }, fields) ?? false;
  });
  options.ipc.handle(IPC_CHANNELS.applicationFailures, async (event, raw: unknown) => {
    authorize(event);
    const request = applicationFailuresReadSchema.parse(raw);
    const flushed = await options.flush().catch(() => false);
    const result = applicationFailuresResultSchema.parse(await options.read(request));
    return flushed ? result : { ...result, issues: [...new Set([...result.issues, 'missing' as const])] };
  });
  options.ipc.handle(IPC_CHANNELS.applicationFailureReport, (event, raw: unknown) => {
    authorize(event);
    const report = applicationFailureReportSchema.parse(raw);
    const operationId = diagnosticsOperationReference(randomUUID()), observedAt = Date.now();
    let recorded = false;
    try { recorded = options.host()?.recordFailure({ hostOperationId: operationId }, {
      boundary: report.origin, stage: report.origin, outcome: report.cancelled ? 'cancelled' : 'failed',
      reasonCode: report.reasonCode, errorChain: report.errorChain, ...(report.httpStatus ? { httpStatus: report.httpStatus } : {}),
    }) ?? false; } catch { /* The UI must retain the original error if recording is unavailable. */ }
    return { appBootId: options.appBootId, operationId, observedAt, recorded };
  });
}
