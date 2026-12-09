import { Worker } from 'node:worker_threads';
import { DiagnosticsError } from '../../shared/diagnostics';
import { diagnosticsClearSessionSchema, sharedDiagnosticsReadSchema, sharedDiagnosticsResultSchema,
  type DiagnosticsClearSession, type DiagnosticsClearSessionResult,
  type SharedDiagnosticsRead, type SharedDiagnosticsResult } from '../../shared/diagnostics-ui';
import type { DiagnosticsService } from './service';

export interface DiagnosticsUiReaderOptions {
  readonly root: string;
  /** Existing packaged diagnostics reader-worker.js. */
  readonly workerUrl: URL;
  readonly service: Pick<DiagnosticsService, 'clearSession'>;
}

/** Trusted-window IPC must authenticate its sender before entering this capability. */
export class DiagnosticsUiReader {
  private readonly workers = new Set<Worker>();
  private closed = false;
  constructor(private readonly options: DiagnosticsUiReaderOptions) {}

  async read(input: SharedDiagnosticsRead): Promise<SharedDiagnosticsResult> {
    const command = sharedDiagnosticsReadSchema.parse(input);
    if (this.closed) throw new DiagnosticsError('writer_unavailable');
    if (this.workers.size >= 4) throw new DiagnosticsError('busy');
    const worker = new Worker(this.options.workerUrl, { workerData: { root: this.options.root } });
    this.workers.add(worker);
    try {
      return await new Promise<SharedDiagnosticsResult>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('diagnostics_reader_timeout')), 10_000);
        const settle = (error?: Error, result?: SharedDiagnosticsResult) => {
          clearTimeout(timer);
          if (error) reject(error);
          else if (result) resolve(result);
        };
        worker.on('error', (error) => settle(error));
        worker.on('exit', (code) => settle(new Error(`diagnostics_reader_exited:${code}`)));
        worker.on('message', (message: unknown) => {
          if (!message || typeof message !== 'object') { settle(new Error('diagnostics_reader_invalid_response')); return; }
          if ('error' in message) {
            settle(new Error(`diagnostics_reader:${String(message.error)}`));
          } else if ('ready' in message && message.ready === true) {
            worker.postMessage({ id: 1, catalog: command });
          } else if ('id' in message && message.id === 1 && 'result' in message) {
            try { settle(undefined, sharedDiagnosticsResultSchema.parse(message.result)); }
            catch (error) { settle(error instanceof Error ? error : new Error('diagnostics_reader_invalid_response')); }
          }
        });
      });
    } finally {
      this.workers.delete(worker);
      await worker.terminate();
    }
  }

  async clearSession(input: DiagnosticsClearSession): Promise<DiagnosticsClearSessionResult> {
    const command = diagnosticsClearSessionSchema.parse(input);
    if (this.closed) throw new DiagnosticsError('writer_unavailable');
    await this.options.service.clearSession(command.sessionId);
    return { ok: true };
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.workers].map((worker) => worker.terminate()));
    this.workers.clear();
  }
}
