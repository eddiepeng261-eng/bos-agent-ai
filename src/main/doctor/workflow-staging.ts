import type { DoctorAttachment } from '../../shared/doctor-workflow.js';

export interface StagedImage { readonly item: DoctorAttachment; readonly path: string }
export interface Prepared {
  readonly previewId: string;
  readonly incidentIds: readonly string[];
  readonly filename: string;
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly caseRevision: number;
  readonly summary: string;
  readonly note: string | null;
  readonly details: string | null;
  readonly triage: string | null;
}

