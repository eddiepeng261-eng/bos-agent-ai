import type { EvidenceManifest } from '../../shared/diagnostics-evidence.js';

export function bundleFilename(manifest: EvidenceManifest): string {
  const segment = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 32) || 'unknown';
  const environment = manifest.environment;
  const timestamp = new Date(manifest.capturedAt).toISOString().replace(/[-:.]/g, '');
  const content = [
    manifest.grants.includesNote && 'note',
    manifest.grants.includesDetails && 'details',
    manifest.grants.includesAttachments && `files${manifest.files.filter(file => file.path.startsWith('attachments/')).length}`,
    manifest.grants.includesTriage && 'triage',
  ].filter(Boolean).join('+') || 'metadata';
  return ['bosagent-report', segment(environment.buildRef), `omp${segment(environment.ompVersion)}`,
    `bun${segment(environment.bunVersion)}`, segment(environment.platform), segment(environment.arch),
    timestamp, manifest.coverage.status, content, `case-${manifest.caseId.slice(0, 8)}`,
    `e-${manifest.evidenceId}`].join('_') + '.zip';
}
