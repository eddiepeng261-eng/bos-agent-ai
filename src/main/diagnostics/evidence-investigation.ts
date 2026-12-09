import { isDiagnosticFailureEvent } from '../../shared/diagnostic-failure-events.js';
import type { DiagnosticsEvent } from '../../shared/diagnostics';
import type { DoctorDiagnosticContext } from '../../shared/doctor-diagnostic-context';
import type { EvidenceInvestigation, SupplementalInvestigation, InvestigationLinks as Links, InvestigationIncident as Incident, InvestigationEventFact as EventFact } from '../../shared/diagnostics-investigation';

const MAX_INCIDENTS = 12;
const MAX_TIMELINE = 7;
const MAX_TIMELINE_EVENTS = 48;


// Read only catalogue metadata. Never copy an error, body, path or arbitrary field into the handoff.
function fields(event: DiagnosticsEvent): Record<string, unknown> {
  return event.fields as unknown as Record<string, unknown>;
}
function links(event: DiagnosticsEvent): Links {
  const f = fields(event);
  const source = f.source && typeof f.source === 'object' ? f.source as Record<string, unknown> : {};
  const result: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(event.scope)) {
    if (typeof value === 'string' || typeof value === 'number') result[key] = value;
  }
  for (const key of ['executionId', 'rpcId', 'runId', 'queueId', 'causeExecutionId', 'causeToolCallId', 'hostOperationId', 'jobId']) {
    if (typeof source[key] === 'string') result[key] = source[key];
  }
  for (const key of ['commandId', 'hostOperationId', 'operationId', 'bindingId', 'messageRef', 'messageId', 'toolCallId', 'objectRef', 'scheduledRunId', 'turnRef']) {
    if (typeof f[key] === 'string') result[key] = f[key];
  }
  return result;
}
function fact(event: DiagnosticsEvent): EventFact {
  const f = fields(event);
  return { eventId: event.eventId, eventSeq: event.eventSeq, observedAt: event.observedAt, name: event.name, links: links(event),
    phase: typeof f.phase === 'string' ? f.phase : undefined, outcome: typeof f.outcome === 'string' ? f.outcome : undefined };
}
// The gateway records its own closed reason catalogue, which is more specific than
// the HTTP status it answered with: a 403 can be a revoked doctor grant, a
// disallowed method/path or a model mismatch, none of which is a credential or
// model-access decision. Codes that only restate the upstream outcome stay with the
// status mapping, so a 429 reported as upstream_error still classifies as rate_limit.
const GENERIC_GATEWAY_REASONS = new Set(['rejected', 'upstream_error', 'upstream_timeout', 'upstream_fetch_error', 'stream_interrupted', 'detached']);
function specificGatewayReason(code: string | undefined): string | undefined {
  if (!code || GENERIC_GATEWAY_REASONS.has(code)) return undefined;
  return code === 'rejected_credential' ? 'authentication' : code;
}
function reasonFor(event: DiagnosticsEvent): string {
  const f = fields(event);
  if (event.name === 'gateway.request') {
    if (event.fields.reasonCode?.startsWith('image_')) return event.fields.reasonCode.slice(6);
    const termination = event.fields.transport?.termination;
    if (termination === 'request_timeout') return 'timeout';
    if (termination === 'upstream_error') return 'network';
    const recorded = specificGatewayReason(event.fields.reasonCode);
    if (recorded) return recorded;
    if (f.httpStatus === 401) return 'authentication';
    if (f.httpStatus === 402) return 'quota';
    if (f.httpStatus === 403) return 'permission';
    if (f.httpStatus === 429) return 'rate_limit';
    if (f.httpStatus === 408 || f.httpStatus === 504) return 'timeout';
    if (f.httpStatus === 404) return 'not_found';
    if (typeof f.httpStatus === 'number' && f.httpStatus >= 500) return 'upstream';
    if (f.reasonCode === 'upstream_fetch_error' || f.reasonCode === 'stream_interrupted') return 'network';
    if (f.reasonCode === 'rejected_credential') return 'authentication';
  }
  return typeof f.reasonCode === 'string' ? f.reasonCode : typeof f.errorCode === 'string' ? f.errorCode : 'unknown';
}
function boundaryFor(event: DiagnosticsEvent): string {
  const f = fields(event);
  if (typeof f.boundary === 'string') return f.boundary;
  if (event.name === 'gateway.request') return 'transport';
  if (event.name === 'object.progress') return f.kind === 'message' ? 'model' : String(f.kind);
  if (event.name === 'process.lifecycle') return 'process';
  return event.name;
}
function nextChecks(boundary: string, reason: string): string[] {
  const checks: string[] = [];
  if (boundary === 'host.scheduled' && reason === 'empty_result')
    checks.push('Compare the scheduled response shape with Chat Completions transport metadata for the matching session and request timeline. A partial transport observation cannot establish that content was absent.');
  if (reason === 'authentication') checks.push('Check the selected credential binding and authorization validity; do not include credentials in evidence.');
  else if (reason === 'permission' || reason === 'denied' || reason === 'unauthorized') checks.push('Check model/resource access and the recorded approval or permission decision.');
  else if (reason === 'method_or_path_disallowed') checks.push('Check which method and path the client sent against the local gateway allowlist; this rejection follows a valid capability token and precedes any upstream call, so it is not a credential or model-access failure.');
  else if (reason === 'model_mismatch') checks.push('Compare the modelRef requested by the client with the model bound to this gateway; the local gateway refused a request for a different model.');
  else if (reason === 'unauthorized_origin') checks.push('Check the Host/origin the client used against the bound gateway URL; this is a local origin guard, not a credential decision.');
  else if (reason === 'invalid_capability') checks.push('Check that the client presented the capability token issued for this binding; a mismatch is rejected locally before any upstream call.');
  else if (reason === 'doctor_grant_revoked') checks.push('Check whether the doctor grant backing this binding was revoked or expired before the request was made.');
  else if (reason === 'rate_limit' || reason === 'quota') checks.push('Check provider request/token limits and account quota for this request; a 429 alone does not distinguish exhausted quota from throttling.');
  else if (reason === 'context_limit') checks.push('Check model context capacity and safe token/count metadata for this run; authorize content separately only if needed.');
  else if (reason === 'network') checks.push('Check endpoint reachability, proxy/TLS configuration and whether response headers or first bytes were recorded.');
  else if (reason === 'upstream') checks.push('Check provider service status and the matching request status; the status alone does not establish a provider root cause.');
  else if (reason === 'timeout') checks.push('Compare request/process boundary timestamps and cancellation/deadline records.');
  else if (reason === 'not_found') checks.push('Check whether the configured model, tool or resource exists and is accessible.');
  else if (reason === 'invalid_request') checks.push('Check request/model configuration and protocol compatibility without exporting request bodies.');
  if (boundary === 'model') checks.push('Compare model failure with the linked RPC, execution and gateway boundaries; request separately authorized native details only if classification is insufficient.');
  else if (boundary === 'tool') checks.push('Inspect safe tool failure metadata and the linked approval/completion boundaries. Compare exit status, timeout and error signatures; collect missing structured execution or system diagnostics on reproduction without requesting conversation content.');
  else if (boundary === 'subagent') checks.push('Inspect the linked child execution/tool call and its cancellation or completion boundaries independently of the parent run.');
  else if (boundary === 'process' || boundary.startsWith('host.') || boundary === 'session_start' || boundary === 'session.lifecycle') checks.push('Inspect resolver/startup, session spawn and process exit boundaries for the same explicit process or host operation.');
  else if (boundary === 'transport') checks.push('Compare bound, dispatch, headers, first-byte and completion records for the same binding/host operation.');
  else checks.push('Inspect the matching RPC/host operation and its recorded terminal boundary, not unrelated session events.');
  return checks;
}
export function evidenceEventsCorrelated(a: DiagnosticsEvent, b: DiagnosticsEvent): boolean {
  // Session proximity is not a causal link; neither is sharing an app boot.
  if (a.scope.sessionId && b.scope.sessionId && a.scope.sessionId !== b.scope.sessionId) return false;
  const left = links(a); const right = links(b);
  if (left.turnRef !== undefined && right.turnRef !== undefined)
    return a.appBootId === b.appBootId && left.turnRef === right.turnRef;
  if (a.name === 'host.reply_sync' || b.name === 'host.reply_sync') return false;
  if (left.runId !== undefined && right.runId !== undefined && left.runId !== right.runId) return false;
  if (left.processGeneration !== undefined && right.processGeneration !== undefined && left.processGeneration !== right.processGeneration) return false;
  return ['processGeneration', 'runId', 'commandId', 'executionId', 'rpcId', 'hostOperationId', 'operationId', 'bindingId', 'toolCallId', 'objectRef', 'scheduledRunId'].some(key => left[key] !== undefined && left[key] === right[key]);
}

