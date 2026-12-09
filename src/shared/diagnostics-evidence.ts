import { diagnosticFailureReferenceSchema } from './application-errors.js';
import type { ModelConnectionLogSummary } from "./model-connection-log-summary.js";
import { DESKTOP_LOG_FILE_BYTES, DESKTOP_BUNDLE_BYTES, DESKTOP_BUNDLE_FILES, isDesktopBundlePath, type DesktopEvidenceFile } from './desktop-evidence.js';
import type { EvidenceSdkLogCapture, EvidenceDetailInput, EvidenceAttachmentInput } from './evidence-resources';
import type { DiagnosticsEvent, DiagnosticsFilter } from './diagnostics';
import type { DoctorDiagnosticContext } from './doctor-diagnostic-context';
import type { EvidenceInvestigation } from './diagnostics-investigation';

export const EVIDENCE_SCHEMA_VERSION = 1;
export const EVIDENCE_MAX_UNPACK_BYTES = 128 * 1024 * 1024; // 128 MiB strict budget
export const EVIDENCE_MAX_ENTRIES = 512;
export const EVIDENCE_MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024; // 100 MiB max total attachments
export const EVIDENCE_MAX_SINGLE_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20 MiB max single attachment
export const EVIDENCE_MAX_DETAIL_BYTES = 100 * 1024;

export type EvidenceErrorCode =
  | 'unpack_budget_exceeded'
  | 'unsupported_version'
  | 'path_traversal'
  | 'duplicate_path'
  | 'symlink_not_allowed'
  | 'corrupt_zip'
  | 'checksum_mismatch'
  | 'unauthorized'
  | 'invalid_manifest'
  | 'missing_entry'
  | 'zip_bomb'
  | 'invalid_cursor'
  | 'not_found'
  | 'invalid_input';

export class EvidenceError extends Error {
  readonly code: EvidenceErrorCode;
  constructor(code: EvidenceErrorCode, message?: string) {
    super(message ? `${code}: ${message}` : code);
    this.name = 'EvidenceError';
    this.code = code;
  }
}

export function isValidDiagnosticsId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 64 && /^[a-zA-Z0-9._-]+$/.test(id);
}

