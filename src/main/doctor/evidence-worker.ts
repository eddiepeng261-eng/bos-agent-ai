import { captureDiagnosticErrorChain, type DiagnosticErrorFact } from '../../shared/diagnostics-failure.js';
import { buildDoctorEvidence } from './build-evidence.js';
import type { DoctorNativeResource } from './native-evidence.js';
import type { DoctorDiagnosticSources } from './native-diagnostics.js';
import { parentPort } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { EvidenceError } from '../../shared/diagnostics-evidence.js';
import type { CreateEvidenceBundleInput, EvidenceBundleResult } from '../../shared/diagnostics-evidence.js';
import { DOCTOR_WORKFLOW_LIMITS, type DoctorDetailGrant } from '../../shared/doctor-workflow.js';
import { EvidenceDirectory, type EvidenceReadRuntime } from '../diagnostics/evidence-file.js';

export interface DoctorEvidenceJob {
  readonly input: CreateEvidenceBundleInput;
  readonly attachments: readonly { readonly id: string; readonly name: string; readonly mimeType: string; readonly path: string; readonly bytes: number }[];
  readonly resources: readonly DoctorNativeResource[];
  readonly detailGrant: DoctorDetailGrant | null;
  readonly stagedBytes: number;
  readonly sopText?: string;
  readonly safeReadRuntime?: EvidenceReadRuntime;
  readonly diagnosticSources?: DoctorDiagnosticSources;
  readonly includesSessionHistory?: boolean;
}

/** Internal Main-owned job; selected paths never come from Renderer commands. */
export interface DoctorImageReadJob {
  readonly kind: 'read-images';
  readonly paths: readonly string[];
  readonly privateRoot: string;
  readonly availableBytes: number;
  readonly safeReadRuntime?: EvidenceReadRuntime;
}
export type DoctorWorkerJob = DoctorEvidenceJob | DoctorImageReadJob;
export type DoctorWorkerSuccess =
  | { readonly ok: true; readonly images: readonly Uint8Array[] }
  | { readonly ok: true; readonly zip: Uint8Array; readonly sha256: string; readonly manifest: EvidenceBundleResult['manifest']; readonly preview: EvidenceBundleResult['preview']; readonly details: string | null };
export type DoctorWorkerResult = DoctorWorkerSuccess | { readonly ok: false; readonly code: string; readonly errorChain?: readonly DiagnosticErrorFact[] };
parentPort?.once('message', async (job: DoctorWorkerJob) => {
  try {
    if ('kind' in job) {
      if (job.paths.length > DOCTOR_WORKFLOW_LIMITS.attachments) throw new Error('attachment_capacity');
      const images: Uint8Array[] = [];
      let total = 0;
      for (const path of job.paths) {
        const within = relative(job.privateRoot, path);
        if (!isAbsolute(within) && within !== '..' && !within.startsWith(`..${sep}`)) throw new Error('unauthorized');
        // The fixed helper traverses every directory with O_NOFOLLOW and pins
        // its identity. A parent swapped after Main's realpath fails closed.
        let data: Buffer;
        try { data = EvidenceDirectory.open(dirname(path), job.safeReadRuntime).read(basename(path), DOCTOR_WORKFLOW_LIMITS.attachmentBytes); }
        catch (error) {
          if (error instanceof EvidenceError && error.code === 'unpack_budget_exceeded') throw new Error('attachment_capacity');
          throw error;
        }
        total += data.byteLength;
        if (!data.byteLength || total > job.availableBytes || total > DOCTOR_WORKFLOW_LIMITS.attachmentsBytes) throw new Error('attachment_capacity');
        images.push(data);
      }
      parentPort?.postMessage({ ok: true, images });
      return;
    }
    const attachments = [];
    for (const item of job.attachments) {
      const handle = await open(item.path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size !== item.bytes || info.size > DOCTOR_WORKFLOW_LIMITS.attachmentBytes) throw new Error('invalid');
        const data = await handle.readFile();
        // Explicitly selected attachments are exported unchanged. Credential
        // patterns cannot reliably classify binary data or visual content.
        attachments.push({ id: item.id, name: item.name, mimeType: item.mimeType, data, authorized: true });
      } finally { await handle.close(); }
    }
    const result = await buildDoctorEvidence(job, attachments);
    parentPort?.postMessage({ ok: true, zip: result.zipBuffer, sha256: createHash('sha256').update(result.zipBuffer).digest('hex'), manifest: result.manifest, preview: result.preview,
      details: result.preview.authorizedContent.details.length ? result.preview.authorizedContent.details.map(item => item.text).join('\n\n') : null });
  } catch (error) {
    const code = error instanceof EvidenceError && error.code === 'unpack_budget_exceeded' ? 'capacity'
      : error instanceof Error && ['capacity', 'attachment_capacity', 'invalid', 'missing', 'unauthorized'].includes(error.message) ? error.message : 'unavailable';
    parentPort?.postMessage({ ok: false, code, errorChain: captureDiagnosticErrorChain(error) });
  } finally { parentPort?.close(); }
});
