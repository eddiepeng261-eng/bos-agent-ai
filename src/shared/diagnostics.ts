import { SCHEDULED_REASONS, SCHEDULED_RESPONSE_SHAPES, type ScheduledFields, type ScheduledReason, type ScheduledResponseShape } from './scheduled-diagnostics.js';
import { processLifecycleSchema, encodeProcessLifecycle, type ProcessLifecycleFields } from "./process-lifecycle-diagnostics.js";
import { desktopHealthSchema, type DesktopHealth } from "./desktop-health.js";
import { remoteCommandDiagnosticSchema, type RemoteCommandDiagnostic } from "./remote-command-diagnostics.js";
import { phoneTurnSchema, type PhoneTurnFields } from "./phone-turn-diagnostics.js";
import { fileOperationSchema, type FileOperationFact } from "./workspace-files.js";
import { figmaDiagnosticSchema, type FigmaDiagnostic } from "./figma.js";
import { validateObjectProgress, encodeObjectProgress, validateComputerOperation, encodeComputerOperation, type ComputerOperationFields } from './diagnostics-performance.js';
import { RPC_COMMAND_NAMES, RPC_PHASES, RPC_OUTCOMES, type RpcCommandName, type RpcPhase, type RpcOutcome } from './omp-rpc-metadata.js';
import { validateRuntimeFailure, encodeRuntimeFailure, type RuntimeFailureFields } from './diagnostics-runtime-failure.js';
import { modelTransportSchema, type ModelTransportDiagnostics } from './model-transport-diagnostics.js';
import { credentialStorageFactSchema, type CredentialDiagnosticsFields } from './credential-diagnostics.js';
import { hostFailureSchema, replySyncTerminalSchema, type HostFailureFields, type ReplySyncTerminalFields } from './host-failure-diagnostics.js';

// This catalogue intentionally accepts no body, error text, path or arbitrary metadata.
export const DIAGNOSTICS_STORAGE_VERSION = 2;
export const DIAGNOSTICS_LIMITS = Object.freeze({
  eventBytes: 2048, queueBytes: 4 * 1024 * 1024, queueEvents: 4096,
  criticalReserveBytes: 1024 * 1024, criticalReserveEvents: 1024,
  batchEvents: 128, batchBytes: 128 * 1024, inFlight: 2,
  pageEvents: 100, pageBytes: 256 * 1024, scanBytes: 8 * 1024 * 1024,
  diskBytes: 128 * 1024 * 1024, retentionMs: 30 * 86400_000,
  cursorLifetimeMs: 60_000,
});

export interface DiagnosticsScope {
  readonly sessionId?: string;
  readonly generation?: number;
  readonly processGeneration?: string;
  readonly inputSeq?: number;
  readonly runId?: string;
  readonly commandId?: string;
  readonly sourceInstanceId?: string;
  readonly hostOperationId?: string;
}
export interface DiagnosticsInputCause {
  readonly trigger: 'rpc' | 'background';
  readonly rpcId?: string;
  readonly runId?: string;
  readonly queueId?: string;
  readonly causeExecutionId?: string;
  readonly causeToolCallId?: string;
  readonly hostOperationId?: string;
  readonly jobId?: string;
}
export interface DiagnosticsSource extends DiagnosticsInputCause {
  readonly version: 1;
  readonly executionId: string;
}
export const STARTUP_STAGES = Object.freeze([
  'starting', 'electron-ready', 'bootstrap', 'ipc', 'data-directories',
  'runtime-resources', 'credentials-and-oauth', 'desktop-state', 'notifications',
  'theme', 'session-services', 'scheduled-bridge', 'subagents', 'scheduled-tasks',
  'window', 'ready', 'renderer-loaded',
] as const);
export type StartupStageName = typeof STARTUP_STAGES[number];

export const STARTUP_ERROR_CODES = Object.freeze([
  'runtime-integrity', 'runtime-unsupported', 'runtime-resource-missing',
  'desktop-initialization', 'secure_storage_unavailable', 'secure_storage_access_failed',
  'EACCES', 'EPERM', 'ENOENT', 'ENOSPC', 'EINVAL', 'EMFILE', 'EBUSY',
] as const);
export type StartupErrorCode = typeof STARTUP_ERROR_CODES[number];

export const RESOLVER_REASONS = Object.freeze([
  'missing', 'integrity_mismatch', 'hash_mismatch', 'escape', 'not_regular_file', 'unsupported_platform',
] as const);
export type ResolverReason = typeof RESOLVER_REASONS[number];

export const SESSION_LIFECYCLE_REASONS = Object.freeze([
  'unavailable', 'not_directory', 'unauthorized', 'invalid_directory', 'index_error', 'stop_failed', 'cleanup_failed',
] as const);
export type SessionLifecycleReason = typeof SESSION_LIFECYCLE_REASONS[number];

export const AUTH_MODEL_REASONS = Object.freeze([
  'inactive', 'oauth_restart', 'set_model_failed', 'rollback_failed', 'vault_unavailable',
] as const);
export type AuthModelReason = typeof AUTH_MODEL_REASONS[number];

export const SANDBOX_REASONS = Object.freeze([
  'profile_failed', 'spawn_failed', 'unsupported_platform',
] as const);
export type SandboxReason = typeof SANDBOX_REASONS[number];

export const PROMPT_ADMISSION_REASONS = Object.freeze([
  'not_started', 'busy', 'already_preparing', 'cancelled', 'verification_failed', 'attachment_error',
] as const);
export type PromptAdmissionReason = typeof PROMPT_ADMISSION_REASONS[number];

export const PROMPT_CONFIG_REASONS = Object.freeze([
  'compaction_unavailable', 'busy', 'rpc_failed',
] as const);
export type PromptConfigReason = typeof PROMPT_CONFIG_REASONS[number];

export const MESSAGE_QUEUE_REASONS = Object.freeze([
  'native_rejected', 'transport_lost', 'paused', 'not_in_queue', 'mode_conflict',
  'read_only', 'sending', 'not_busy', 'stopping', 'stopped', 'not_withdrawable',
  'stale_run', 'stale_generation', 'queue_control_busy', 'already_interjecting', 'clicked', 'input_failed', 'not_dispatched',
] as const);
export type MessageQueueReason = typeof MESSAGE_QUEUE_REASONS[number];

export const EVENT_QUEUE_REASONS = Object.freeze([
  'apply_error', 'fail_handler_failed',
] as const);
export type EventQueueReason = typeof EVENT_QUEUE_REASONS[number];

export const APPROVAL_REASONS = Object.freeze([
  'denied', 'timeout', 'request_conflict', 'analysis_unavailable', 'provider_safety',
  'computer_busy',
  // The host could not prepare the approved call (invalid or revoked request),
  // so Main cancels it. This is not a credential or model-access failure.
  'preparation_failed',
] as const);
export type ApprovalReason = typeof APPROVAL_REASONS[number];

export const GATEWAY_REASONS = Object.freeze([
  'rejected_budget', 'rejected_credential', 'upstream_error', 'upstream_timeout', 'stream_interrupted', 'detached',
  'rejected', 'unauthorized_origin', 'invalid_capability', 'doctor_grant_revoked',
  'doctor_deadline_exceeded', 'doctor_requests_budget_exhausted', 'method_or_path_disallowed',
  'doctor_input_bytes_exhausted', 'body_too_large', 'model_mismatch', 'upstream_fetch_error',
  'image_model_unsupported', 'image_api_unavailable', 'image_no_images', 'image_authentication', 'image_permission',
  'image_quota', 'image_rate_limit', 'image_timeout', 'image_network', 'image_invalid_request',
  'image_not_found', 'image_context_limit', 'image_upstream', 'image_unknown',
  'image_reference_unsupported',
] as const);
export type GatewayReason = typeof GATEWAY_REASONS[number];

export const WORKTREE_REASONS = Object.freeze([
  'not_in_git', 'no_head', 'branch_exists', 'path_exists', 'add_failed', 'missing_suffix', 'conflict', 'file_limit', 'mode_unsupported', 'concurrent_modification', 'branch_retained',
] as const);
export type WorktreeReason = typeof WORKTREE_REASONS[number];