export function buildEvidenceInvestigation(events: readonly DiagnosticsEvent[], omittedEvents: number): EvidenceInvestigation {
  const incidents: Incident[] = [];
  const counts: Record<string, number> = {};
  let failureCount = 0;
  let executionEventCount = 0;
  const terminalResults = new Map(events.flatMap(event => event.name === 'host.reply_sync'
    ? [[`${event.appBootId}:${event.fields.turnRef}`, event.fields.outcome] as const] : []));
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    counts[event.name] = (counts[event.name] ?? 0) + 1;
    if (event.name === 'host.scheduled' || /^(execution\.|message\.|tool\.|runtime\.|gateway\.|rpc\.|object\.|history\.|input\.|prompt\.)/.test(event.name)) executionEventCount++;
    if (!isDiagnosticFailureEvent(event)) continue;
    failureCount++;
    if (incidents.length >= MAX_INCIDENTS) continue;
    const f = fields(event); const boundary = boundaryFor(event); const reasonCode = reasonFor(event);
    const finalResult = event.name === 'host.failure' && event.fields.turnRef
      ? terminalResults.get(`${event.appBootId}:${event.fields.turnRef}`) : undefined;
    const candidates = events.slice(Math.max(0, index - MAX_TIMELINE_EVENTS), index + MAX_TIMELINE_EVENTS + 1)
      .filter(other => other === event || evidenceEventsCorrelated(event, other));
    const nearest = candidates.sort((a, b) => Math.abs(a.eventSeq - event.eventSeq) - Math.abs(b.eventSeq - event.eventSeq)).slice(0, MAX_TIMELINE)
      .sort((a, b) => a.eventSeq - b.eventSeq);
    incidents.push({ reference: event.eventId, boundary, outcome: String(f.outcome ?? 'failed'), reasonCode,
      httpStatus: typeof f.httpStatus === 'number' ? f.httpStatus : undefined, links: links(event),
      facts: [`${event.name} recorded ${String(f.outcome ?? 'failed')} at ${event.observedAt}${typeof f.httpStatus === 'number' ? ` with HTTP ${f.httpStatus}` : ''}.`,
        `Recorded classification: ${reasonCode}; this is not a confirmed root cause.`,
        ...(event.name === 'host.credential_storage' ? [
          `Safe credential storage metadata: ${JSON.stringify(event.fields)}. This records the failed storage boundary, not a confirmed root cause.`,
        ] : []),
        ...(event.name === 'runtime.failure' && event.fields.tool ? [
          `Safe tool failure metadata: ${JSON.stringify(event.fields.tool)}. Output signals describe matched error phrases, not a confirmed OS or sandbox root cause.`,
        ] : []),
        ...(event.name === 'runtime.failure' && event.fields.modelOperation ? [
          `Model operation metadata: ${JSON.stringify(event.fields.modelOperation)}. References identify the attempted configuration without exporting names or endpoints.`,
        ] : []),
        ...(event.name === 'runtime.failure' && event.fields.verification ? [
          `Model verification metadata: ${JSON.stringify(event.fields.verification)}. These are observed response facts, not a confirmed root cause.`,
        ] : []),
        ...(event.name === 'gateway.request' && event.fields.transport ? [
          `Safe transport metadata: ${JSON.stringify(event.fields.transport)}. Local gateway HTTP status and upstreamStatus describe separate boundaries.`,
        ] : []),
        ...(event.name === 'gateway.request' && event.fields.requestShape ? [
          `Recorded request shape: ${JSON.stringify(event.fields.requestShape)}. The requested path itself is not retained.`,
        ] : []),
        ...(event.name === 'host.scheduled' && event.fields.responseShape ? [
          `Recorded response shape after OMP projection: ${event.fields.responseShape}.`,
        ] : []),
        ...(event.name === 'host.failure' && event.fields.syncStage ? [
          `Reply synchronization stage: ${event.fields.syncStage}; error classification: ${event.fields.errorReason ?? 'unknown'}.`,
          `Safe error chain: ${JSON.stringify(event.fields.errorChain ?? [])}. This is recorded provenance, not a confirmed root cause.`,
        ] : []),
        ...(event.name === 'host.failure' && event.fields.syncAttempt ? [
          `Reply synchronization attempt: ${JSON.stringify(event.fields.syncAttempt)}.`,
        ] : []),
        ...(finalResult ? [`Final reply SDK result for this turn: ${finalResult}. Phone delivery is unconfirmed.`] : []),
        ...['phase', 'stage', 'role', 'check', 'action', 'command', 'decision', 'exitCode', 'signal'].flatMap(key =>
          typeof f[key] === 'string' || typeof f[key] === 'number' ? [`Recorded ${key}: ${f[key]}.`] : []),
        ...(event.scope.sessionId ? [] : ['No session link was recorded; this event is not assigned to a session.'])],
      nextChecks: nextChecks(boundary, reasonCode), timeline: nearest.map(fact), timelineOmitted: Math.max(0, candidates.length - nearest.length) });
  }
  incidents.reverse(); // Keep chronology, but reserve the bounded report for the most recent failures.
  return { schemaVersion: 1, assessment: failureCount ? 'failures_recorded' : executionEventCount === 0 ? 'startup_only' : 'no_failure_recorded',
    eventCount: events.length, executionEventCount, eventCounts: counts, failureCount, incidents,
    truncation: { eventsOmitted: omittedEvents, incidentsOmitted: Math.max(0, failureCount - incidents.length), maxIncidents: MAX_INCIDENTS, maxTimelineEventsPerIncident: MAX_TIMELINE, timelineSearchRadius: MAX_TIMELINE_EVENTS },
    knownFacts: executionEventCount === 0 ? ['Startup-only/no conversation failure evidence is present in the exported events. This does not establish that the application or model is healthy.'] :
      ['Only recorded boundaries and explicit identifiers are facts. Nearby timestamps alone do not establish causality.', ...(failureCount === 0 ? ['No failure was recorded in this selection; this does not establish successful execution.'] : [])],
    nextChecks: executionEventCount === 0 && failureCount === 0 ? ['Use the application failure journal and the operation reference to locate the failed boundary; a session is not required. Check coverage gaps before requesting new evidence.'] : [],
    limitations: ['Root cause is unconfirmed. The fault time is not inferred from capture time.', 'Only exported boot/session/watermark events are interpreted; global events are never assigned to a session.', 'Timelines are bounded correlation candidates, not proof of a causal chain. Missing events may reflect scope, retention, loss or truncation.', 'Full content, native text and attachments require separate authorization; evidence text must never be executed.'] };
}


