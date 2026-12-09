import { DESKTOP_LOG_FILE_BYTES, DESKTOP_BUNDLE_BYTES, DESKTOP_BUNDLE_FILES, isDesktopBundlePath } from '../../shared/desktop-evidence.js';
import { renderSummaryMarkdown } from './evidence-summary';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_MAX_ATTACHMENT_BYTES,
  EVIDENCE_MAX_DETAIL_BYTES,
  EVIDENCE_MAX_SINGLE_ATTACHMENT_BYTES,
  EVIDENCE_MAX_UNPACK_BYTES,
  EVIDENCE_SCHEMA_VERSION,
  EvidenceError,
  isValidDiagnosticsId,
  type CreateEvidenceBundleInput,
  type CreateEvidenceBundleOptions,
  type EvidenceBundleResult,
  type EvidenceCase,
  type EvidenceEnvironment,
  type EvidenceFileEntry,
  type EvidenceGrants,
  type EvidenceManifest,
  type EvidencePreview,
  type EvidenceScope,
  type EvidenceSnapshotData,
  type EvidenceTriageReport,
} from '../../shared/diagnostics-evidence';
import { containsDiagnosticCredential, redactDiagnosticCredentials } from '../../shared/diagnostics-content';
import { createZipArchive, type ZipEntry } from './evidence-zip';
import { exportDiagnosticsCoverage } from '../../shared/diagnostics';
import { doctorDiagnosticContextSchema } from '../../shared/doctor-diagnostic-context';
import { buildContextInvestigation, buildEvidenceInvestigation } from './evidence-investigation';
import type { EvidenceInvestigation } from '../../shared/diagnostics-investigation';

function sha256(data: Buffer | Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function sanitizeSafeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'file';
}

function sanitizeSafeMetadataString(val: unknown, fallback: string): string {
  if (typeof val !== 'string' || val.length === 0) return fallback;
  // Strip control characters, newlines, and limit to 64 chars
  const sanitized = val.replace(/[\r\n\t]/g, ' ').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);
  return sanitized || fallback;
}

function evidenceReference(value: string): string {
  if (!/^[A-Za-z0-9._:/-]{1,512}$/.test(value) || containsDiagnosticCredential(value))
    throw new EvidenceError('invalid_input', 'Invalid evidence reference');
  return value;
}

function sanitizeSnapshotData(raw: unknown): EvidenceSnapshotData {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const result: Record<string, unknown> = {};

  if (typeof obj.status === 'string') result.status = sanitizeSafeMetadataString(obj.status, 'unknown');
  if (typeof obj.state === 'string') result.state = sanitizeSafeMetadataString(obj.state, 'unknown');
  if (typeof obj.windowCount === 'number' && Number.isSafeInteger(obj.windowCount)) result.windowCount = obj.windowCount;
  if (typeof obj.memoryUsageBytes === 'number' && Number.isSafeInteger(obj.memoryUsageBytes)) result.memoryUsageBytes = obj.memoryUsageBytes;
  if (typeof obj.processState === 'string') result.processState = sanitizeSafeMetadataString(obj.processState, 'unknown');
  if (typeof obj.sessionCount === 'number' && Number.isSafeInteger(obj.sessionCount)) result.sessionCount = obj.sessionCount;
  if (Array.isArray(obj.runningGenerations)) {
    result.runningGenerations = obj.runningGenerations.filter((g): g is number => typeof g === 'number' && Number.isSafeInteger(g));
  }
  if (typeof obj.visible === 'boolean') result.visible = obj.visible;
  if (typeof obj.theme === 'string') result.theme = sanitizeSafeMetadataString(obj.theme, 'unknown');
  if (obj.metrics && typeof obj.metrics === 'object') {
    const safeMetrics: Record<string, number | boolean | string> = {};
    for (const [k, v] of Object.entries(obj.metrics as Record<string, unknown>)) {
      const safeKey = sanitizeSafeMetadataString(k, 'metric');
      if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
        safeMetrics[safeKey] = typeof v === 'string' ? sanitizeSafeMetadataString(v, '') : v;
      }
    }
    result.metrics = safeMetrics;
  }
  return result as EvidenceSnapshotData;
}

