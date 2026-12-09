import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { SharedDiagnosticsRead } from '../../shared/diagnostics-ui';
import { desktopApi } from '../desktop-api';

export const diagnosticsQueryKeys = {
  all: ['diagnostics-ui'] as const,
  boots: ['diagnostics-ui', 'boots'] as const,
  sessions: (appBootId: string | null, watermark: number) => ['diagnostics-ui', 'sessions', appBootId, watermark] as const,
  events: (resource: DiagnosticsEventResource | null) => ['diagnostics-ui', 'events', resource] as const,
};
export interface DiagnosticsEventResource {
  readonly appBootId: string;
  readonly watermark: number;
  readonly sessionId?: string;
}
async function readDiagnostics(command: SharedDiagnosticsRead) {
  const read = desktopApi().diagnosticsRead;
  if (!read) throw new Error('Debugger is available only in debug builds');
  return read(command);
}
export function diagnosticsBootsQuery() {
  return queryOptions({
    queryKey: diagnosticsQueryKeys.boots,
    queryFn: async () => {
      const result = await readDiagnostics({ action: 'boots' });
      if (result.action !== 'boots') throw new Error('Invalid diagnostics boots response');
      return result;
    },
    networkMode: 'always', retry: false, staleTime: 30_000, gcTime: 0,
  });
}
export function diagnosticsSessionsQuery(appBootId: string | null, watermark: number) {
  return infiniteQueryOptions({
    queryKey: diagnosticsQueryKeys.sessions(appBootId, watermark),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      if (!appBootId) throw new Error('Select an application boot');
      const result = await readDiagnostics({ action: 'sessions', appBootId, watermark, afterSessionId: pageParam });
      if (result.action !== 'sessions') throw new Error('Invalid diagnostics sessions response');
      return result;
    },
    getNextPageParam: (page) => page.nextSessionId,
    enabled: appBootId !== null,
    networkMode: 'always', retry: false, staleTime: 30_000, gcTime: 0,
  });
}
export function diagnosticsEventsQuery(resource: DiagnosticsEventResource | null) {
  return infiniteQueryOptions({
    queryKey: diagnosticsQueryKeys.events(resource),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      if (!resource) throw new Error('Select an application boot');
      const result = await readDiagnostics({ action: 'events', ...resource, cursor: pageParam });
      if (result.action !== 'events') throw new Error('Invalid diagnostics events response');
      return result;
    },
    getNextPageParam: (page) => page.cursor,
    enabled: resource !== null,
    networkMode: 'always', retry: false, staleTime: 30_000, gcTime: 0,
  });
}