export const CAPABILITY_REASONS = Object.freeze([
  'mcp_conflict', 'relay_disconnected', 'lease_timeout', 'invalid_config',
] as const);
export type CapabilityReason = typeof CAPABILITY_REASONS[number];

export const RECEIPT_REASONS = Object.freeze([
  'duplicate_json', 'stale_sequence', 'tombstone', 'lifetime_gate', 'schema_mismatch', 'unconfirmed_publication',
] as const);
export type ReceiptReason = typeof RECEIPT_REASONS[number];

export interface DiagnosticsFields extends CredentialDiagnosticsFields {
  "host.remote_command": RemoteCommandDiagnostic;
  "host.phone_turn": PhoneTurnFields;
  "host.app_notification": { readonly operationId: string; readonly outcome: "accepted" | "not_accepted" | "failed" };
  "host.figma": FigmaDiagnostic;
  'computer.operation': ComputerOperationFields;
  'file.operation': FileOperationFact;
  'runtime.failure': RuntimeFailureFields;
  'object.progress': {
    readonly kind: 'message' | 'tool' | 'subagent'; readonly objectRef?: string;
    readonly phase: 'start' | 'update' | 'end' | 'gap';
    readonly stage?: 'thinking_start' | 'thinking_delta' | 'thinking_end' | 'started' | 'pending' | 'running' | 'completed' | 'failed' | 'aborted';
    readonly outcome: 'unknown' | 'succeeded' | 'failed' | 'cancelled' | 'process_lost'; readonly updateCount: number;
    readonly textCodeUnits?: number; readonly argsCodeUnits?: number; readonly outputCodeUnits?: number;
    readonly firstInputSeq?: number; readonly lastInputSeq?: number;
    readonly reason?: 'absent' | 'mapping_missing' | 'limit' | 'disposed';
  };
  'provenance.gap': { readonly boundary: 'message' | 'tool' | 'provenance'; readonly reason: 'absent' | 'invalid' | 'limit'; readonly count: number };
  'execution.observed': { readonly source: DiagnosticsSource };
  'execution.input': { readonly source: DiagnosticsSource; readonly inputCause: DiagnosticsInputCause; readonly messageId: string };
  'execution.ended': { readonly source: DiagnosticsSource; readonly inputCount: number; readonly inputsComplete: boolean };
  'message.observed': { readonly source: DiagnosticsSource; readonly messageId: string; readonly phase: 'start' | 'end' };
  'tool.observed': { readonly source: DiagnosticsSource; readonly toolCallId: string; readonly phase: 'start' | 'end' };
  'input.consumed': { readonly source: DiagnosticsSource; readonly messageId: string; readonly inputCause: DiagnosticsInputCause };
  'history.appended': {
    readonly source: DiagnosticsSource; readonly messageId: string; readonly entryId: string;
    readonly nativeSessionId: string; readonly role: 'user' | 'assistant' | 'toolResult' | 'custom';
  };
  'diagnostics.loss': {
    readonly reason: 'overload' | 'invalid' | 'writer_unavailable';
    readonly count: number; readonly firstSeq: number; readonly lastSeq: number;
    readonly category: 'ordinary' | 'critical';
  };
  'host.health': DesktopHealth;
  'host.startup': {
    readonly operationId: string; readonly stage: StartupStageName; readonly phase: 'enter' | 'complete' | 'failed';
    readonly outcome?: 'succeeded' | 'failed' | 'not_started' | 'outcome_unknown'; readonly errorCode?: StartupErrorCode;
  };
  'host.resolver': {
    readonly operationId: string; readonly role: 'bun' | 'package' | 'cli' | 'adaptation' | 'resource';
    readonly check: 'type' | 'hash' | 'identity' | 'bounds'; readonly outcome: 'succeeded' | 'failed';
    readonly reasonCode?: ResolverReason;
  };
  'session.lifecycle': {
    readonly hostOperationId: string;
    readonly phase: 'workspace_select' | 'workspace_auth' | 'directory_prepare' | 'spawn' | 'index_commit' | 'cleanup' | 'compensation';
    readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'not_started' | 'outcome_unknown';
    readonly reasonCode?: SessionLifecycleReason;
  };
  'host.auth_model': {
    readonly hostOperationId: string; readonly authRoute: 'api_key' | 'oauth' | 'custom' | 'unsupported';
    readonly action: 'check' | 'bind' | 'revoke' | 'retarget' | 'rollback';
    readonly outcome: 'succeeded' | 'failed' | 'noop' | 'restart_required';
    readonly modelRef?: string; readonly reasonCode?: AuthModelReason;
  };
  'host.sandbox': {
    readonly hostOperationId: string; readonly requestedPolicy: 'default' | 'ask' | 'plan' | 'danger-full-access' | 'custom';
    readonly actualCapability: 'seatbelt' | 'process_isolated' | 'unsupported';
    readonly phase: 'prepare_profile' | 'spawn' | 'ready' | 'revoke'; readonly outcome: 'succeeded' | 'failed';
    readonly reasonCode?: SandboxReason;
  };
  'prompt.admission': {
    readonly hostOperationId: string;
    readonly phase: 'received' | 'accepted' | 'draft_committed' | 'reserved' | 'authorized' | 'input_prepared' | 'dispatched' | 'cancelled';
    readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'rejected'; readonly reasonCode?: PromptAdmissionReason;
  };
  'prompt.config': {
    readonly hostOperationId: string; readonly item: 'thinking' | 'compaction' | 'retry' | 'custom';
    readonly outcome: 'succeeded' | 'failed'; readonly reasonCode?: PromptConfigReason;
  };
  'rpc.command': {
    readonly command: RpcCommandName; readonly phase: RpcPhase; readonly outcome: RpcOutcome;
    readonly correlation: 'matched' | 'unknown' | 'absent';
    readonly commandId?: string; readonly queueId?: string; readonly jobId?: string; readonly scheduledRunId?: string; readonly durationMs?: number;
  };
  'host.message_queue': {
    readonly queueId: string; readonly queueRevision: number;
    readonly action: 'enqueued' | 'dispatching' | 'native_rejected' | 'delivery_observed' | 'restored' | 'withdrawn' | 'paused' | 'ui_availability' | 'ui_interject_click' | 'interject_attempted' | 'interject_rejected';
    readonly availability?: 'enabled' | 'disabled';
    readonly outcome: 'succeeded' | 'failed' | 'noop' | 'outcome_unknown'; readonly reasonCode?: MessageQueueReason;
  };
  'host.event_queue': {
    readonly eventRef: string; readonly stage: 'enqueued' | 'start' | 'apply_succeeded' | 'apply_failed' | 'recovered' | 'dropped';
    readonly queueDurationMs?: number; readonly outcome: 'succeeded' | 'failed'; readonly reasonCode?: EventQueueReason;
  };
  'host.approval': {
    readonly approvalId: string; readonly toolCallId?: string;
    readonly decision: 'requested' | 'approved' | 'rejected' | 'manual_approved' | 'manual_rejected' | 'auto_approved' | 'auto_rejected' | 'revoked' | 'timeout';
    readonly phase: 'classified' | 'review_started' | 'review_completed' | 'grant_committed' | 'response_sent' | 'executed' | 'failed';
    readonly outcome: 'succeeded' | 'failed'; readonly reasonCode?: ApprovalReason;
  };
  'gateway.request': {
    readonly transport?: ModelTransportDiagnostics;
    readonly hostOperationId: string; readonly bindingId: string;
    readonly phase: 'bound' | 'rejected' | 'upstream_dispatched' | 'headers_received' | 'first_byte' | 'completed' | 'aborted' | 'detached';
    readonly httpStatus?: number; readonly byteCount?: number; readonly outcome: 'succeeded' | 'failed' | 'cancelled';
    readonly reasonCode?: GatewayReason; readonly modelRef?: string;
    /** Coarse request shape for a local admission rejection. Never the path itself. */
    readonly requestShape?: { readonly method: 'POST' | 'GET' | 'other'; readonly path: 'allowed' | 'not_allowed' | 'encoded' };
  };
  'host.worktree': {
    readonly worktreeOperationId: string;
    readonly phase: 'checkout' | 'journal_committed' | 'relocation' | 'verified' | 'apply' | 'checkout_removed' | 'index_cleared';
    readonly filesCount?: number; readonly retainedBranch?: boolean; readonly outcome: 'succeeded' | 'failed' | 'partial';
    readonly reasonCode?: WorktreeReason;
  };
  'host.scheduled': ScheduledFields;
  'host.capability': {
    readonly capabilityId: string; readonly kind: 'browser' | 'mcp' | 'vault' | 'store';
    readonly phase: 'attach' | 'revoke' | 'commit' | 'cleanup' | 'rollback';
    readonly outcome: 'succeeded' | 'failed' | 'unavailable' | 'invalid'; readonly reasonCode?: CapabilityReason;
  };
  'projection.prepared': {
    readonly publicationRef: string; readonly sequence: number; readonly batchCount: number;
    readonly status?: 'idle' | 'starting' | 'running' | 'waiting_input' | 'stopping' | 'retrying' | 'compacting' | 'failed' | 'stopped' | 'settled';
    readonly busy?: boolean; readonly generation?: number; readonly queueRevision?: number;
    readonly queuedCount?: number; readonly approvalCount?: number; readonly toolCount?: number; readonly inFlightCount?: number;
    readonly queuedWithdrawableCount?: number; readonly lastQueuedWithdrawable?: boolean;
    readonly lastToolRef?: string; readonly lastApprovalRef?: string; readonly lastQueuedRef?: string;
  };
  'renderer.receipt': {
    readonly publicationRef?: string; readonly decision: 'adopted' | 'duplicate' | 'stale' | 'removed' | 'lifetime_rejected' | 'schema_rejected';
    readonly sequence: number; readonly transitionKind: 'initial' | 'terminal' | 'queue' | 'approval' | 'tool' | 'batch_progress';
    readonly batchCount?: number; readonly reasonCode?: ReceiptReason;
  };
  'process.lifecycle': ProcessLifecycleFields;
  'host.failure': HostFailureFields;
  'host.reply_sync': ReplySyncTerminalFields;
}
export type DiagnosticsName = keyof DiagnosticsFields;
export type DiagnosticsEvent = {
  [K in DiagnosticsName]: {
    readonly schemaVersion: 1; readonly eventId: string; readonly appBootId: string;
    readonly eventSeq: number; readonly observedAt: number; readonly buildRef: string;
    readonly runtimeRef: string; readonly scope: DiagnosticsScope; readonly name: K;
    readonly fields: DiagnosticsFields[K];
  }
}[DiagnosticsName];
export type EmitResult = Readonly<{ status: 'admitted'; eventId: string }> |
  Readonly<{ status: 'invalid'; reason?: 'fields' | 'oversize' }> |
  Readonly<{ status: 'dropped' | 'closed' }>;
