import { desktopApi } from './desktop-api';
import { failureReference, localFailureReport } from '../shared/local-failure-report';
import type { DesktopBridge } from '../shared/protocol';
import type { DiagnosticFailureReference } from '../shared/application-errors';

const pending = new WeakMap<object, Promise<DiagnosticFailureReference | undefined>>();
export function reportRendererFailure(error: unknown, getApi: () => DesktopBridge = desktopApi): Promise<DiagnosticFailureReference | undefined> {
  const known = failureReference(error);
  if (known) return Promise.resolve(known);
  const cached = error && typeof error === 'object' ? pending.get(error) : undefined;
  if (cached) return cached;
  const reporting = Promise.resolve().then(() => getApi().reportApplicationFailure(localFailureReport(error, 'renderer'))).catch(() => undefined);
  if (error && typeof error === 'object') pending.set(error, reporting);
  return reporting;
}

export function installRendererFailureReporting(): () => void {
  const onError = (event: ErrorEvent) => { void reportRendererFailure(event.error ?? new Error('Renderer error')); };
  const onRejection = (event: PromiseRejectionEvent) => { void reportRendererFailure(event.reason); };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => { window.removeEventListener('error', onError); window.removeEventListener('unhandledrejection', onRejection); };
}

