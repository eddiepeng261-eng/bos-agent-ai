import { parentPort, workerData } from 'node:worker_threads';
import { DiagnosticsError } from '../../shared/diagnostics';
import { DiagnosticsWriter, type WriterOptions } from './writer';
import type { WriterBatch } from './recorder';

export type WriterRequest = ({ readonly type: 'append' } & WriterBatch) |
  { readonly type: 'close'; readonly requestId: number; readonly seal: boolean } |
  { readonly type: 'clear'; readonly requestId: number; readonly sessionId: string };
export type WriterResponse = { readonly type: 'ready' } |
  { readonly type: 'ack'; readonly batchId: number; readonly watermark: number } |
  { readonly type: 'closed' | 'cleared'; readonly requestId: number; readonly physicalBytes: number } |
  { readonly type: 'failed'; readonly code: DiagnosticsError['code'] };

if (!parentPort) throw new Error('diagnostics writer requires worker');
const port = parentPort;
function classifyError(error: unknown): DiagnosticsError['code'] {
  if (error instanceof DiagnosticsError) return error.code;
  if (error && typeof error === 'object' &&
      (('code' in error && error.code === 'ENOSPC') || ('errcode' in error && error.errcode === 13)))
    return 'capacity';
  return 'writer_unavailable';
}
let writer: DiagnosticsWriter;
try {
  writer = new DiagnosticsWriter(workerData as WriterOptions);
  port.postMessage({ type: 'ready' } satisfies WriterResponse);
  port.on('message', (request: WriterRequest) => {
    try {
      if (request.type === 'append') {
        const result = writer.append(request.events);
        port.postMessage({ type: 'ack', batchId: request.batchId, watermark: result.watermark } satisfies WriterResponse);
      } else if (request.type === 'clear') {
        writer.clearSession(request.sessionId);
        port.postMessage({ type: 'cleared', requestId: request.requestId, physicalBytes: writer.physicalBytes() } satisfies WriterResponse);
      } else if (request.type === 'close') {
        writer.close(request.seal);
        port.postMessage({ type: 'closed', requestId: request.requestId, physicalBytes: writer.physicalBytes() } satisfies WriterResponse);
        port.close();
      } else throw new DiagnosticsError('invalid');
    } catch (error) {
      const code = classifyError(error);
      port.postMessage({ type: 'failed', code } satisfies WriterResponse);
      // No further writes after uncertain commit or protocol failure. Do not seal this boot.
      try {
        // A capacity failure may still permit a bounded, unsealed close for offline reading.
        if (code === 'capacity') writer.close(false);
        else writer.db.close();
      } catch { try { writer.db.close(); } catch { /* Preserve the original failure and unsealed source. */ } }
      port.close();
    }
  });
} catch (error) {
  port.postMessage({ type: 'failed', code: classifyError(error) } satisfies WriterResponse);
  port.close();
}