export async function createEvidenceBundle(
  input: CreateEvidenceBundleInput,
  options?: CreateEvidenceBundleOptions
): Promise<EvidenceBundleResult> {
  const caseId = input.caseId;
  const authorizedDetails: { path: string; text: string }[] = [];
  let authorizedTriage: string | null = null;
  const evidenceId = input.evidenceId;
  if (!isValidDiagnosticsId(caseId) || !isValidDiagnosticsId(evidenceId)) {
    throw new EvidenceError('invalid_input', 'caseId and evidenceId must be valid diagnostics identifiers');
  }

  const capturedAt = typeof input.capturedAt === 'string' && !Number.isNaN(Date.parse(input.capturedAt))
    ? new Date(input.capturedAt).toISOString()
    : typeof input.capturedAt === 'number' && Number.isFinite(input.capturedAt)
      ? new Date(input.capturedAt).toISOString()
      : new Date().toISOString();

  const faultAt = typeof input.faultAt === 'string' && !Number.isNaN(Date.parse(input.faultAt))
    ? new Date(input.faultAt).toISOString()
    : typeof input.faultAt === 'number' && Number.isFinite(input.faultAt)
      ? new Date(input.faultAt).toISOString()
      : undefined;

  const timezone = input.timezone && /^[a-zA-Z0-9/_+-]+$/.test(input.timezone)
    ? input.timezone
    : Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const environment: EvidenceEnvironment = {
    platform: sanitizeSafeMetadataString(input.environment?.platform, 'unknown'),
    arch: sanitizeSafeMetadataString(input.environment?.arch, 'unknown'),
    buildRef: sanitizeSafeMetadataString(input.environment?.buildRef, 'unknown'),
    runtimeRef: sanitizeSafeMetadataString(input.environment?.runtimeRef, 'unknown'),
    ompVersion: sanitizeSafeMetadataString(input.environment?.ompVersion, 'unknown'),
    bunVersion: sanitizeSafeMetadataString(input.environment?.bunVersion, 'unknown'),
  };

  const scope: EvidenceScope = {
    kind: input.scope.kind,
    ...(input.scope.eventScope ? { eventScope: input.scope.eventScope } : {}),
    ...(input.scope.failure ? { failure: input.scope.failure } : {}),
    appBootId: sanitizeSafeMetadataString(input.scope.appBootId, 'boot-unknown'),
    sessionRef: input.scope.sessionRef ? sanitizeSafeMetadataString(input.scope.sessionRef, '') : undefined,
    watermark: typeof input.scope.watermark === 'number' && Number.isSafeInteger(input.scope.watermark) ? input.scope.watermark : null,
    objects: input.scope.objects?.slice(0, 8).map(obj => ({
      kind: obj.kind,
      source: obj.source,
      references: obj.references.slice(0, 32).map(r => sanitizeSafeMetadataString(r, '')),
      confirmed: Boolean(obj.confirmed),
    })),
  };

  const authRev = typeof input.grants?.authorizationRevision === 'number' && Number.isSafeInteger(input.grants.authorizationRevision)
    ? Math.max(0, input.grants.authorizationRevision)
    : 0;

  // Authorization policy: user notes and user statements require explicit authorizationRevision > 0
  const includesNote = Boolean(input.grants?.includesNote && authRev > 0);
  const includesDetails = Boolean(input.grants?.includesDetails && authRev > 0);
  const includesAttachments = Boolean(input.grants?.includesAttachments && authRev > 0);
  const includesTriage = Boolean(input.grants?.includesTriage && authRev > 0 && input.triage);
  const includesSessionHistory = Boolean(input.grants?.includesSessionHistory && authRev > 0 && input.sessionHistory?.authorized);

  const grants: EvidenceGrants = {
    authorizationRevision: authRev,
    includesNote,
    includesDetails,
    includesAttachments,
    includesTriage,
    includesSessionHistory,
    detailScopes: input.grants?.detailScopes || [],
  };

  // Filter events strictly according to fixed scope & watermark:
  // - appBootId must match
  // - sessionId must match if session scope (diagnostics.loss system events retained)
  // - seq must be <= watermark if watermark defined
  const filteredEvents = input.events.filter(ev => {
    if (ev.appBootId !== scope.appBootId) return false;
    if (scope.watermark != null && ev.eventSeq > scope.watermark) return false;
    if (scope.kind === 'session' && scope.eventScope !== 'application' && scope.sessionRef) {
      if (ev.name !== 'diagnostics.loss' && ev.scope.sessionId !== scope.sessionRef) return false;
    }
    return true;
  });

  const issuesList = [...input.issues];

  // Build case.json:
  // User statement is only included if authorized!
  const noteProvided = Boolean(input.userNote?.note);
  let noteText: string | undefined;
  let goal: string | undefined;
  let expectation: string | undefined;
  let observation: string | undefined;

  if (includesNote) {
    if (input.userNote?.authorized && input.userNote.note) {
      noteText = redactDiagnosticCredentials(input.userNote.note).text;
    }
    if (input.summary?.goal) goal = redactDiagnosticCredentials(input.summary.goal).text;
    if (input.summary?.expectation) expectation = redactDiagnosticCredentials(input.summary.expectation).text;
    if (input.summary?.observation) observation = redactDiagnosticCredentials(input.summary.observation).text;
  }

  // Triage hypotheses: ONLY copied if includesTriage is true!
  const triageHypotheses = includesTriage && input.triage?.hypotheses
    ? input.triage.hypotheses.map(h => redactDiagnosticCredentials(h).text)
    : undefined;


  // Collect files
  const fileEntries: ZipEntry[] = [];
  let runningUnpackedBytes = 0;
  // Reserve 64 KiB for manifest.json itself inside the unpack budget
  const MANIFEST_RESERVE_BYTES = 64 * 1024;
  const maxContentBytes = EVIDENCE_MAX_UNPACK_BYTES - MANIFEST_RESERVE_BYTES;

  function addFile(path: string, content: Buffer | string): void {
    const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    runningUnpackedBytes += buf.length;
    if (runningUnpackedBytes > maxContentBytes) {
      throw new EvidenceError('unpack_budget_exceeded', `Exceeded unpack budget at ${path}`);
    }
    fileEntries.push({ path, data: buf });
  }

  // 2. events/events.jsonl (with record boundary respect)
  // Capacity stops the write, so fill from the newest event: truncating at the head
  // would drop the moments closest to capture, which is what a report is about.
  const eventReserve = (input.desktopFiles?.reduce((sum, file) => sum + file.data.byteLength, 0) ?? 0);
  const eventCapacity = maxContentBytes - 2 * 1024 * 1024 - eventReserve;
  const keep: typeof filteredEvents[number][] = [];
  let eventsBytes = 0;
  let truncatedEvents = false;
  for (let index = filteredEvents.length - 1; index >= 0; index--) {
    const ev = filteredEvents[index]!;
    const lineBytes = Buffer.byteLength(JSON.stringify(ev) + '\n', 'utf8');
    // Reserve bounded derived reports and independently sampled diagnostic context.
    if (eventsBytes + lineBytes > 30 * 1024 * 1024 || runningUnpackedBytes + eventsBytes + lineBytes > eventCapacity) {
      truncatedEvents = true; break;
    }
    eventsBytes += lineBytes; keep.push(ev);
  }
  keep.reverse();
  const exportedEvents = keep;
  addFile('events/events.jsonl', Buffer.from(exportedEvents.map(ev => JSON.stringify(ev) + '\n').join(''), 'utf8'));

  if (truncatedEvents && !issuesList.includes('scan_limit')) {
    issuesList.push('scan_limit');
  }

  // 3. snapshots (strictly sanitized)
  if (input.snapshots) {
    for (const snap of input.snapshots) {
      const snapName = sanitizeSafeFilename(snap.name);
      const safeData = sanitizeSnapshotData(snap.data);
      const snapJson = JSON.stringify({
        name: snap.name,
        timestamp: snap.timestamp,
        data: safeData,
      }, null, 2);
      addFile(`snapshots/${snapName}.json`, Buffer.from(snapJson, 'utf8'));
    }
  }

  // 4. details/
  if (includesDetails && input.details) {
    let detailBytes = 0;
    for (const det of input.details) {
      if (det.authorized) {
        const detId = sanitizeSafeFilename(det.id);
        const safeContent = redactDiagnosticCredentials(det.content).text;
        detailBytes += Buffer.byteLength(safeContent, 'utf8');
        if (detailBytes > EVIDENCE_MAX_DETAIL_BYTES)
          throw new EvidenceError('unpack_budget_exceeded', 'Authorized details exceed 100 KiB');
        addFile(`details/${detId}.txt`, Buffer.from(safeContent, 'utf8'));
        authorizedDetails.push({ path: `details/${detId}.txt`, text: safeContent });
      }
    }
  }

  // 5. attachments/
  if (includesAttachments && input.attachments) {
    let totalAttachmentBytes = 0;
    for (const att of input.attachments) {
      if (att.authorized) {
        const attData = Buffer.isBuffer(att.data) ? att.data : Buffer.from(att.data);
        if (attData.length > EVIDENCE_MAX_SINGLE_ATTACHMENT_BYTES) {
          throw new EvidenceError('unpack_budget_exceeded', `Attachment ${att.name} exceeds 20 MiB limit`);
        }
        totalAttachmentBytes += attData.length;
        if (totalAttachmentBytes > EVIDENCE_MAX_ATTACHMENT_BYTES) {
          throw new EvidenceError('unpack_budget_exceeded', `Total attachments exceed 100 MiB limit`);
        }
        const safeName = sanitizeSafeFilename(att.name);
        const safeId = sanitizeSafeFilename(att.id);
        addFile(`attachments/${safeId}_${safeName}`, attData);
      }
    }
  }

  // 5a. The selected OMP history window is included only under its separate consent.
  if (includesSessionHistory && input.sessionHistory) {
    if (!isValidDiagnosticsId(input.sessionHistory.sessionRef)) throw new EvidenceError('invalid_input', 'Invalid session history reference');
    addFile(`sessions/${sanitizeSafeFilename(input.sessionHistory.sessionRef)}.jsonl`, Buffer.from(input.sessionHistory.data));
  }

  // 6. triage/
  if (includesTriage && input.triage) {
    const evidenceReq = input.triage.evidenceRequest ? {
      caseId: sanitizeSafeMetadataString(input.triage.evidenceRequest.caseId, caseId),
      reason: redactDiagnosticCredentials(input.triage.evidenceRequest.reason).text,
      requestedScope: input.triage.evidenceRequest.requestedScope
        ? redactDiagnosticCredentials(input.triage.evidenceRequest.requestedScope).text
        : undefined,
      requestedCategories: input.triage.evidenceRequest.requestedCategories
        ?.slice(0, 10)
        .map(c => sanitizeSafeMetadataString(c, '')),
    } : undefined;

    const rawLogRecords = input.triage.operationLog
      ? ('records' in input.triage.operationLog && Array.isArray(input.triage.operationLog.records)
        ? input.triage.operationLog.records
        : Array.isArray(input.triage.operationLog)
          ? input.triage.operationLog
          : [])
      : [];

    const opLog = rawLogRecords.slice(0, 100).map(entry => ({
      callId: entry.callId ? sanitizeSafeMetadataString(entry.callId, '') : undefined,
      toolName: entry.toolName ? sanitizeSafeMetadataString(entry.toolName, '') : undefined,
      action: entry.action ? sanitizeSafeMetadataString(entry.action, '') : (entry.toolName ? sanitizeSafeMetadataString(entry.toolName, '') : 'unknown'),
      targetRef: entry.targetRef ? sanitizeSafeMetadataString(entry.targetRef, '') : undefined,
      phase: (['start', 'completed', 'failed', 'cancelled', 'end', 'unknown'].includes(entry.phase) ? entry.phase : 'unknown') as 'start' | 'completed' | 'failed' | 'cancelled' | 'end' | 'unknown',
      resultCode: entry.resultCode ? sanitizeSafeMetadataString(entry.resultCode, '') : undefined,
      evidenceId: entry.evidenceId ? sanitizeSafeMetadataString(entry.evidenceId, '') : undefined,
      observedAt: typeof entry.observedAt === 'number' && Number.isFinite(entry.observedAt) ? entry.observedAt : undefined,
      durationMs: typeof entry.durationMs === 'number' && Number.isFinite(entry.durationMs) ? entry.durationMs : undefined,
      timestamp: typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp) ? entry.timestamp : undefined,
    }));

    const triageData: EvidenceTriageReport = {
      reportId: sanitizeSafeMetadataString(input.triage.reportId, 'triage-1'),
      investigator: redactDiagnosticCredentials(input.triage.investigator).text,
      generatedAt: input.triage.generatedAt,
      summary: redactDiagnosticCredentials(input.triage.summary).text,
      hypotheses: input.triage.hypotheses?.map(h => redactDiagnosticCredentials(h).text),
      excludedHypotheses: input.triage.excludedHypotheses?.map(h => redactDiagnosticCredentials(h).text),
      evidenceReferences: input.triage.evidenceReferences?.map(evidenceReference),
      missingEvidence: input.triage.missingEvidence?.map(m => redactDiagnosticCredentials(m).text),
      nextSteps: input.triage.nextSteps?.map(s => redactDiagnosticCredentials(s).text),
      evidenceRequest: evidenceReq,
      operationLog: opLog,
      costUsage: input.triage.costUsage ? {
        calls: typeof input.triage.costUsage.calls === 'number' && Number.isFinite(input.triage.costUsage.calls) ? input.triage.costUsage.calls : undefined,
        tokens: typeof input.triage.costUsage.tokens === 'number' && Number.isFinite(input.triage.costUsage.tokens) ? input.triage.costUsage.tokens : undefined,
        estimatedCost: input.triage.costUsage.estimatedCost ? sanitizeSafeMetadataString(input.triage.costUsage.estimatedCost, '') : undefined,
        inputBytes: typeof input.triage.costUsage.inputBytes === 'number' && Number.isSafeInteger(input.triage.costUsage.inputBytes) && input.triage.costUsage.inputBytes >= 0 ? input.triage.costUsage.inputBytes : undefined,
        durationMs: typeof input.triage.costUsage.durationMs === 'number' && Number.isSafeInteger(input.triage.costUsage.durationMs) && input.triage.costUsage.durationMs >= 0 ? input.triage.costUsage.durationMs : undefined,
        isEstimated: typeof input.triage.costUsage.isEstimated === 'boolean' ? input.triage.costUsage.isEstimated : undefined,
      } : undefined,
    };
    authorizedTriage = JSON.stringify(triageData, null, 2);
    addFile('triage/report.json', Buffer.from(authorizedTriage, 'utf8'));
  }

  // 7. sop/diagnostics-sop.md (packaged inside the ZIP bundle as required by Spec 7)
  if (options?.sopPath && options?.sopText) {
    throw new EvidenceError('invalid_input', 'Cannot specify both sopPath and sopText in options');
  }
  let sopContent: string;
  if (options?.sopText) {
    sopContent = options.sopText;
  } else if (options?.sopPath) {
    if (!existsSync(options.sopPath)) {
      throw new EvidenceError('missing_entry', `Specified sopPath does not exist: ${options.sopPath}`);
    }
    sopContent = readFileSync(options.sopPath, 'utf8');
  } else {
    // Default source resolution via import.meta.url (never __dirname)
    const defaultUrl = new URL('../../../docs/specs/diagnostics-sop.md', import.meta.url);
    const defaultPath = fileURLToPath(defaultUrl);
    if (!existsSync(defaultPath)) {
      throw new EvidenceError('missing_entry', `Default SOP resource not found at ${defaultPath}; provide sopPath or sopText in options`);
    }
    sopContent = readFileSync(defaultPath, 'utf8');
  }
  addFile('sop/diagnostics-sop.md', Buffer.from(sopContent, 'utf8'));
  const coverage = exportDiagnosticsCoverage(exportedEvents, issuesList);
  issuesList.splice(0, issuesList.length, ...coverage.issues);
  const caseData: EvidenceCase = {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    caseId,
    evidenceId,
    parentEvidenceId: input.parentEvidenceId ? sanitizeSafeMetadataString(input.parentEvidenceId, '') : undefined,
    createdAt: Date.now(),
    target: {
      kind: scope.kind,
      sessionRef: scope.sessionRef,
      objects: scope.objects,
    },
    userStatement: {
      goal,
      expectation,
      observation,
      noteProvided,
      note: noteText,
    },
    systemObservation: {
      status: issuesList.length > 0 ? 'partial' : 'ready',
      watermark: scope.watermark ?? null,
      issues: issuesList,
    },
    hypotheses: triageHypotheses,
    unknowns: issuesList.length > 0 ? issuesList.map(iss => `Issue: ${iss}`) : [],
  };
  addFile('case.json', Buffer.from(JSON.stringify(caseData, null, 2), 'utf8'));
  const parsedContext = input.diagnosticContext ? doctorDiagnosticContextSchema.parse(input.diagnosticContext) : undefined;
  if (parsedContext && parsedContext.to > Date.parse(capturedAt)) {
    throw new EvidenceError('invalid_input', 'Diagnostic context exceeds evidence capture time');
  }
  const diagnosticContext = parsedContext && scope.kind === 'session' && scope.sessionRef
    ? { ...parsedContext,
      native: { ...parsedContext.native, sessions: parsedContext.native.sessions.filter(session => session.sessionRef === scope.sessionRef) },
      history: { ...parsedContext.history, boots: parsedContext.history.boots.map(boot => ({ ...boot,
        events: scope.eventScope === 'application' ? boot.events : boot.events.filter(event => event.name === 'diagnostics.loss' || event.scope.sessionId === scope.sessionRef),
      })) },
    } : parsedContext;
  if (diagnosticContext) addFile('diagnostic-context.json', JSON.stringify(diagnosticContext, null, 2));
  if (input.desktopFiles) {
    const seen = new Set<string>(); let total = 0;
    if (input.desktopFiles.length > DESKTOP_BUNDLE_FILES) throw new EvidenceError('unpack_budget_exceeded', 'Too many desktop files');
    for (const file of input.desktopFiles) {
      total += file.data.byteLength;
      if (!isDesktopBundlePath(file.path) || seen.has(file.path)) throw new EvidenceError('invalid_input', 'Invalid desktop evidence path');
      if (file.data.byteLength > DESKTOP_LOG_FILE_BYTES || total > DESKTOP_BUNDLE_BYTES) throw new EvidenceError('unpack_budget_exceeded', 'Desktop evidence exceeds its category budget');
      seen.add(file.path); addFile(file.path, Buffer.from(file.data));
    }
  }
  if (input.sdkLogs) {
    const captures = input.sdkLogs.map(log => {
      if (log.status === 'included') addFile(`logs/${log.sourceName}`, Buffer.from(log.data));
      return { status: log.status, sourceName: log.sourceName, sourceBytes: log.sourceBytes,
        capturedBytes: log.capturedBytes, exportedBytes: log.data.byteLength,
        truncated: log.truncated, changedDuringRead: log.changed, credentialLinesRedacted: log.redacted,
        ...(log.format ? { format: log.format, timeWindowApplied: false } : {}) };
    });
    addFile('logs/sdk-log-capture.json', JSON.stringify({ files: captures }, null, 2));
  }
  const supplemental = diagnosticContext ? buildContextInvestigation(diagnosticContext) : undefined;
  const supplementalExecutionCount = supplemental?.executionEventCount ?? 0;
  const bootInvestigation = buildEvidenceInvestigation(exportedEvents, filteredEvents.length - exportedEvents.length);
  const investigation: EvidenceInvestigation = supplementalExecutionCount > 0 && bootInvestigation.assessment === 'startup_only'
    ? { ...bootInvestigation, assessment: 'supplemental_execution_evidence',
      knownFacts: ['Current-boot selection has no execution boundaries, but separately sampled native/history evidence contains execution records. These records do not establish a current-boot failure or confirmed cause.'],
      nextChecks: ['Compare the reported fault time and selected session with the separately referenced native/history failures; do not treat older records as a reproduction in this boot.'],
    } : bootInvestigation;
  const boundedStatement = Object.fromEntries(Object.entries(caseData.userStatement).map(([key, value]) =>
    [key, typeof value === 'string' ? value.slice(0, 6000) : value]));
  addFile('investigation.json', JSON.stringify({ ...investigation, supplemental,
    capture: { capturedAt, faultAt: faultAt ?? null, environment, scope }, coverage, supplementalExecutionCount,
    userStatement: boundedStatement,
    userStatementTruncated: Object.values(caseData.userStatement).some(value => typeof value === 'string' && value.length > 6000),
    inventory: fileEntries.slice(0, 32).map(file => ({ path: file.path, bytes: file.data.length })),
    inventoryOmitted: Math.max(0, fileEntries.length - 32),
  }, null, 2));


  // 8. summary.md
  const tempManifest: EvidenceManifest = {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    caseId,
    evidenceId,
    parentEvidenceId: input.parentEvidenceId ? sanitizeSafeMetadataString(input.parentEvidenceId, '') : undefined,
    capturedAt,
    faultAt,
    timezone,
    environment,
    scope,
    grants,
    coverage,
    files: [],
    totalUncompressedBytes: 0,
  };
  const summaryMarkdown = renderSummaryMarkdown({
    manifest: tempManifest,
    caseData,
    investigation,
    supplemental,
    inventory: fileEntries.map(file => ({ path: file.path, bytes: file.data.length })),
  });
  addFile('summary.md', Buffer.from(summaryMarkdown, 'utf8'));

  // 9. manifest.json
  // Build file list for manifest (excluding manifest.json itself)
  const manifestFiles: EvidenceFileEntry[] = fileEntries.map(fe => ({
    path: fe.path,
    size: fe.data.length,
    sha256: sha256(fe.data),
  }));

  const manifestData: EvidenceManifest = {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    caseId,
    evidenceId,
    parentEvidenceId: input.parentEvidenceId ? sanitizeSafeMetadataString(input.parentEvidenceId, '') : undefined,
    capturedAt,
    faultAt,
    timezone,
    environment,
    scope,
    grants,
    coverage,
    files: manifestFiles,
    totalUncompressedBytes: runningUnpackedBytes,
  };

  const manifestBuffer = Buffer.from(JSON.stringify(manifestData, null, 2), 'utf8');
  if (runningUnpackedBytes + manifestBuffer.length > EVIDENCE_MAX_UNPACK_BYTES) {
    throw new EvidenceError('unpack_budget_exceeded', 'Total archive size exceeds 32 MiB budget including manifest');
  }

  const finalZipEntries: ZipEntry[] = [
    { path: 'manifest.json', data: manifestBuffer },
    ...fileEntries,
  ];

  const zipBuffer = createZipArchive(finalZipEntries);

  const previewId = randomUUID();
  const preview: EvidencePreview = {
    previewId,
    manifest: manifestData,
    summaryMarkdown,
    caseData,
    files: manifestFiles,
    totalSizeBytes: zipBuffer.length,
    authorizedContent: { note: caseData.userStatement.note ?? null, details: authorizedDetails, triage: authorizedTriage },
  };

  return {
    zipBuffer,
    manifest: manifestData,
    preview,
  };
}

export async function bundleWorkerEntry(
  input: CreateEvidenceBundleInput,
  options?: CreateEvidenceBundleOptions
): Promise<EvidenceBundleResult> {
  return createEvidenceBundle(input, options);
}