export type DiagnosticsIssue = 'missing' | 'expired' | 'cleared' | 'corrupt' |
  'unsupported' | 'unsealed' | 'scan_limit';
export interface DiagnosticsFilter {
  readonly appBootId: string;
  /** Matches the persisted DiagnosticsScope reference; producers own business-ID mapping. */
  readonly sessionId?: string;
  readonly name?: DiagnosticsName;
  readonly from?: number;
  readonly to?: number;
  readonly authorizationRevision: number;
}
export interface DiagnosticsPageRequest {
  readonly filter: DiagnosticsFilter;
  readonly cursor?: string;
  /** Optional captured boundary; cursor pages retain and validate the same watermark. */
  readonly watermark?: number;
  /** `newest` walks back from the watermark so a bounded export keeps recent evidence. */
  readonly direction?: 'oldest' | 'newest';
}
export interface DiagnosticsPage {
  readonly events: readonly DiagnosticsEvent[];
  readonly cursor?: string;
  readonly watermark: number;
  readonly issues: readonly DiagnosticsIssue[];
  readonly scannedBytes: number;
  readonly encodedBytes: number;
}
export class DiagnosticsError extends Error {
  constructor(readonly code: 'invalid' | 'conflict' | 'missing' | 'expired' | 'corrupt' |
    'unsupported' | 'capacity' | 'busy' | 'writer_unavailable', message: string = code) {
    super(message); this.name = 'DiagnosticsError';
  }
}

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
export function isDiagnosticsId(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value);
}
function record(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new DiagnosticsError('invalid');
}
function keys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new DiagnosticsError('invalid');
}
/** Coarse shape of a request the local gateway refused; the path itself is never recorded. */
function validateGatewayRequestShape(value: unknown): void {
  record(value); keys(value, ['method', 'path']);
  if (!['POST', 'GET', 'other'].includes(value.method as string) ||
    !['allowed', 'not_allowed', 'encoded'].includes(value.path as string)) throw new DiagnosticsError('invalid');
}
function integer(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
export function validateScope(value: unknown): asserts value is DiagnosticsScope {
  record(value); keys(value, ['sessionId', 'generation', 'processGeneration', 'inputSeq', 'runId', 'commandId', 'sourceInstanceId', 'hostOperationId']);
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (key === 'generation' || key === 'inputSeq' ? !integer(item) : !isDiagnosticsId(item)) throw new DiagnosticsError('invalid');
  }
}
export function validateInputCause(value: unknown): asserts value is DiagnosticsInputCause {
  record(value);
  keys(value, ['trigger', 'rpcId', 'runId', 'queueId', 'causeExecutionId', 'causeToolCallId', 'hostOperationId', 'jobId']);
  validateCauseMembers(value);
}
function validateCauseMembers(value: Record<string, unknown>): void {
  if (!['rpc', 'background'].includes(value.trigger as string)) throw new DiagnosticsError('invalid');
  for (const key of ['rpcId', 'runId', 'queueId', 'causeExecutionId', 'causeToolCallId', 'hostOperationId', 'jobId']) {
    if (value[key] !== undefined && !isDiagnosticsId(value[key])) throw new DiagnosticsError('invalid');
  }
  if (value.trigger === 'rpc' && !isDiagnosticsId(value.rpcId)) throw new DiagnosticsError('invalid');
}
export function validateSource(value: unknown): asserts value is DiagnosticsSource {
  record(value);
  keys(value, ['version', 'executionId', 'trigger', 'rpcId', 'runId', 'queueId', 'causeExecutionId', 'causeToolCallId', 'hostOperationId', 'jobId']);
  if (value.version !== 1 || !isDiagnosticsId(value.executionId)) throw new DiagnosticsError('invalid');
  validateCauseMembers(value);
}
export function validateFields(name: unknown, value: unknown): asserts value is DiagnosticsFields[DiagnosticsName] {
  record(value);
  switch (name) {
    case 'host.credential_storage':
      if (!credentialStorageFactSchema.safeParse(value).success) throw new DiagnosticsError('invalid');
      return;
    case 'host.app_notification':
      keys(value, ['operationId', 'outcome']);
      if (!isDiagnosticsId(value.operationId) || !['accepted', 'not_accepted', 'failed'].includes(value.outcome as string)) throw new DiagnosticsError('invalid');
      return;
    case 'host.remote_command':
      if (!remoteCommandDiagnosticSchema.safeParse(value).success) throw new DiagnosticsError('invalid');
      return;
    case 'host.phone_turn':
      if (!phoneTurnSchema.safeParse(value).success) throw new DiagnosticsError('invalid');
      return;
    case 'host.figma':
      if (!figmaDiagnosticSchema.safeParse(value).success) throw new DiagnosticsError('invalid');
      return;
    case 'runtime.failure':
      validateRuntimeFailure(value);
      if (value.source !== undefined) validateSource(value.source);
      return;
    case 'object.progress': validateObjectProgress(value); return;
    case 'computer.operation': validateComputerOperation(value); return;
    case 'file.operation': if (!fileOperationSchema.safeParse(value).success) throw new DiagnosticsError('invalid'); return;
    case 'execution.observed': keys(value, ['source']); validateSource(value.source); return;
    case 'execution.input':
      keys(value, ['source', 'inputCause', 'messageId']); validateSource(value.source); validateInputCause(value.inputCause);
      if (!isDiagnosticsId(value.messageId)) throw new DiagnosticsError('invalid');
      return;
    case 'execution.ended':
      keys(value, ['source', 'inputCount', 'inputsComplete']); validateSource(value.source);
      if (!integer(value.inputCount) || typeof value.inputsComplete !== 'boolean') throw new DiagnosticsError('invalid');
      return;
    case 'message.observed':
      keys(value, ['source', 'messageId', 'phase']); validateSource(value.source);
      if (!isDiagnosticsId(value.messageId) || !['start', 'end'].includes(value.phase as string)) throw new DiagnosticsError('invalid');
      return;
    case 'tool.observed':
      keys(value, ['source', 'toolCallId', 'phase']); validateSource(value.source);
      if (!isDiagnosticsId(value.toolCallId) || !['start', 'end'].includes(value.phase as string)) throw new DiagnosticsError('invalid');
      return;
    case 'input.consumed':
      keys(value, ['source', 'messageId', 'inputCause']); validateSource(value.source); validateInputCause(value.inputCause);
      if (!isDiagnosticsId(value.messageId)) throw new DiagnosticsError('invalid');
      return;
    case 'history.appended':
      keys(value, ['source', 'messageId', 'entryId', 'nativeSessionId', 'role']); validateSource(value.source);
      if (![value.messageId, value.entryId, value.nativeSessionId].every(isDiagnosticsId) ||
        !['user', 'assistant', 'toolResult', 'custom'].includes(value.role as string)) throw new DiagnosticsError('invalid');
      return;
    case 'diagnostics.loss':
      keys(value, ['reason', 'count', 'firstSeq', 'lastSeq', 'category']);
      if (!['overload', 'invalid', 'writer_unavailable'].includes(value.reason as string) ||
        !['ordinary', 'critical'].includes(value.category as string) ||
        ![value.count, value.firstSeq, value.lastSeq].every(integer) ||
        Number(value.count) < 1 || Number(value.firstSeq) > Number(value.lastSeq)) throw new DiagnosticsError('invalid');
      return;
    case 'provenance.gap':
      keys(value, ['boundary', 'reason', 'count']);
      if (!['message', 'tool', 'provenance'].includes(value.boundary as string) ||
        !['absent', 'invalid', 'limit'].includes(value.reason as string) ||
        !integer(value.count) || value.count === 0) throw new DiagnosticsError('invalid');
      return;
    case 'host.health':
      if (!desktopHealthSchema.safeParse(value).success) throw new DiagnosticsError('invalid');
      return;
    case 'host.startup':
      keys(value, ['operationId', 'stage', 'phase', 'outcome', 'errorCode']);
      if (!isDiagnosticsId(value.operationId) || !STARTUP_STAGES.includes(value.stage as StartupStageName) ||
        !['enter', 'complete', 'failed'].includes(value.phase as string) ||
        (value.outcome !== undefined && !['succeeded', 'failed', 'not_started', 'outcome_unknown'].includes(value.outcome as string)) ||
        (value.errorCode !== undefined && !STARTUP_ERROR_CODES.includes(value.errorCode as StartupErrorCode))) throw new DiagnosticsError('invalid');
      return;
    case 'host.resolver':
      keys(value, ['operationId', 'role', 'check', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.operationId) ||
        !['bun', 'package', 'cli', 'adaptation', 'resource'].includes(value.role as string) ||
        !['type', 'hash', 'identity', 'bounds'].includes(value.check as string) ||
        !['succeeded', 'failed'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !RESOLVER_REASONS.includes(value.reasonCode as ResolverReason))) throw new DiagnosticsError('invalid');
      return;
    case 'session.lifecycle':
      keys(value, ['hostOperationId', 'phase', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.hostOperationId) ||
        !['workspace_select', 'workspace_auth', 'directory_prepare', 'spawn', 'index_commit', 'cleanup', 'compensation'].includes(value.phase as string) ||
        !['succeeded', 'failed', 'cancelled', 'not_started', 'outcome_unknown'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !SESSION_LIFECYCLE_REASONS.includes(value.reasonCode as SessionLifecycleReason))) throw new DiagnosticsError('invalid');
      return;
    case 'host.auth_model':
      keys(value, ['hostOperationId', 'authRoute', 'action', 'outcome', 'modelRef', 'reasonCode']);
      if (!isDiagnosticsId(value.hostOperationId) ||
        !['api_key', 'oauth', 'custom', 'unsupported'].includes(value.authRoute as string) ||
        !['check', 'bind', 'revoke', 'retarget', 'rollback'].includes(value.action as string) ||
        !['succeeded', 'failed', 'noop', 'restart_required'].includes(value.outcome as string) ||
        (value.modelRef !== undefined && !isDiagnosticsId(value.modelRef)) ||
        (value.reasonCode !== undefined && !AUTH_MODEL_REASONS.includes(value.reasonCode as AuthModelReason))) throw new DiagnosticsError('invalid');
      return;
    case 'host.sandbox':
      keys(value, ['hostOperationId', 'requestedPolicy', 'actualCapability', 'phase', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.hostOperationId) ||
        !['default', 'ask', 'plan', 'danger-full-access', 'custom'].includes(value.requestedPolicy as string) ||
        !['seatbelt', 'process_isolated', 'unsupported'].includes(value.actualCapability as string) ||
        !['prepare_profile', 'spawn', 'ready', 'revoke'].includes(value.phase as string) ||
        !['succeeded', 'failed'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !SANDBOX_REASONS.includes(value.reasonCode as SandboxReason))) throw new DiagnosticsError('invalid');
      return;
    case 'prompt.admission':
      keys(value, ['hostOperationId', 'phase', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.hostOperationId) ||
        !['received', 'accepted', 'draft_committed', 'reserved', 'authorized', 'input_prepared', 'dispatched', 'cancelled'].includes(value.phase as string) ||
        !['succeeded', 'failed', 'cancelled', 'rejected'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !PROMPT_ADMISSION_REASONS.includes(value.reasonCode as PromptAdmissionReason))) throw new DiagnosticsError('invalid');
      return;
    case 'prompt.config':
      keys(value, ['hostOperationId', 'item', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.hostOperationId) ||
        !['thinking', 'compaction', 'retry', 'custom'].includes(value.item as string) ||
        !['succeeded', 'failed'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !PROMPT_CONFIG_REASONS.includes(value.reasonCode as PromptConfigReason))) throw new DiagnosticsError('invalid');
      return;
    case 'rpc.command':
      keys(value, ['command', 'phase', 'outcome', 'correlation', 'commandId', 'queueId', 'jobId', 'scheduledRunId', 'durationMs']);
      if (!RPC_COMMAND_NAMES.includes(value.command as RpcCommandName) ||
        !RPC_PHASES.includes(value.phase as RpcPhase) || !RPC_OUTCOMES.includes(value.outcome as RpcOutcome) ||
        !['matched', 'unknown', 'absent'].includes(value.correlation as string) ||
        (value.commandId !== undefined && !isDiagnosticsId(value.commandId)) ||
        (value.queueId !== undefined && !isDiagnosticsId(value.queueId)) ||
        (value.jobId !== undefined && !isDiagnosticsId(value.jobId)) ||
        (value.scheduledRunId !== undefined && !isDiagnosticsId(value.scheduledRunId)) ||
        (value.durationMs !== undefined && !integer(value.durationMs)) ||
        (value.correlation === 'matched' && !isDiagnosticsId(value.commandId)) ||
        (value.correlation === 'absent' && value.commandId !== undefined)) throw new DiagnosticsError('invalid');
      if (value.phase === 'accepted' || value.phase === 'dispatched') {
        if (value.outcome !== 'pending' || value.correlation !== 'matched') throw new DiagnosticsError('invalid');
      } else if (value.phase === 'response') {
        if (value.correlation === 'matched'
          ? value.outcome !== 'succeeded' && value.outcome !== 'native_rejected'
          : value.outcome !== 'outcome_unknown') throw new DiagnosticsError('invalid');
      } else if (value.phase === 'local_rejected') {
        if (value.outcome !== 'not_started' || value.correlation !== 'matched') throw new DiagnosticsError('invalid');
      } else if (value.phase === 'cancelled') {
        if ((value.outcome !== 'not_started' && value.outcome !== 'outcome_unknown') ||
          value.correlation !== 'matched') throw new DiagnosticsError('invalid');
      } else if (value.outcome !== 'outcome_unknown') throw new DiagnosticsError('invalid');
      return;
    case 'host.message_queue':
      keys(value, ['queueId', 'queueRevision', 'action', 'availability', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.queueId) || !integer(value.queueRevision) ||
        !['enqueued', 'dispatching', 'native_rejected', 'delivery_observed', 'restored', 'withdrawn', 'paused', 'ui_availability', 'ui_interject_click', 'interject_attempted', 'interject_rejected'].includes(value.action as string) ||
        (value.availability !== undefined && !['enabled', 'disabled'].includes(value.availability as string)) ||
        !['succeeded', 'failed', 'noop', 'outcome_unknown'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !MESSAGE_QUEUE_REASONS.includes(value.reasonCode as MessageQueueReason)) ||
        (value.action === 'ui_availability' && (value.availability === undefined ||
          (value.availability === 'disabled' && value.reasonCode === undefined))) ||
        (value.action !== 'ui_availability' && value.availability !== undefined)) throw new DiagnosticsError('invalid');
      return;
    case 'host.event_queue':
      keys(value, ['eventRef', 'stage', 'queueDurationMs', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.eventRef) ||
        !['enqueued', 'start', 'apply_succeeded', 'apply_failed', 'recovered', 'dropped'].includes(value.stage as string) ||
        (value.queueDurationMs !== undefined && !integer(value.queueDurationMs)) ||
        !['succeeded', 'failed'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !EVENT_QUEUE_REASONS.includes(value.reasonCode as EventQueueReason))) throw new DiagnosticsError('invalid');
      return;
    case 'host.approval':
      keys(value, ['approvalId', 'toolCallId', 'decision', 'phase', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.approvalId) || (value.toolCallId !== undefined && !isDiagnosticsId(value.toolCallId)) ||
        !['requested', 'approved', 'rejected', 'manual_approved', 'manual_rejected', 'auto_approved', 'auto_rejected', 'revoked', 'timeout'].includes(value.decision as string) ||
        !['classified', 'review_started', 'review_completed', 'grant_committed', 'response_sent', 'executed', 'failed'].includes(value.phase as string) ||
        !['succeeded', 'failed'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !APPROVAL_REASONS.includes(value.reasonCode as ApprovalReason))) throw new DiagnosticsError('invalid');
      return;
    case 'gateway.request':
      keys(value, ['hostOperationId', 'bindingId', 'phase', 'httpStatus', 'byteCount', 'outcome', 'reasonCode', 'modelRef', 'transport', 'requestShape']);
      if (value.transport !== undefined && !modelTransportSchema.safeParse(value.transport).success) throw new DiagnosticsError('invalid');
      if (value.requestShape !== undefined) validateGatewayRequestShape(value.requestShape);
      if (!isDiagnosticsId(value.hostOperationId) || !isDiagnosticsId(value.bindingId) ||
        !['bound', 'rejected', 'upstream_dispatched', 'headers_received', 'first_byte', 'completed', 'aborted', 'detached'].includes(value.phase as string) ||
        (value.httpStatus !== undefined && !integer(value.httpStatus)) ||
        (value.byteCount !== undefined && !integer(value.byteCount)) ||
        !['succeeded', 'failed', 'cancelled'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !GATEWAY_REASONS.includes(value.reasonCode as GatewayReason)) ||
        (value.modelRef !== undefined && !isDiagnosticsId(value.modelRef))) throw new DiagnosticsError('invalid');
      return;
    case 'host.worktree':
      keys(value, ['worktreeOperationId', 'phase', 'filesCount', 'retainedBranch', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.worktreeOperationId) ||
        !['checkout', 'journal_committed', 'relocation', 'verified', 'apply', 'checkout_removed', 'index_cleared'].includes(value.phase as string) ||
        (value.filesCount !== undefined && !integer(value.filesCount)) ||
        (value.retainedBranch !== undefined && typeof value.retainedBranch !== 'boolean') ||
        !['succeeded', 'failed', 'partial'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !WORKTREE_REASONS.includes(value.reasonCode as WorktreeReason))) throw new DiagnosticsError('invalid');
      return;
    case 'host.scheduled':
      keys(value, ['taskId', 'scheduledRunId', 'phase', 'outcome', 'reasonCode', 'saveBoundary', 'sideEffect', 'responseShape']);
      if (!isDiagnosticsId(value.taskId) ||
        (value.scheduledRunId !== undefined && !isDiagnosticsId(value.scheduledRunId)) ||
        !['approval', 'created', 'admission', 'session_created', 'dispatched', 'response_received', 'completed', 'final_save', 'recovery', 'cancel', 'revoked', 'paused'].includes(value.phase as string) ||
        !['started', 'succeeded', 'failed', 'timeout', 'recovered', 'cancelled', 'skipped', 'outcome_unknown'].includes(value.outcome as string) ||
        (value.saveBoundary !== undefined && !['create', 'admission', 'session', 'finish', 'recovery', 'skip'].includes(value.saveBoundary as string)) ||
        (value.sideEffect !== undefined && !['none', 'session_created', 'prompt_invoked', 'execution_returned'].includes(value.sideEffect as string)) ||
        (value.reasonCode !== undefined && !SCHEDULED_REASONS.includes(value.reasonCode as ScheduledReason)) ||
        (value.responseShape !== undefined && (value.phase !== 'response_received' || !SCHEDULED_RESPONSE_SHAPES.includes(value.responseShape as ScheduledResponseShape)))) throw new DiagnosticsError('invalid');
      return;
    case 'host.capability':
      keys(value, ['capabilityId', 'kind', 'phase', 'outcome', 'reasonCode']);
      if (!isDiagnosticsId(value.capabilityId) ||
        !['browser', 'mcp', 'vault', 'store'].includes(value.kind as string) ||
        !['attach', 'revoke', 'commit', 'cleanup', 'rollback'].includes(value.phase as string) ||
        !['succeeded', 'failed', 'unavailable', 'invalid'].includes(value.outcome as string) ||
        (value.reasonCode !== undefined && !CAPABILITY_REASONS.includes(value.reasonCode as CapabilityReason))) throw new DiagnosticsError('invalid');
      return;
    case 'projection.prepared':
      keys(value, ['publicationRef', 'sequence', 'batchCount', 'status', 'busy', 'generation', 'queueRevision', 'queuedCount', 'approvalCount', 'toolCount', 'inFlightCount', 'queuedWithdrawableCount', 'lastQueuedWithdrawable', 'lastToolRef', 'lastApprovalRef', 'lastQueuedRef']);
      if (!isDiagnosticsId(value.publicationRef) || !integer(value.sequence) || !integer(value.batchCount) || value.batchCount === 0 ||
        (value.status !== undefined && !['idle', 'starting', 'running', 'waiting_input', 'stopping', 'retrying', 'compacting', 'failed', 'stopped', 'settled'].includes(value.status as string)) ||
        (value.busy !== undefined && typeof value.busy !== 'boolean') ||
        ['generation', 'queueRevision', 'queuedCount', 'approvalCount', 'toolCount', 'inFlightCount', 'queuedWithdrawableCount'].some(key => value[key] !== undefined && !integer(value[key])) ||
        (value.lastQueuedWithdrawable !== undefined && typeof value.lastQueuedWithdrawable !== 'boolean') ||
        ['lastToolRef', 'lastApprovalRef', 'lastQueuedRef'].some(key => value[key] !== undefined && !isDiagnosticsId(value[key])))
        throw new DiagnosticsError('invalid');
      return;
    case 'renderer.receipt':
      keys(value, ['publicationRef', 'decision', 'sequence', 'transitionKind', 'batchCount', 'reasonCode']);
      if ((value.publicationRef !== undefined && !isDiagnosticsId(value.publicationRef)) ||
        !['adopted', 'duplicate', 'stale', 'removed', 'lifetime_rejected', 'schema_rejected'].includes(value.decision as string) ||
        !integer(value.sequence) ||
        !['initial', 'terminal', 'queue', 'approval', 'tool', 'batch_progress'].includes(value.transitionKind as string) ||
        (value.batchCount !== undefined && !integer(value.batchCount)) ||
        (value.reasonCode !== undefined && !RECEIPT_REASONS.includes(value.reasonCode as ReceiptReason))) throw new DiagnosticsError('invalid');
      return;
    case 'process.lifecycle':
      if (!processLifecycleSchema.safeParse(value).success) throw new DiagnosticsError('invalid');
      return;
    case 'host.failure':
      if (!hostFailureSchema.safeParse(value).success) throw new DiagnosticsError('invalid');
      return;
    case 'host.reply_sync':
      if (!replySyncTerminalSchema.safeParse(value).success) throw new DiagnosticsError('invalid');
      return;
    default: throw new DiagnosticsError('invalid');
  }
}
export function validateEvent(value: unknown): asserts value is DiagnosticsEvent {
  record(value);
  keys(value, ['schemaVersion', 'eventId', 'appBootId', 'eventSeq', 'observedAt', 'buildRef', 'runtimeRef', 'scope', 'name', 'fields']);
  if (value.schemaVersion !== 1 || !isDiagnosticsId(value.appBootId) || !integer(value.eventSeq) ||
    value.eventSeq === 0 || !integer(value.observedAt) || !isDiagnosticsId(value.buildRef) ||
    !isDiagnosticsId(value.runtimeRef) || value.eventId !== `${value.appBootId}:${value.eventSeq}`) throw new DiagnosticsError('invalid');
  validateScope(value.scope); validateFields(value.name, value.fields);
  if (value.name === 'diagnostics.loss' && 'lastSeq' in value.fields &&
      (value.fields.firstSeq < 1 || value.fields.lastSeq >= value.eventSeq)) throw new DiagnosticsError('invalid');
}
export const DIAGNOSTICS_NAMES: readonly DiagnosticsName[] = Object.freeze([
  'host.credential_storage',
  'execution.observed', 'execution.input', 'execution.ended', 'message.observed', 'tool.observed',
  'object.progress', 'runtime.failure', 'computer.operation', 'file.operation',
  'input.consumed', 'history.appended', 'diagnostics.loss', 'provenance.gap',
  'host.health', 'host.startup', 'host.resolver', 'session.lifecycle', 'host.auth_model', 'host.sandbox',
  'rpc.command', 'host.phone_turn',
  'prompt.admission', 'prompt.config', 'host.message_queue', 'host.event_queue',
  'host.approval', 'gateway.request', 'host.worktree', 'host.scheduled', 'host.capability',
  'projection.prepared', 'renderer.receipt', 'process.lifecycle', 'host.failure', 'host.reply_sync', 'host.figma', 'host.remote_command', 'host.app_notification',
]);
export function validateFilter(value: unknown): asserts value is DiagnosticsFilter {
  record(value); keys(value, ['appBootId', 'sessionId', 'name', 'from', 'to', 'authorizationRevision']);
  if (!isDiagnosticsId(value.appBootId) || !integer(value.authorizationRevision) ||
    (value.sessionId !== undefined && !isDiagnosticsId(value.sessionId)) ||
    (value.name !== undefined && !DIAGNOSTICS_NAMES.includes(value.name as DiagnosticsName)) ||
    (value.from !== undefined && !integer(value.from)) || (value.to !== undefined && !integer(value.to)) ||
    (value.from !== undefined && value.to !== undefined && Number(value.from) > Number(value.to))) throw new DiagnosticsError('invalid');
}
export function captureDiagnosticsInputCause(cause: DiagnosticsInputCause): DiagnosticsInputCause {
  return { trigger: cause.trigger, rpcId: cause.rpcId, runId: cause.runId, queueId: cause.queueId,
    causeExecutionId: cause.causeExecutionId, causeToolCallId: cause.causeToolCallId,
    hostOperationId: cause.hostOperationId, jobId: cause.jobId };
}
export function captureDiagnosticsSource(source: DiagnosticsSource): DiagnosticsSource {
  return { version: source.version, executionId: source.executionId, ...captureDiagnosticsInputCause(source) };
}

