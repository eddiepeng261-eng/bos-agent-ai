export const SCHEDULED_REASONS = Object.freeze([
  'denied', 'request_conflict', 'capability_revoked', 'final_save_failed', 'disposed',
  'project_unavailable', 'task_running', 'misfire', 'request_cancelled', 'execution_failed', 'execution_outcome_unknown', 'operation_failed', 'run_timeout',
  'consecutive_failures', 'deferred', 'source_busy', 'misfire_expired', 'empty_result', 'query_failed',
] as const);
export type ScheduledReason = typeof SCHEDULED_REASONS[number];
export const SCHEDULED_RESPONSE_SHAPES = ['text', 'thinking_only', 'tools_without_text', 'empty'] as const;
export type ScheduledResponseShape = typeof SCHEDULED_RESPONSE_SHAPES[number];

export interface ScheduledFields {
  readonly taskId: string; readonly scheduledRunId?: string;
  readonly phase: 'approval' | 'created' | 'admission' | 'session_created' | 'dispatched' | 'response_received' | 'completed' | 'final_save' | 'recovery' | 'cancel' | 'revoked' | 'paused';
  readonly outcome: 'started' | 'succeeded' | 'failed' | 'timeout' | 'recovered' | 'cancelled' | 'skipped' | 'outcome_unknown'; readonly reasonCode?: ScheduledReason;
  readonly saveBoundary?: 'create' | 'admission' | 'session' | 'finish' | 'recovery' | 'skip';
  readonly sideEffect?: 'none' | 'session_created' | 'prompt_invoked' | 'execution_returned';
  readonly responseShape?: ScheduledResponseShape;
}
