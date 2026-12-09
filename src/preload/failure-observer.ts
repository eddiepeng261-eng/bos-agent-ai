import { applicationDiagnosticsBridge } from './application-diagnostics.js';
import { failureReference, localFailureReport } from '../shared/local-failure-report.js';
import { ensureUserFacingError, UserFacingError } from '../shared/user-error.js';

/** Observe bridge-local validation/invocation failures without patching ipcRenderer or retrying commands. */
export function observePreloadFailures<T extends object>(bridge: T): T {
  const preserve = async (error: unknown): Promise<never> => {
    if (failureReference(error)) throw error;
    let diagnostic;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      diagnostic = await Promise.race([
        applicationDiagnosticsBridge.reportApplicationFailure(localFailureReport(error, 'preload')),
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1500); }),
      ]);
    } catch { throw error; }
    finally { clearTimeout(timer); }
    if (!diagnostic) throw error;
    throw new UserFacingError({ ...ensureUserFacingError(error, 'unknown').detail, diagnostic }, error);
  };
  return Object.fromEntries(Object.entries(bridge).map(([key, value]) => {
    // These calls must never recursively report a failed diagnostic operation.
    if (typeof value !== 'function' || /^(?:readApplicationFailures|reportApplicationFailure|diagnostics)/.test(key)) return [key, value];
    return [key, (...args: unknown[]) => {
      try {
        const result = value(...args);
        return result instanceof Promise ? result.catch(preserve) : result;
      } catch (error) {
        // Synchronous bridge methods keep their synchronous contract.
        void preserve(error).catch(() => {});
        throw error;
      }
    }];
  })) as T;
}
