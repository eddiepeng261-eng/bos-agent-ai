import { Worker } from 'node:worker_threads';
export interface EventCapture { from: number; to: number; limited: boolean; empty: boolean }
export function snapshotEvents(workerUrl: URL, database: string, boot: string, to: number, target: string, previous: boolean): Promise<EventCapture> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, { workerData: { database, boot, to, target, previous } });
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error('events_timeout')); }, 5000);
    worker.once('message', (result) => { clearTimeout(timer); if (result.ok) resolve(result); else reject(new Error('events_unavailable')); });
    worker.once('error', () => { clearTimeout(timer); reject(new Error('events_unavailable')); });
    worker.once('exit', code => { clearTimeout(timer); reject(new Error(`events_worker_exit_${code}`)); });
  });
}