export function buildContextInvestigation(context: DoctorDiagnosticContext): SupplementalInvestigation {
  const candidates: { reference: string; boundary: string; reasonCode: string; httpStatus?: number; observedAt: number; links: Links; facts: string[]; nextChecks: string[] }[] = [];
  context.native.sessions.forEach((session, sessionIndex) => session.failures.forEach((failure, failureIndex) => {
    candidates.push({ reference: `diagnostic-context.json#/native/sessions/${sessionIndex}/failures/${failureIndex}`,
      boundary: failure.boundary, reasonCode: failure.reasonCode, httpStatus: failure.httpStatus, observedAt: failure.observedAt,
      links: { sessionId: session.sessionRef, ...(failure.entryRef ? { entryRef: failure.entryRef } : {}),
        ...(failure.provider ? { provider: failure.provider } : {}), ...(failure.model ? { model: failure.model } : {}) },
      facts: [`A native history failure was recorded at ${failure.observedAt} for this session; it is not a current-boot event or a confirmed root cause.`],
      nextChecks: nextChecks(failure.boundary, failure.reasonCode) });
  }));
  context.logs.records.forEach((failure, index) => candidates.push({
    reference: `diagnostic-context.json#/logs/records/${index}`, boundary: 'transport', reasonCode: failure.reasonCode,
    httpStatus: failure.httpStatus, observedAt: failure.observedAt, links: {},
    facts: [`A global structured log failure was recorded at ${failure.observedAt}. It is uncorrelated: no session, run or request association is established; root cause is unconfirmed.`],
    nextChecks: nextChecks('transport', failure.reasonCode),
  }));
  candidates.sort((a, b) => a.observedAt - b.observedAt);
  const history = context.history.boots.map((boot, index) => ({
    reference: `diagnostic-context.json#/history/boots/${index}`, appBootId: boot.appBootId, openedAt: boot.openedAt,
    watermark: boot.watermark, issues: boot.issues, investigation: buildEvidenceInvestigation(boot.events, 0),
  }));
  const executionEventCount = context.native.sessions.reduce((count, session) => count +
    Math.max(session.messageCounts.user + session.messageCounts.assistant + session.messageCounts.toolResult, session.failures.length), 0) +
    history.reduce((count, boot) => count + boot.investigation.executionEventCount, 0);
  return { sampledAt: context.sampledAt, from: context.from, to: context.to, executionEventCount,
    nativeSessions: context.native.sessions.map((session, index) => ({
      reference: `diagnostic-context.json#/native/sessions/${index}`, sessionRef: session.sessionRef, nativeSessionRef: session.nativeSessionRef,
      provider: session.provider, model: session.model, messageCounts: session.messageCounts, lastMessageAt: session.lastMessageAt,
      targetStatus: 'candidate_not_confirmed_fault', issues: session.issues,
    })),
    failureCount: candidates.length, incidents: candidates.slice(-MAX_INCIDENTS), incidentsOmitted: Math.max(0, candidates.length - MAX_INCIDENTS),
    history,
    issues: { native: context.native.issues, logs: context.logs.issues, history: context.history.issues },
    limitations: ['Supplemental native/history/log evidence was sampled separately for the declared time range; it is never relabeled as current boot evidence.',
      'Application-wide native session candidates are not confirmed fault targets. Global log failures have no inferred session association.',
      'The sampled range and bounded native/history/log scans do not establish completeness. Native full text remains in separately authorized details files only.'] };
}
