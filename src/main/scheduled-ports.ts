import type { DiagnosticsFields, DiagnosticsScope } from "../shared/diagnostics";
import type {
  ScheduledProjectOption,
  ScheduledProjectRef,
  ScheduledRunReport,
} from "../shared/scheduled";
import type { HostDiagnosticsAdapter } from "./diagnostics/host-adapter";
import type { ScheduledNotificationCommit } from "./notifications/service";
import type { ScheduledReadQuery } from "../shared/scheduled-read-query";

export interface ScheduledReadQueries {
  identify(query: ScheduledReadQuery): Promise<string>;
  execute(query: ScheduledReadQuery, binding: string, signal: AbortSignal): Promise<string>;
}

export type ScheduledFact = DiagnosticsFields["host.scheduled"];
export type ScheduledFactDetail = Pick<ScheduledFact, "reasonCode" | "saveBoundary" | "sideEffect" | "responseShape">;
export interface ScheduledPromptResult {
  status: string;
  output: string;
  report?: ScheduledRunReport;
  error?: string;
  hasThinking?: boolean;
  hasToolCalls?: boolean;
}

export interface ScheduledDiagnosticContext {
  readonly scope: DiagnosticsScope;
  readonly taskId: string;
  readonly scheduledRunId?: string;
}

export interface ScheduledNotifications {
  runStarted?(runId: string): void;
  runReleased?(runId: string): void;
  registerSession(sessionId: string, taskId: string, runId: string): void;
  releaseSession(sessionId: string, runId: string): void;
  committed(commit: ScheduledNotificationCommit): void;
  targetsChanged(): void;
  readonly hostDiagnostics?: Pick<HostDiagnosticsAdapter, "recordScheduled">;
}

export interface ScheduledWorkspace {
  cwdForSession(sessionId: string): Promise<string>;
  scheduledWorkspaceCwd(): Promise<string>;
  listScheduledProjects(): Promise<ScheduledProjectOption[]>;
  resolveScheduledProject(
    ref: ScheduledProjectRef,
  ): Promise<ScheduledProjectOption>;
  projectForScheduledSource(sessionId: string): Promise<ScheduledProjectOption>;
  subscribeScheduledProjects(handler: () => void): () => void;
  createScheduledSession(
    cwd: string,
    name: string,
    unbound?: boolean,
  ): Promise<{ getSessionId(): string }>;
  /** Whether a source conversation still exists and how much history it holds. */
  scheduledConversationState?(
    sessionId: string,
  ): Promise<{ available: boolean; messageCount: number }>;
}

export interface ScheduledAgent {
  stopScheduledPrompt?(sessionId: string): Promise<void>;
  /**
   * A user turn is already running in this conversation. A follow-up run waits
   * for it instead of preempting it (optimization spec 7.1).
   */
  isScheduledSessionBusy?(sessionId: string): boolean;
  /**
   * Whether a scheduled session is waiting for the user. A run that waits is
   * reported as waiting instead of looking busy forever (PRD 9).
   */
  scheduledSessionState?(sessionId: string): Promise<{
    phase: "running" | "waiting_input" | "idle";
  }>;
  startScheduledPrompt(
    sessionId: string,
    text: string,
    origin?: Readonly<{
      jobId: string;
      /** The session belongs to the user, so the run must not release it. */
      keepSession?: boolean;
    }>,
  ): { done: Promise<ScheduledPromptResult> };
}