// Validated catalogue strings are ASCII without JSON escapes. Counts include one spare comma per object.
// No JSON allocation or body traversal in Main; writer independently checks actual encoded size.
export function estimateEventBytes(event: DiagnosticsEvent): number {
  return encodedBound(event);
}
function encodedBound(value: unknown): number {
  if (typeof value === 'string') return value.length + 2;
  if (typeof value === 'number') return value === 0 ? 1 : Math.floor(Math.log10(value)) + 1;
  if (typeof value === 'boolean') return value ? 4 : 5;
  if (!value || typeof value !== 'object') throw new DiagnosticsError('invalid');
  let bytes = 2;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const item: unknown = Reflect.get(value, key);
    if (item !== undefined) bytes += key.length + 4 + encodedBound(item);
  }
  return bytes;
}

// Fixed property order makes idempotence independent of caller object insertion order.
export function encodeEventFields(name: DiagnosticsName, fields: DiagnosticsFields[DiagnosticsName]): Record<string, unknown> {
  switch (name) {
    case 'host.credential_storage': return credentialStorageFactSchema.parse(fields);
    case 'runtime.failure': return encodeRuntimeFailure(fields as RuntimeFailureFields);
    case 'object.progress': return encodeObjectProgress(fields as DiagnosticsFields['object.progress']);
    case 'computer.operation': return encodeComputerOperation(fields as ComputerOperationFields);
    case 'execution.observed':
    case 'execution.input':
    case 'execution.ended':
    case 'message.observed':
    case 'tool.observed':
    case 'input.consumed':
    case 'history.appended': {
      const source = 'source' in fields && fields.source ? captureDiagnosticsSource(fields.source) : undefined;
      return {
        ...(source ? { source } : {}),
        ...('inputCause' in fields ? { inputCause: captureDiagnosticsInputCause(fields.inputCause) } : {}),
        ...('inputCount' in fields ? { inputCount: fields.inputCount, inputsComplete: fields.inputsComplete } : {}),
        ...('toolCallId' in fields ? { toolCallId: fields.toolCallId } : {}),
        ...('phase' in fields ? { phase: fields.phase } : {}),
        ...('messageId' in fields ? { messageId: fields.messageId } : {}),
        ...('entryId' in fields ? { entryId: fields.entryId, nativeSessionId: fields.nativeSessionId, role: fields.role } : {}),
      };
    }
    case 'diagnostics.loss':
      return { reason: (fields as DiagnosticsFields['diagnostics.loss']).reason, count: (fields as DiagnosticsFields['diagnostics.loss']).count, firstSeq: (fields as DiagnosticsFields['diagnostics.loss']).firstSeq, lastSeq: (fields as DiagnosticsFields['diagnostics.loss']).lastSeq, category: (fields as DiagnosticsFields['diagnostics.loss']).category };
    case 'provenance.gap':
      return { boundary: (fields as DiagnosticsFields['provenance.gap']).boundary, reason: (fields as DiagnosticsFields['provenance.gap']).reason, count: (fields as DiagnosticsFields['provenance.gap']).count };
    case 'host.health': return desktopHealthSchema.parse(fields);
    case 'host.startup': {
      const f = fields as DiagnosticsFields['host.startup'];
      return { operationId: f.operationId, stage: f.stage, phase: f.phase, ...(f.outcome ? { outcome: f.outcome } : {}), ...(f.errorCode ? { errorCode: f.errorCode } : {}) };
    }
    case 'host.resolver': {
      const f = fields as DiagnosticsFields['host.resolver'];
      return { operationId: f.operationId, role: f.role, check: f.check, outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'session.lifecycle': {
      const f = fields as DiagnosticsFields['session.lifecycle'];
      return { hostOperationId: f.hostOperationId, phase: f.phase, outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'host.auth_model': {
      const f = fields as DiagnosticsFields['host.auth_model'];
      return { hostOperationId: f.hostOperationId, authRoute: f.authRoute, action: f.action, outcome: f.outcome, ...(f.modelRef ? { modelRef: f.modelRef } : {}), ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'host.sandbox': {
      const f = fields as DiagnosticsFields['host.sandbox'];
      return { hostOperationId: f.hostOperationId, requestedPolicy: f.requestedPolicy, actualCapability: f.actualCapability, phase: f.phase, outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'prompt.admission': {
      const f = fields as DiagnosticsFields['prompt.admission'];
      return { hostOperationId: f.hostOperationId, phase: f.phase, outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'prompt.config': {
      const f = fields as DiagnosticsFields['prompt.config'];
      return { hostOperationId: f.hostOperationId, item: f.item, outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'rpc.command': {
      const f = fields as DiagnosticsFields['rpc.command'];
      return { command: f.command, phase: f.phase, outcome: f.outcome, correlation: f.correlation,
        ...(f.commandId !== undefined ? { commandId: f.commandId } : {}),
        ...(f.queueId !== undefined ? { queueId: f.queueId } : {}),
        ...(f.jobId !== undefined ? { jobId: f.jobId } : {}),
        ...(f.scheduledRunId !== undefined ? { scheduledRunId: f.scheduledRunId } : {}),
        ...(f.durationMs !== undefined ? { durationMs: f.durationMs } : {}) };
    }
    case 'host.message_queue': {
      const f = fields as DiagnosticsFields['host.message_queue'];
      return { queueId: f.queueId, queueRevision: f.queueRevision, action: f.action,
        ...(f.availability ? { availability: f.availability } : {}), outcome: f.outcome,
        ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'host.event_queue': {
      const f = fields as DiagnosticsFields['host.event_queue'];
      return { eventRef: f.eventRef, stage: f.stage, ...(f.queueDurationMs !== undefined ? { queueDurationMs: f.queueDurationMs } : {}), outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'host.approval': {
      const f = fields as DiagnosticsFields['host.approval'];
      return { approvalId: f.approvalId, ...(f.toolCallId ? { toolCallId: f.toolCallId } : {}), decision: f.decision, phase: f.phase, outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'gateway.request': {
      const f = fields as DiagnosticsFields['gateway.request'];
      // The shape is the only discriminator an admission rejection offers; keep it persisted.
      return { hostOperationId: f.hostOperationId, bindingId: f.bindingId, phase: f.phase, ...(f.httpStatus !== undefined ? { httpStatus: f.httpStatus } : {}), ...(f.byteCount !== undefined ? { byteCount: f.byteCount } : {}), outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}), ...(f.modelRef ? { modelRef: f.modelRef } : {}), ...(f.transport ? { transport: modelTransportSchema.parse(f.transport) } : {}), ...(f.requestShape ? { requestShape: { method: f.requestShape.method, path: f.requestShape.path } } : {}) };
    }
    case 'host.worktree': {
      const f = fields as DiagnosticsFields['host.worktree'];
      return { worktreeOperationId: f.worktreeOperationId, phase: f.phase, ...(f.filesCount !== undefined ? { filesCount: f.filesCount } : {}), ...(f.retainedBranch !== undefined ? { retainedBranch: f.retainedBranch } : {}), outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'host.scheduled': {
      const f = fields as DiagnosticsFields['host.scheduled'];
      return { taskId: f.taskId, ...(f.scheduledRunId ? { scheduledRunId: f.scheduledRunId } : {}), phase: f.phase, outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}), ...(f.saveBoundary ? { saveBoundary: f.saveBoundary } : {}), ...(f.sideEffect ? { sideEffect: f.sideEffect } : {}), ...(f.responseShape ? { responseShape: f.responseShape } : {}) };
    }
    case 'host.capability': {
      const f = fields as DiagnosticsFields['host.capability'];
      return { capabilityId: f.capabilityId, kind: f.kind, phase: f.phase, outcome: f.outcome, ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'projection.prepared': {
      const f = fields as DiagnosticsFields['projection.prepared'];
      return { publicationRef: f.publicationRef, sequence: f.sequence, batchCount: f.batchCount,
        ...(f.status !== undefined ? { status: f.status } : {}), ...(f.busy !== undefined ? { busy: f.busy } : {}),
        ...(f.generation !== undefined ? { generation: f.generation } : {}), ...(f.queueRevision !== undefined ? { queueRevision: f.queueRevision } : {}),
        ...(f.queuedCount !== undefined ? { queuedCount: f.queuedCount } : {}), ...(f.approvalCount !== undefined ? { approvalCount: f.approvalCount } : {}),
        ...(f.toolCount !== undefined ? { toolCount: f.toolCount } : {}), ...(f.inFlightCount !== undefined ? { inFlightCount: f.inFlightCount } : {}),
        ...(f.queuedWithdrawableCount !== undefined ? { queuedWithdrawableCount: f.queuedWithdrawableCount } : {}),
        ...(f.lastQueuedWithdrawable !== undefined ? { lastQueuedWithdrawable: f.lastQueuedWithdrawable } : {}),
        ...(f.lastToolRef ? { lastToolRef: f.lastToolRef } : {}), ...(f.lastApprovalRef ? { lastApprovalRef: f.lastApprovalRef } : {}),
        ...(f.lastQueuedRef ? { lastQueuedRef: f.lastQueuedRef } : {}) };
    }
    case 'renderer.receipt': {
      const f = fields as DiagnosticsFields['renderer.receipt'];
      return { ...(f.publicationRef ? { publicationRef: f.publicationRef } : {}), decision: f.decision, sequence: f.sequence, transitionKind: f.transitionKind, ...(f.batchCount !== undefined ? { batchCount: f.batchCount } : {}), ...(f.reasonCode ? { reasonCode: f.reasonCode } : {}) };
    }
    case 'process.lifecycle': {
      const f = fields as DiagnosticsFields['process.lifecycle'];
      return encodeProcessLifecycle(f);
    }
    case 'host.app_notification': {
      const f = fields as DiagnosticsFields['host.app_notification'];
      return { operationId: f.operationId, outcome: f.outcome };
    }
    case 'host.remote_command': return remoteCommandDiagnosticSchema.parse(fields);
    case 'host.phone_turn': return phoneTurnSchema.parse(fields);
    case 'host.figma': return figmaDiagnosticSchema.parse(fields);
    case 'file.operation': return fileOperationSchema.parse(fields);
    case 'host.failure': return hostFailureSchema.parse(fields);
    case 'host.reply_sync': return replySyncTerminalSchema.parse(fields);
    default:
      throw new DiagnosticsError('invalid');
  }
}

export function encodeEvent(event: DiagnosticsEvent): string {
  const fields = encodeEventFields(event.name, event.fields);
  return JSON.stringify({ schemaVersion: 1, eventId: event.eventId, appBootId: event.appBootId,
    eventSeq: event.eventSeq, observedAt: event.observedAt, buildRef: event.buildRef, runtimeRef: event.runtimeRef,
    scope: { sessionId: event.scope.sessionId, generation: event.scope.generation,
      processGeneration: event.scope.processGeneration, inputSeq: event.scope.inputSeq, runId: event.scope.runId,
      commandId: event.scope.commandId, sourceInstanceId: event.scope.sourceInstanceId,
      hostOperationId: event.scope.hostOperationId }, name: event.name, fields });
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

export { validateDiagnosticLiveSample, type DiagnosticLiveSample } from "./diagnostics-performance.js";

export const DIAGNOSTICS_CANONICAL_SOURCES = Object.freeze([
  'host.credential_storage',
  'host.health', 'host.startup', 'host.resolver', 'session.lifecycle', 'host.auth_model', 'host.sandbox',
  'rpc.command',
  'prompt.admission', 'prompt.config', 'host.message_queue', 'host.event_queue',
  'host.approval', 'gateway.request', 'host.worktree', 'host.scheduled', 'host.capability',
  'omp.provenance', 'projection.prepared', 'renderer.receipt', 'process.lifecycle', 'host.failure', 'host.reply_sync', 'host.figma', 'host.remote_command', 'host.app_notification',
  'object.progress', 'runtime.failure', 'computer.operation', 'file.operation',
] as const);
export type DiagnosticsCanonicalSource = typeof DIAGNOSTICS_CANONICAL_SOURCES[number];

// A filtered event list proves only the boundaries it contains, never the
// completeness of the session/time range from which it was selected.
export function exportDiagnosticsCoverage(events: readonly DiagnosticsEvent[], issues: readonly string[] = []): EvidenceCoverage {
  const bySource: Record<string, DiagnosticsEvent[]> = {};
  for (const source of DIAGNOSTICS_CANONICAL_SOURCES) bySource[source] = [];
  let lossCount = 0;
  let gapCount = 0;
  for (const event of events) {
    if (event.name === 'diagnostics.loss') { lossCount += event.fields.count; continue; }
    if (event.name === 'provenance.gap') { gapCount += event.fields.count; continue; }
    const name = event.name === 'host.phone_turn' ? 'host.remote_command' : event.name;
    const source = Object.hasOwn(bySource, name) ? name : 'omp.provenance';
    bySource[source].push(event);
  }
  const coverageIssues = [...issues];
  if (lossCount && !coverageIssues.includes('diagnostics_loss')) coverageIssues.push('diagnostics_loss');
  if (gapCount && !coverageIssues.includes('provenance_gap')) coverageIssues.push('provenance_gap');
  // Boot sealing and policy exclusions do not invalidate observed boundaries.
  // Conversely, an event filter never proves whole-application completeness.
  const corrupt = issues.includes('corrupt');
  const degraded = issues.some(issue => ['corrupt', 'expired', 'cleared', 'scan_limit', 'unsupported', 'missing',
    'writer_unavailable', 'writer_failed', 'diagnostics_loss', 'provenance_gap'].includes(issue)) || lossCount > 0 || gapCount > 0;
  const sources: Record<string, EvidenceSourceCoverage> = {};
  for (const source of DIAGNOSTICS_CANONICAL_SOURCES) {
    const selected = bySource[source];
    sources[source] = {
      status: corrupt ? 'missing' : selected.length === 0
        ? (issues.includes('missing') ? 'missing' : 'uncovered')
        : !degraded && coverageBoundaries(source, selected, events) ? 'covered' : 'partial',
      eventCount: selected.length,
    };
  }
  return { status: corrupt || events.length === 0 ? 'unavailable' : 'partial', issues: coverageIssues, sources };
}

function coverageBoundaries(source: DiagnosticsCanonicalSource, events: readonly DiagnosticsEvent[], all: readonly DiagnosticsEvent[]): boolean {
  const groups = new Map<string, DiagnosticsEvent[]>();
  for (const event of events) {
    const fields = event.fields;
    const operation = 'hostOperationId' in fields ? fields.hostOperationId
      : 'operationId' in fields ? fields.operationId
      : 'source' in fields && fields.source ? fields.source.executionId
      : 'queueId' in fields ? fields.queueId
      : 'eventRef' in fields ? fields.eventRef
      : 'publicationRef' in fields ? fields.publicationRef
      : event.scope.hostOperationId ?? event.scope.processGeneration;
    if (!operation) return false;
    if ('hostOperationId' in fields && event.scope.hostOperationId && fields.hostOperationId !== event.scope.hostOperationId) return false;
    const key = JSON.stringify([event.appBootId, event.scope.sessionId, event.scope.processGeneration, operation,
      event.name === 'host.startup' ? event.fields.stage : undefined]);
    const group = groups.get(key);
    if (group) group.push(event); else groups.set(key, [event]);
  }
  const ordered = (group: readonly DiagnosticsEvent[], start: (event: DiagnosticsEvent) => boolean,
    terminal: (event: DiagnosticsEvent) => boolean) =>
    group.some(first => start(first) && group.some(last => terminal(last) && last.eventSeq >= first.eventSeq));
  for (const group of groups.values()) {
    switch (source) {
      case 'host.startup':
        if (!ordered(group, event => event.name === 'host.startup' && event.fields.phase === 'enter',
          event => event.name === 'host.startup' && ['complete', 'failed'].includes(event.fields.phase))) return false;
        break;
      case 'session.lifecycle':
        if (!ordered(group, event => event.name === 'session.lifecycle' && event.fields.phase === 'workspace_select',
          event => event.name === 'session.lifecycle' &&
            (event.fields.phase === 'index_commit' || event.fields.phase === 'cleanup' || event.fields.outcome === 'cancelled'))) return false;
        break;
      case 'prompt.admission':
        if (!ordered(group, event => event.name === 'prompt.admission' && event.fields.phase === 'received',
          event => event.name === 'prompt.admission' &&
            (event.fields.phase === 'dispatched' || event.fields.phase === 'cancelled' || event.fields.outcome === 'failed' || event.fields.outcome === 'rejected'))) return false;
        break;
      case 'prompt.config':
        if (!['thinking', 'compaction', 'retry'].every(item =>
          group.some(event => event.name === 'prompt.config' && event.fields.item === item))) return false;
        break;
      case 'host.message_queue':
        if (!ordered(group, event => event.name === 'host.message_queue' && event.fields.action === 'enqueued',
          event => event.name === 'host.message_queue' && event.fields.outcome === 'succeeded' &&
            ['delivery_observed', 'withdrawn'].includes(event.fields.action))) return false;
        break;
      case 'host.event_queue':
        if (!ordered(group, event => event.name === 'host.event_queue' && event.fields.stage === 'enqueued',
          event => event.name === 'host.event_queue' && ['apply_succeeded', 'apply_failed', 'dropped'].includes(event.fields.stage))) return false;
        break;
      case 'process.lifecycle':
        if (!ordered(group, event => event.name === 'process.lifecycle' && event.fields.phase === 'spawned',
          event => event.name === 'process.lifecycle' && event.fields.phase === 'exit_confirmed')) return false;
        break;
      case 'projection.prepared':
      case 'renderer.receipt':
        if (!group.every(event => {
          const ref = 'publicationRef' in event.fields ? event.fields.publicationRef : undefined;
          return !!ref && all.some(candidate => candidate.appBootId === event.appBootId &&
            candidate.scope.sessionId === event.scope.sessionId && candidate.name === 'projection.prepared' &&
            candidate.fields.publicationRef === ref) &&
            all.some(candidate => candidate.appBootId === event.appBootId &&
              candidate.scope.sessionId === event.scope.sessionId && candidate.name === 'renderer.receipt' &&
              candidate.fields.publicationRef === ref && candidate.fields.decision === 'adopted' &&
              candidate.fields.reasonCode !== 'unconfirmed_publication');
        })) return false;
        break;
      case 'omp.provenance': {
        const start = group.find(event => event.name === 'execution.observed');
        const end = group.find(event => event.name === 'execution.ended');
        if (!start || !end || end.name !== 'execution.ended' || !end.fields.inputsComplete || end.eventSeq <= start.eventSeq) return false;
        const inputs = group.filter(event => event.name === 'execution.input');
        if (inputs.length !== end.fields.inputCount) return false;
        for (const event of group) {
          if (event.name !== 'message.observed' && event.name !== 'tool.observed') continue;
          const identity = event.name === 'message.observed' ? event.fields.messageId : event.fields.toolCallId;
          if (!['start', 'end'].every(phase => group.some(candidate =>
            candidate.name === event.name && 'phase' in candidate.fields && candidate.fields.phase === phase &&
            ('messageId' in candidate.fields ? candidate.fields.messageId : 'toolCallId' in candidate.fields ? candidate.fields.toolCallId : undefined) === identity))) return false;
        }
        break;
      }
      // These sources currently lack an exhaustive start/terminal contract.
      // An isolated success, failure or approval does not prove a full operation.
      default: return false;
    }
  }
  return groups.size > 0;
}
