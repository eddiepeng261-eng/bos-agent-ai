import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import {
  EVIDENCE_SCHEMA_VERSION,
  EvidenceError,
  isValidDiagnosticsId,
  type CandidateCase,
  type CandidateLifecycleStage,
  type CandidateReplayMode,
  type CandidateVerificationArtifact,
  type CandidateVerificationInput,
  type CandidateVerificationRecord,
  type IEvidenceReader,
} from '../../shared/diagnostics-evidence';
import { redactDiagnosticCredentials } from '../../shared/diagnostics-content';

export interface CreateCandidateCaseInput {
  readonly evidenceId: string;
  readonly caseId: string;
  readonly reporter: string;
  readonly externalRef?: string;
  readonly mode: CandidateReplayMode;
  readonly input: {
    readonly boundary: string;
    readonly sequence: readonly unknown[];
    readonly unconfirmedAssumptions: readonly string[];
    readonly humanSupplements?: readonly string[];
  };
  readonly expectedAssertion: {
    readonly condition: string;
    readonly evaluationStandard: string;
    readonly minimumScore?: number;
  };
}

function sanitizeCandidateSequence(rawSequence: readonly unknown[]): readonly unknown[] {
  return rawSequence.slice(0, 500).map(item => {
    if (!item || typeof item !== 'object') return { type: 'unknown' };
    const obj = item as Record<string, unknown>;
    return {
      name: typeof obj.name === 'string' ? obj.name : 'unknown',
      eventSeq: typeof obj.eventSeq === 'number' ? obj.eventSeq : 0,
      observedAt: typeof obj.observedAt === 'number' ? obj.observedAt : 0,
      scope: obj.scope && typeof obj.scope === 'object' ? obj.scope : {},
    };
  });
}

/**
 * Creates a sanitized candidate case from evidence linkage and human supplements.
 * Notice: candidate generation ALONE NEVER verifies or closes a case (canClose remains false).
 */
export function createCandidateCase(input: CreateCandidateCaseInput): CandidateCase {
  if (!isValidDiagnosticsId(input.evidenceId) || !isValidDiagnosticsId(input.caseId) || !input.reporter || input.reporter.trim().length === 0) {
    throw new EvidenceError('invalid_input', 'evidenceId, caseId and reporter are required for candidate case');
  }

  // Redact human supplements and unconfirmed assumptions of credentials
  const sanitizedSupplements = input.input.humanSupplements?.map(s => redactDiagnosticCredentials(s).text);
  const sanitizedAssumptions = input.input.unconfirmedAssumptions.map(a => redactDiagnosticCredentials(a).text);
  const sanitizedCondition = redactDiagnosticCredentials(input.expectedAssertion.condition).text;
  const sanitizedStandard = redactDiagnosticCredentials(input.expectedAssertion.evaluationStandard).text;
  const sanitizedSequence = sanitizeCandidateSequence(input.input.sequence);

  const minScore = typeof input.expectedAssertion.minimumScore === 'number' && Number.isFinite(input.expectedAssertion.minimumScore)
    ? Math.max(0, Math.min(1, input.expectedAssertion.minimumScore))
    : undefined;

  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    candidateId: randomUUID(),
    evidenceId: input.evidenceId,
    caseId: input.caseId,
    origin: {
      reporter: input.reporter.trim(),
      declaredAt: Date.now(),
      externalRef: input.externalRef ? redactDiagnosticCredentials(input.externalRef).text : undefined,
    },
    mode: input.mode,
    input: {
      boundary: redactDiagnosticCredentials(input.input.boundary).text,
      sequence: sanitizedSequence,
      unconfirmedAssumptions: sanitizedAssumptions,
      humanSupplements: sanitizedSupplements,
    },
    expectedAssertion: {
      condition: sanitizedCondition,
      evaluationStandard: sanitizedStandard,
      minimumScore: minScore,
    },
    lifecycle: {
      stage: 'candidate',
      canClose: false,
    },
  };
}

const MAX_ARTIFACT_BYTES = 1024 * 1024;

/** Bounded local files only. No archive commands, subprocesses, or model calls. */
export function readCandidateArtifactFile(path: string): Buffer {
  if (typeof path !== 'string' || !path.trim()) throw new EvidenceError('invalid_input', 'Artifact path is required');
  const absolute = resolve(path);
  const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_ARTIFACT_BYTES) throw new EvidenceError('invalid_input', 'Artifact must be a nonempty regular file at most 1 MiB');
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw new EvidenceError('invalid_input', 'Artifact changed or exceeds the byte bound');
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function artifactBytes(ref: CandidateVerificationArtifact): Buffer {
  if (!ref || typeof ref.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(ref.sha256)) throw new EvidenceError('invalid_input', 'Artifact SHA256 is required');
  const bytes = readCandidateArtifactFile(ref.pathOrRef);
  if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256) throw new EvidenceError('invalid_input', 'Artifact SHA256 mismatch');
  return bytes;
}

