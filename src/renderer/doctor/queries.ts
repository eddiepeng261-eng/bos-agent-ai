import { queryOptions } from "@tanstack/react-query";
import type {
  DoctorRead,
  DoctorReadResult,
} from "../../shared/doctor";
import type { DiagnosticsName } from "../../shared/diagnostics";

export type DoctorEventsQueryKey = readonly [
  "doctor",
  "events",
  {
    readonly caseId: string;
    readonly evidenceId: string;
    readonly caseRevision: number;
    readonly filterName: string | null;
    readonly cursor: string | null;
  },
];

export function doctorEventsKey(
  caseId: string,
  evidenceId: string,
  caseRevision: number,
  filterName?: DiagnosticsName,
  cursor?: string,
): DoctorEventsQueryKey {
  return [
    "doctor",
    "events",
    {
      caseId,
      evidenceId,
      caseRevision,
      filterName: filterName ?? null,
      cursor: cursor ?? null,
    },
  ];
}

export function doctorEventsQueryOptions(
  doctorRead: (read: DoctorRead) => Promise<DoctorReadResult>,
  caseId: string,
  evidenceId: string,
  caseRevision: number,
  filterName?: DiagnosticsName,
  cursor?: string,
) {
  return queryOptions<
    DoctorReadResult,
    Error,
    DoctorReadResult,
    DoctorEventsQueryKey
  >({
    queryKey: doctorEventsKey(caseId, evidenceId, caseRevision, filterName, cursor),
    enabled: Boolean(caseId && evidenceId),
    queryFn: async ({ signal }) => {
      if (signal.aborted) throw new Error("Aborted");
      const result = await doctorRead({
        action: "events", application: true,
        caseId,
        ...(filterName ? { name: filterName } : {}),
        ...(cursor ? { cursor } : {}),
      });
      if (signal.aborted) throw new Error("Aborted");
      return result;
    },
    networkMode: "always",
    retry: false,
    gcTime: 5 * 60 * 1000,
  });
}

export function doctorArchiveQueryOptions(
  doctorRead: (read: DoctorRead) => Promise<DoctorReadResult>,
  revision: number,
  cursor?: string,
) {
  return queryOptions({
    queryKey: ['doctor', 'archive', { revision, cursor: cursor ?? null }] as const,
    queryFn: async ({ signal }) => {
      if (signal.aborted) throw new Error('Aborted');
      const result = await doctorRead({ action: 'archive', ...(cursor ? { cursor } : {}) });
      if (signal.aborted) throw new Error('Aborted');
      if (result.type !== 'archive') throw new Error('Archive unavailable');
      return result;
    },
    networkMode: 'always', retry: false, staleTime: 0, gcTime: 5 * 60 * 1000,
  });
}