export interface EvidenceFileEntry {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

export interface EvidenceEnvironment {
  readonly platform: string;
  readonly arch: string;
  readonly buildRef: string;
  readonly runtimeRef: string;
  readonly ompVersion: string;
  readonly bunVersion: string;
}

export interface EvidenceTargetObject {
  readonly kind: 'entries' | 'messages' | 'tool' | 'run';
  readonly source: 'history' | 'live';
  readonly references: readonly string[]; // opaque SHA-256 references (max 32)
  readonly confirmed: boolean;
}

export interface EvidenceScope {
  readonly kind: 'application' | 'session';
  /** New bundles always retain application events; kind/sessionRef still limit authorized native history. */
  readonly eventScope?: 'application';
  readonly failure?: import('./application-errors.js').DiagnosticFailureReference;
  readonly appBootId: string;
  readonly sessionRef?: string;
  readonly watermark?: number | null;
  readonly objects?: readonly EvidenceTargetObject[];
}

export interface EvidenceGrants {
  readonly authorizationRevision: number;
  readonly includesNote: boolean;
  readonly includesDetails: boolean;
  readonly includesAttachments: boolean;
  readonly includesTriage: boolean;
  /** Optional when reading packages created before raw session history consent existed. */
  readonly includesSessionHistory?: boolean;
  readonly detailScopes?: readonly string[];
}

export interface EvidenceSourceCoverage {
  readonly status: 'covered' | 'partial' | 'uncovered' | 'missing';
  readonly eventCount: number;
  readonly droppedCount?: number;
}

export interface EvidenceCoverage {
  readonly status: 'complete' | 'partial' | 'unavailable';
  readonly issues: readonly string[];
  readonly sources: Readonly<Record<string, EvidenceSourceCoverage>>;
}

export interface EvidenceManifest {
  readonly schemaVersion: 1;
  readonly caseId: string;
  readonly evidenceId: string;
  readonly parentEvidenceId?: string;
  readonly capturedAt: string; // ISO 8601
  readonly faultAt?: string; // ISO 8601
  readonly timezone: string;
  readonly environment: EvidenceEnvironment;
  readonly scope: EvidenceScope;
  readonly grants: EvidenceGrants;
  readonly coverage: EvidenceCoverage;
  readonly files: readonly EvidenceFileEntry[];
  readonly totalUncompressedBytes: number;
}

export interface EvidenceCaseUserStatement {
  readonly goal?: string;
  readonly expectation?: string;
  readonly observation?: string;
  readonly noteProvided: boolean;
  readonly note?: string; // Redacted of credentials, present only if authorized
}

export interface EvidenceCaseSystemObservation {
  readonly status: 'partial' | 'unavailable' | 'ready';
  readonly watermark: number | null;
  readonly issues: readonly string[];
}

export interface EvidenceCase {
  readonly schemaVersion: 1;
  readonly caseId: string;
  readonly evidenceId: string;
  readonly parentEvidenceId?: string;
  readonly createdAt: number;
  readonly target: {
    readonly kind: 'application' | 'session';
    readonly sessionRef?: string;
    readonly objects?: readonly EvidenceTargetObject[];
  };
  readonly userStatement: EvidenceCaseUserStatement;
  readonly systemObservation: EvidenceCaseSystemObservation;
  readonly hypotheses?: readonly string[];
  readonly unknowns: readonly string[];
}

export interface EvidenceDetailItem {
  readonly id: string;
  readonly name: string;
  readonly scope: string;
  readonly content: string;
  readonly authorized: boolean;
}

export interface EvidenceAttachmentItem {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly data: Uint8Array;
  readonly authorized: boolean;
}

export interface EvidenceRequest {
  readonly caseId: string;
  readonly reason: string;
  readonly requestedScope?: string;
  readonly requestedCategories?: readonly string[];
}

export interface TriageOperationLogEntry {
  readonly callId?: string;
  readonly toolName?: string;
  readonly action?: string;
  readonly targetRef?: string;
  readonly phase: 'start' | 'completed' | 'failed' | 'cancelled' | 'end' | 'unknown';
  readonly resultCode?: string;
  readonly evidenceId?: string;
  readonly observedAt?: number;
  readonly durationMs?: number;
  readonly timestamp?: number;
}

export interface TriageOperationLog {
  readonly records: readonly TriageOperationLogEntry[];
  readonly truncated?: boolean;
  readonly totalOperations?: number;
}

export interface EvidenceTriageReport {
  readonly reportId: string;
  readonly investigator: string;
  readonly generatedAt: string;
  readonly summary: string;
  readonly hypotheses?: readonly string[];
  readonly excludedHypotheses?: readonly string[];
  readonly evidenceReferences?: readonly string[];
  readonly missingEvidence?: readonly string[];
  readonly nextSteps?: readonly string[];
  readonly evidenceRequest?: EvidenceRequest;
  readonly operationLog?: TriageOperationLog | readonly TriageOperationLogEntry[];
  readonly costUsage?: {
    readonly calls?: number;
    readonly tokens?: number;
    readonly estimatedCost?: string;
    readonly inputBytes?: number;
    readonly durationMs?: number;
    readonly isEstimated?: boolean;
  };
}

export interface EvidenceSnapshotData {
  readonly status?: string;
  readonly state?: string;
  readonly windowCount?: number;
  readonly memoryUsageBytes?: number;
  readonly processState?: string;
  readonly sessionCount?: number;
  readonly runningGenerations?: readonly number[];
  readonly visible?: boolean;
  readonly theme?: string;
  readonly metrics?: Readonly<Record<string, number | boolean | string>>;
}

export interface EvidenceSnapshotItem {
  readonly name: string;
  readonly timestamp: number;
  readonly data: EvidenceSnapshotData;
}

export interface EvidencePreview {
  readonly previewId: string;
  readonly manifest: EvidenceManifest;
  readonly summaryMarkdown: string;
  readonly caseData: EvidenceCase;
  readonly files: readonly EvidenceFileEntry[];
  readonly totalSizeBytes: number;
  /** Exact authorized text used by the ZIP writer; never regenerated by Renderer. */
  readonly authorizedContent: {
    readonly note: string | null;
    readonly details: readonly { readonly path: string; readonly text: string }[];
    readonly triage: string | null;
  };
}

export interface CreateEvidenceBundleInput {
  readonly caseId: string;
  readonly evidenceId: string;
  readonly parentEvidenceId?: string;
  readonly capturedAt?: string | number;
  readonly faultAt?: string | number;
  readonly timezone?: string;
  readonly environment?: Partial<EvidenceEnvironment>;
  readonly scope: EvidenceScope;
  readonly events: readonly DiagnosticsEvent[];
  readonly issues: readonly string[];
  readonly diagnosticContext?: DoctorDiagnosticContext;
  readonly modelConnections?: ModelConnectionLogSummary;
  readonly sdkLogs?: readonly EvidenceSdkLogCapture[];
  readonly desktopFiles?: readonly DesktopEvidenceFile[];
  readonly summary?: {
    readonly goal?: string;
    readonly expectation?: string;
    readonly observation?: string;
  };
  readonly userNote?: {
    readonly note: string;
    readonly authorized: boolean;
  };
  readonly details?: readonly EvidenceDetailInput[];
  readonly attachments?: readonly EvidenceAttachmentInput[];
  readonly sessionHistory?: { readonly sessionRef: string; readonly data: Uint8Array; readonly authorized: boolean };
  readonly triage?: EvidenceTriageReport;
  readonly grants?: Partial<EvidenceGrants>;
  readonly snapshots?: readonly EvidenceSnapshotItem[];
}

export interface CreateEvidenceBundleOptions {
  readonly sopPath?: string;
  readonly sopText?: string;
}

export interface EvidenceBundleResult {
  readonly zipBuffer: Buffer;
  readonly manifest: EvidenceManifest;
  readonly preview: EvidencePreview;
}

/** Context belongs to the opened evidence, not to an individual filtered page. */
export interface EvidenceReadContext {
  readonly schemaVersion: 1;
  readonly evidenceId: string;
  readonly scope: EvidenceScope;
  readonly coverage: EvidenceCoverage;
  readonly issues: readonly string[];
}

export interface EvidenceCapabilities extends EvidenceReadContext {
  readonly mode: 'zip' | 'root';
  readonly capabilities: readonly [
    'capabilities',
    'summary',
    'events',
    'snapshot',
    'coverage',
    'detail'
  ];
  readonly supportedFilters: readonly ['name', 'sessionId', 'from', 'to', 'cursor'];
  readonly limitations: readonly string[];
}

export interface EvidenceSummaryResult extends EvidenceReadContext {
  readonly manifest: EvidenceManifest;
  readonly caseData: EvidenceCase;
  readonly summaryMarkdown: string;
  readonly investigation?: EvidenceInvestigation;
  readonly diagnosticContext?: DoctorDiagnosticContext;
  readonly modelConnections?: ModelConnectionLogSummary;
}

export interface EvidenceEventsRequest {
  readonly filter?: Partial<DiagnosticsFilter>;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface EvidenceEventsPage extends EvidenceReadContext {
  readonly events: readonly DiagnosticsEvent[];
  readonly nextCursor?: string;
  readonly totalEvents?: number;
}

export interface EvidenceSnapshotResult extends EvidenceReadContext {
  readonly name: string;
  readonly timestamp: number;
  readonly status: 'ready' | 'not_found' | 'unsupported' | 'corrupt';
  readonly data: EvidenceSnapshotData | null;
}

export type EvidenceCoverageResult = EvidenceReadContext;

export interface EvidenceDetailResult extends EvidenceReadContext {
  readonly id: string;
  readonly name: string;
  readonly authorized: boolean;
  readonly content?: string;
  readonly mediaType?: 'text/plain' | 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  readonly encoding?: 'utf8' | 'base64';
  readonly issue?: 'unauthorized' | 'not_found' | 'unsupported';
}

export interface IEvidenceReader {
  capabilities(): Promise<EvidenceCapabilities> | EvidenceCapabilities;
  summary(): Promise<EvidenceSummaryResult> | EvidenceSummaryResult;
  events(request: EvidenceEventsRequest): Promise<EvidenceEventsPage> | EvidenceEventsPage;
  snapshot(name?: string): Promise<EvidenceSnapshotResult> | EvidenceSnapshotResult;
  coverage(): Promise<EvidenceCoverageResult> | EvidenceCoverageResult;
  detail(id: string): Promise<EvidenceDetailResult> | EvidenceDetailResult;
  close?(): void;
}

export type {
  CandidateReplayMode,
  CandidateLifecycleStage,
  CandidateVerificationArtifact,
  CandidateVerificationRecord,
  CandidateCase,
  CandidateVerificationInput,
} from './diagnostics-candidate';
export function validateManifestSchema(value: unknown): asserts value is EvidenceManifest {
  if (!value || typeof value !== 'object') {
    throw new EvidenceError('invalid_manifest', 'Manifest root must be an object');
  }
  const obj = value as Record<string, unknown>;
  if (obj.schemaVersion !== EVIDENCE_SCHEMA_VERSION) {
    throw new EvidenceError('unsupported_version', `Unknown manifest schema version: ${String(obj.schemaVersion)}`);
  }
  if (!isValidDiagnosticsId(obj.caseId) || !isValidDiagnosticsId(obj.evidenceId)) {
    throw new EvidenceError('invalid_manifest', 'caseId and evidenceId must be valid diagnostics identifiers');
  }
  if (typeof obj.capturedAt !== 'string' || Number.isNaN(Date.parse(obj.capturedAt))) {
    throw new EvidenceError('invalid_manifest', 'capturedAt must be a valid ISO 8601 string');
  }
  if (!obj.environment || typeof obj.environment !== 'object') {
    throw new EvidenceError('invalid_manifest', 'Missing environment object in manifest');
  }
  const env = obj.environment as Record<string, unknown>;
  for (const k of ['platform', 'arch', 'buildRef', 'runtimeRef', 'ompVersion', 'bunVersion']) {
    if (typeof env[k] !== 'string' || env[k].length === 0 || env[k].length > 64 || /[\r\n]/.test(env[k])) {
      throw new EvidenceError('invalid_manifest', `Invalid environment field ${k}`);
    }
  }

  if (!obj.scope || typeof obj.scope !== 'object') {
    throw new EvidenceError('invalid_manifest', 'Missing scope object in manifest');
  }
  const scope = obj.scope as Record<string, unknown>;
  if ((scope.eventScope !== undefined && scope.eventScope !== 'application') || (scope.failure !== undefined && !diagnosticFailureReferenceSchema.safeParse(scope.failure).success))
    throw new EvidenceError('invalid_manifest', 'Invalid application error scope');
  if (scope.failure && (scope.failure as { appBootId: string }).appBootId !== scope.appBootId)
    throw new EvidenceError('invalid_manifest', 'Failure boot does not match evidence');
  if (scope.kind !== 'application' && scope.kind !== 'session') {
    throw new EvidenceError('invalid_manifest', 'Scope kind must be application or session');
  }
  if (!isValidDiagnosticsId(scope.appBootId)) {
    throw new EvidenceError('invalid_manifest', 'Invalid scope appBootId');
  }
  if (scope.sessionRef !== undefined && !isValidDiagnosticsId(scope.sessionRef)) {
    throw new EvidenceError('invalid_manifest', 'Invalid scope sessionRef');
  }
  if ((scope.kind === 'session' && !isValidDiagnosticsId(scope.sessionRef)) ||
      (scope.watermark !== undefined && scope.watermark !== null &&
        (!Number.isSafeInteger(scope.watermark) || (scope.watermark as number) < 0)))
    throw new EvidenceError('invalid_manifest', 'Invalid fixed evidence scope');
  if (scope.objects !== undefined) {
    if (!Array.isArray(scope.objects) || scope.objects.length > 8) {
      throw new EvidenceError('invalid_manifest', 'Scope objects must be array of at most 8 items');
    }
    for (const targetObj of scope.objects) {
      if (!targetObj || typeof targetObj !== 'object') throw new EvidenceError('invalid_manifest', 'Target object must be object');
      const to = targetObj as Record<string, unknown>;
      if (!['entries', 'messages', 'tool', 'run'].includes(to.kind as string)) throw new EvidenceError('invalid_manifest', 'Invalid target object kind');
      if (!['history', 'live'].includes(to.source as string)) throw new EvidenceError('invalid_manifest', 'Invalid target object source');
      if (!Array.isArray(to.references) || to.references.length > 32 || !to.references.every(isValidDiagnosticsId)) throw new EvidenceError('invalid_manifest', 'Invalid target object references');
      if (typeof to.confirmed !== 'boolean') throw new EvidenceError('invalid_manifest', 'Target object confirmed must be boolean');
    }
  }

  if (!obj.grants || typeof obj.grants !== 'object') {
    throw new EvidenceError('invalid_manifest', 'Missing grants object in manifest');
  }
  const grants = obj.grants as Record<string, unknown>;
  if (typeof grants.authorizationRevision !== 'number' || !Number.isSafeInteger(grants.authorizationRevision) || grants.authorizationRevision < 0) {
    throw new EvidenceError('invalid_manifest', 'Invalid authorizationRevision in grants');
  }
  for (const key of ['includesNote', 'includesDetails', 'includesAttachments', 'includesTriage', 'includesSessionHistory'])
    if (grants[key] !== undefined && typeof grants[key] !== 'boolean')
      throw new EvidenceError('invalid_manifest', 'Authorization flags must be booleans');

  if (!obj.coverage || typeof obj.coverage !== 'object') {
    throw new EvidenceError('invalid_manifest', 'Missing coverage object in manifest');
  }
  const cov = obj.coverage as Record<string, unknown>;
  if (!['complete', 'partial', 'unavailable'].includes(cov.status as string)) {
    throw new EvidenceError('invalid_manifest', 'Invalid coverage status');
  }
  if (!Array.isArray(cov.issues)) {
    throw new EvidenceError('invalid_manifest', 'Coverage issues must be an array');
  }

  if (!Array.isArray(obj.files)) {
    throw new EvidenceError('invalid_manifest', 'Manifest files must be an array');
  }
  const seenPaths = new Set<string>();
  let computedBytes = 0, detailBytes = 0, attachmentBytes = 0, desktopBytes = 0, desktopCount = 0;
  for (const f of obj.files) {
    if (!f || typeof f !== 'object') throw new EvidenceError('invalid_manifest', 'File entry must be an object');
    const fe = f as Record<string, unknown>;
    if (typeof fe.path !== 'string' || fe.path.length === 0 || fe.path.startsWith('/') || fe.path.includes('..')) {
      throw new EvidenceError('invalid_manifest', `Invalid file path in manifest: ${String(fe.path)}`);
    }
    if (fe.path.startsWith('desktop/')) {
      desktopCount++;
      if (!isDesktopBundlePath(fe.path) || typeof fe.size !== 'number' || fe.size > DESKTOP_LOG_FILE_BYTES)
        throw new EvidenceError('invalid_manifest', 'Invalid desktop evidence file');
      desktopBytes += fe.size;
      if (desktopBytes > DESKTOP_BUNDLE_BYTES || desktopCount > DESKTOP_BUNDLE_FILES)
        throw new EvidenceError('unpack_budget_exceeded', 'Desktop evidence exceeds its category budget');
    }
    if (seenPaths.has(fe.path)) {
      throw new EvidenceError('duplicate_path', `Duplicate file path in manifest: ${fe.path}`);
    }
    seenPaths.add(fe.path);
    if (typeof fe.size !== 'number' || !Number.isSafeInteger(fe.size) || fe.size < 0) {
      throw new EvidenceError('invalid_manifest', `Invalid size for file: ${fe.path}`);
    }
    if (typeof fe.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(fe.sha256)) {
      throw new EvidenceError('invalid_manifest', `Invalid sha256 for file: ${fe.path}`);
    }
    computedBytes += fe.size;
    if (fe.path.startsWith('details/')) detailBytes += fe.size;
    if (fe.path.startsWith('attachments/')) {
      attachmentBytes += fe.size;
      if (fe.size > EVIDENCE_MAX_SINGLE_ATTACHMENT_BYTES)
        throw new EvidenceError('unpack_budget_exceeded', 'Attachment exceeds its per-item budget');
    }
    if (detailBytes > EVIDENCE_MAX_DETAIL_BYTES || attachmentBytes > EVIDENCE_MAX_ATTACHMENT_BYTES)
      throw new EvidenceError('unpack_budget_exceeded', 'Authorized material category exceeds its byte budget');
  }

  if (typeof obj.totalUncompressedBytes !== 'number' || !Number.isSafeInteger(obj.totalUncompressedBytes) || obj.totalUncompressedBytes < 0) {
    throw new EvidenceError('invalid_manifest', 'Invalid totalUncompressedBytes in manifest');
  }
  if (obj.totalUncompressedBytes > EVIDENCE_MAX_UNPACK_BYTES) {
    throw new EvidenceError('unpack_budget_exceeded', 'Manifest declared totalUncompressedBytes exceeds 32 MiB budget');
  }
  if (computedBytes !== obj.totalUncompressedBytes) {
    throw new EvidenceError('invalid_manifest', `Sum of file sizes (${computedBytes}) does not match totalUncompressedBytes (${obj.totalUncompressedBytes})`);
  }
}