/** Verifies local declarations and actual file bytes; it cannot authenticate an external human. */
export function verifyCandidateLifecycle(candidate: CandidateCase, verification: CandidateVerificationInput): CandidateCase {
  function fail(message: string): never { throw new EvidenceError('invalid_input', message); }
  if (!candidate || candidate.schemaVersion !== 1 || !isValidDiagnosticsId(candidate.candidateId)
    || !isValidDiagnosticsId(candidate.caseId) || !isValidDiagnosticsId(candidate.evidenceId)
    || !candidate.expectedAssertion || typeof candidate.expectedAssertion.condition !== 'string'
    || typeof candidate.expectedAssertion.evaluationStandard !== 'string'
    || !['fact_reconstruction', 'protocol_projection_replay', 'model_input_explanation', 'reexecute_model_tool'].includes(candidate.mode)) fail('Invalid candidate');
  const minimum = candidate.expectedAssertion.minimumScore;
  if (minimum !== undefined && (!Number.isFinite(minimum) || minimum < 0 || minimum > 1)) fail('Invalid minimum score');
  const assertionSha256 = createHash('sha256').update(JSON.stringify(candidate.expectedAssertion)).digest('hex');
  const load = (ref: CandidateVerificationArtifact, kind: string): Record<string, unknown> => {
    const data: unknown = JSON.parse(artifactBytes(ref).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('Invalid artifact JSON');
    const value = data as Record<string, unknown>;
    if (value.schemaVersion !== 1 || value.kind !== kind || value.candidateId !== candidate.candidateId
      || value.caseId !== candidate.caseId || value.evidenceId !== candidate.evidenceId
      || value.assertionSha256 !== assertionSha256 || typeof value.sourceRevision !== 'string' || !value.sourceRevision.trim()
      || typeof value.observedAt !== 'number' || !Number.isSafeInteger(value.observedAt)
      || value.observedAt <= 0 || value.observedAt > Date.now()) fail('Artifact schema, identity, assertion, source revision or observation time mismatch');
    return value;
  };
  const pre = load(verification.preFixArtifact, 'execution');
  const post = load(verification.postFixArtifact, 'execution');
  for (const [value, phase, ref] of [[pre, 'pre_fix', verification.preFixArtifact], [post, 'post_fix', verification.postFixArtifact]] as const) {
    if (value.phase !== phase || value.launchStatus !== 'completed' || typeof value.executionOrigin !== 'string' || !value.executionOrigin.trim()
      || typeof value.startedAt !== 'number' || !Number.isSafeInteger(value.startedAt) || value.startedAt <= 0 || value.startedAt > Number(value.observedAt)
      || typeof value.exitCode !== 'number' || !Number.isSafeInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 255
      || !['assertion_failed', 'passed'].includes(String(value.outcome))
      || (value.outcome === 'passed' ? value.exitCode !== 0 : value.exitCode === 0)) fail('Execution must contain a completed assertion run, not a launch failure');
    const output = value.output as CandidateVerificationArtifact | undefined;
    if (!output || typeof output.pathOrRef !== 'string') fail('Actual execution output is required');
    artifactBytes({ ...output!, pathOrRef: isAbsolute(output!.pathOrRef) ? output!.pathOrRef : resolve(dirname(ref.pathOrRef), output!.pathOrRef) });
  }
  if (pre.executionOrigin !== post.executionOrigin || pre.sourceRevision === post.sourceRevision
    || Number(pre.observedAt) > Number(post.startedAt)) fail('Before/after source revisions, origin or chronology mismatch');
  const preFixFailed = pre.outcome === 'assertion_failed';
  const postFixPassed = post.outcome === 'passed';
  let stage: CandidateLifecycleStage = preFixFailed ? (postFixPassed ? 'verified_pass_after_fix' : 'verified_failure_observed') : 'candidate';
  let evaluation: Record<string, unknown> | undefined;
  let audit: Record<string, unknown> | undefined;
  const linked = (value: Record<string, unknown>) => {
    if (value.preFixSha256 !== verification.preFixArtifact.sha256 || value.postFixSha256 !== verification.postFixArtifact.sha256
      || value.sourceRevision !== post.sourceRevision || Number(value.observedAt) < Number(post.observedAt)) fail('Evaluation/audit execution linkage mismatch');
  };
  if (verification.evaluatorArtifact) {
    evaluation = load(verification.evaluatorArtifact, 'evaluation');
    linked(evaluation);
    if (typeof evaluation.score !== 'number' || !Number.isFinite(evaluation.score) || evaluation.score < 0 || evaluation.score > 1
      || typeof evaluation.evaluatorVersion !== 'string' || !evaluation.evaluatorVersion.trim()) fail('Finite score and evaluator version are required');
    if (preFixFailed && postFixPassed && evaluation.score >= (minimum ?? 0)) stage = 'evaluated';
  }
  if (verification.auditArtifact) {
    audit = load(verification.auditArtifact, 'audit');
    linked(audit);
    if (!evaluation || audit.evaluatorSha256 !== verification.evaluatorArtifact?.sha256 || Number(audit.observedAt) < Number(evaluation.observedAt)
      || typeof audit.passed !== 'boolean' || typeof audit.auditor !== 'string' || !audit.auditor.trim()
      || typeof audit.notes !== 'string' || !audit.notes.trim()) fail('Explicit linked human audit is required');
    if (stage === 'evaluated' && audit.passed) stage = 'audited_and_retained';
  }
  const record: CandidateVerificationRecord = {
    preFixFailed, postFixPassed, executionOrigin: String(pre.executionOrigin),
    preFixArtifact: verification.preFixArtifact, postFixArtifact: verification.postFixArtifact,
    evaluatorArtifact: verification.evaluatorArtifact, auditArtifact: verification.auditArtifact,
    evaluationScore: evaluation?.score as number | undefined,
    evaluatorVersion: evaluation?.evaluatorVersion as string | undefined,
    auditPassed: audit?.passed === true,
    auditor: audit ? redactDiagnosticCredentials(String(audit.auditor)).text : undefined,
    auditNotes: audit ? redactDiagnosticCredentials(String(audit.notes)).text : undefined,
    trustBoundary: 'local-artifact-declarations',
  };
  return { ...candidate, lifecycle: { stage, verification: record, canClose: stage === 'audited_and_retained' } };
}

/**
 * Prepares a candidate case from an opened evidence reader by paginating through all available events.
 */
export async function prepareCandidateFromEvidence(
  reader: IEvidenceReader,
  options: {
    readonly reporter?: string;
    readonly mode?: CandidateReplayMode;
    readonly assertionCondition?: string;
    readonly assertionStandard?: string;
    readonly minimumScore?: number;
    readonly supplements?: readonly string[];
  } = {}
): Promise<CandidateCase> {
  const summary = await reader.summary();

  // Paginate through events up to 500 events
  const collectedEvents: unknown[] = [];
  let cursor: string | undefined;
  let hasMore = false;

  for (let pageIdx = 0; pageIdx < 10; pageIdx++) {
    const page = await reader.events({ cursor, limit: 100 });
    for (const ev of page.events) {
      collectedEvents.push({
        name: ev.name,
        eventSeq: ev.eventSeq,
        observedAt: ev.observedAt,
        scope: ev.scope,
      });
      if (collectedEvents.length >= 500) break;
    }
    if (page.nextCursor && collectedEvents.length < 500) {
      cursor = page.nextCursor;
    } else {
      hasMore = Boolean(page.nextCursor);
      break;
    }
  }

  const unconfirmedAssumptions: string[] = [];
  if (summary.manifest.coverage.issues.length > 0) {
    unconfirmedAssumptions.push(...summary.manifest.coverage.issues.map(iss => `Issue present: ${iss}`));
  }
  if (!summary.manifest.grants.includesNote && summary.caseData.userStatement.noteProvided) {
    unconfirmedAssumptions.push('User note provided but not authorized in base package');
  }
  if (hasMore) {
    unconfirmedAssumptions.push('Event sequence truncated at 500 events limit');
  }

  return createCandidateCase({
    evidenceId: summary.manifest.evidenceId,
    caseId: summary.manifest.caseId,
    reporter: options.reporter || 'maintainer-offline',
    mode: options.mode || 'protocol_projection_replay',
    input: {
      boundary: `scope:${summary.manifest.scope.kind}`,
      sequence: collectedEvents,
      unconfirmedAssumptions,
      humanSupplements: options.supplements,
    },
    expectedAssertion: {
      condition: options.assertionCondition || 'Pending human verification: deterministic protocol assertion',
      evaluationStandard: options.assertionStandard || 'Must be reviewed and confirmed before lifecycle verification',
      minimumScore: options.minimumScore,
    },
  });
}
