import type { UtilityProcess } from 'electron';
import { DoctorWorkflowError } from '../../shared/doctor-workflow.js';

export interface AtomicEvidenceSaveRequest {
  readonly source: string;
  readonly destination: string;
  readonly privateRoot: string;
  readonly expectedBytes: number;
  readonly sha256: string;
}
export interface AtomicEvidenceSaveControl {
  readonly signal: AbortSignal;
  /** Revalidate case/preview/generation, then reserve the non-cancellable commit. */
  readonly authorizeCommit: () => Promise<void>;
}
export type AtomicEvidenceSave = (request: AtomicEvidenceSaveRequest, control: AtomicEvidenceSaveControl) => Promise<string>;

/** Main supplies utilityProcess.fork with the fixed packaged entry. No renderer paths or executable choice. */
export function createAtomicEvidenceSave(fork: (entry: string) => UtilityProcess, entry: string): AtomicEvidenceSave {
  return (request, control) => new Promise<string>((resolve, reject) => {
    if (control.signal.aborted) { reject(new DoctorWorkflowError('cancelled')); return; }
    const child = fork(entry);
    let result: string | DoctorWorkflowError | undefined;
    let ready = false, aborting = false;
    const abort = () => {
      aborting = true;
      try { child.postMessage({ type: 'abort' }); }
      catch { /* The exit handler owns settlement if the process has already stopped. */ }
    };
    control.signal.addEventListener('abort', abort, { once: true });
    child.once('error', () => {
      if (!result) result = new DoctorWorkflowError('unavailable');
    });
    child.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object' || !('type' in message)) return;
      if (message.type === 'ready' && !ready) {
        ready = true;
        void (async () => {
          try {
            if (aborting || control.signal.aborted) return;
            await control.authorizeCommit();
            if (aborting || control.signal.aborted) return;
            child.postMessage({ type: 'commit' });
          } catch (error) {
            result = error instanceof DoctorWorkflowError ? error : new DoctorWorkflowError('unavailable');
            abort();
          }
        })();
      } else if (message.type === 'saved' && 'path' in message && typeof message.path === 'string') result = message.path;
      else if (message.type === 'error' && !result) {
        const code = 'code' in message ? message.code : '';
        result = new DoctorWorkflowError(code === 'capacity' || code === 'conflict' || code === 'invalid' || code === 'unauthorized' || code === 'cancelled' ? code : 'unavailable');
      }
    });
    child.once('exit', () => {
      control.signal.removeEventListener('abort', abort);
      if (typeof result === 'string') resolve(result);
      else reject(result ?? new DoctorWorkflowError(aborting ? 'cancelled' : 'unavailable'));
    });
    child.postMessage({ type: 'prepare', request });
  });
}
