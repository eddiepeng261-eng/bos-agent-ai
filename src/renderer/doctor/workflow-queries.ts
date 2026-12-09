import { queryOptions } from '@tanstack/react-query';
import type { DoctorWorkflowRead, DoctorWorkflowReadResult } from '../../shared/doctor-workflow';
import type { DoctorAgentReportRead, DoctorAgentReportReadResult } from '../../shared/doctor-agent-bridge';
export function doctorPreviewQueryOptions(
  read: (request: DoctorWorkflowRead) => Promise<DoctorWorkflowReadResult>,
  caseId: string, evidenceId: string | null, previewId: string | null, authorizationRevision: number,
) {
  return queryOptions({
    queryKey: ['doctor', 'preview', { caseId, evidenceId, previewId, authorizationRevision }] as const,
    enabled: previewId !== null,
    queryFn: async ({ signal }) => {
      if (!previewId || signal.aborted) throw new Error('Aborted');
      const result = await read({ action: 'preview', previewId, authorizationRevision });
      if (signal.aborted) throw new Error('Aborted');
      return result;
    },
    networkMode: 'always', retry: false, staleTime: 0, gcTime: 0,
  });
}
export function doctorImageQueryOptions(
  read: (request: DoctorWorkflowRead) => Promise<DoctorWorkflowReadResult>,
  caseId: string, attachmentId: string | null,
) {
  return queryOptions({
    queryKey: ['doctor', 'attachment', { caseId, attachmentId }] as const,
    enabled: attachmentId !== null,
    queryFn: async ({ signal }) => {
      if (!attachmentId || signal.aborted) throw new Error('Aborted');
      const result = await read({ action: 'attachment', caseId, attachmentId });
      if (signal.aborted) throw new Error('Aborted');
      return result;
    },
    networkMode: 'always', retry: false, staleTime: 0, gcTime: 0,
  });
}

export function doctorTriageReportQueryOptions(
  read: (request: DoctorAgentReportRead) => Promise<DoctorAgentReportReadResult>,
  caseId: string | null, reportRevision: string | number,
) {
  return queryOptions({
    queryKey: ['doctor', 'triage-report', { caseId, reportRevision }] as const,
    enabled: caseId !== null,
    queryFn: async ({ signal }) => {
      if (!caseId || signal.aborted) throw new Error('Aborted');
      const result = await read({ caseId });
      if (signal.aborted) throw new Error('Aborted');
      return result;
    },
    networkMode: 'always', retry: false, staleTime: 0, gcTime: 0,
  });
}
