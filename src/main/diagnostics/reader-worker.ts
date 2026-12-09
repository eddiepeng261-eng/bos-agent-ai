import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DiagnosticsError, type DiagnosticsPageRequest } from '../../shared/diagnostics';
import { DiagnosticsReader } from './reader';
import type { SharedDiagnosticsRead } from '../../shared/diagnostics-ui';

if (!parentPort) throw new Error('diagnostics reader requires worker');
const port = parentPort;
let reader: DiagnosticsReader | undefined;
try {
  const data: unknown = workerData;
  if (!data || typeof data !== 'object' || !('root' in data) || typeof data.root !== 'string' || !data.root) throw new DiagnosticsError('invalid');
  const path = join(data.root, 'diagnostics-v1.sqlite');
  if (!existsSync(path)) throw new DiagnosticsError('missing');
  // Online and unclean WAL sources must retain SQLite's normal locking and WAL visibility.
  reader = new DiagnosticsReader(new DatabaseSync(path, { readOnly: true }));
  port.on('message', (request: { id: number; page: DiagnosticsPageRequest } | { id: number; catalog: SharedDiagnosticsRead } | { id: number; close: true }) => {
    try {
      if ('close' in request) { reader!.close(); port.postMessage({ id: request.id, closed: true }); port.close(); }
      else if ('catalog' in request) port.postMessage({ id: request.id, result: reader!.catalog(request.catalog) });
      else port.postMessage({ id: request.id, page: reader!.page(request.page) });
    } catch (error) {
      port.postMessage({ id: request.id, error: error instanceof DiagnosticsError ? error.code : 'unknown',
        message: error instanceof DiagnosticsError && error.message === 'cleared' ? 'cleared' : undefined });
    }
  });
  port.postMessage({ ready: true });
} catch (error) {
  port.postMessage({ error: error instanceof DiagnosticsError ? error.code : 'unknown' }); port.close();
}
