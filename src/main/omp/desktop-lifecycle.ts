import type { UsageSession } from "../../shared/usage";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import type { OpenFileResult } from "../../shared/review";
import type { CapabilityRequest, ModelCapability } from "./model-capabilities";
import type { ProxyPreferences } from "../../shared/settings";

/** Main host capabilities and commit observers; projection owns persisted facts. */
export interface DesktopLifecycle {
  stopSession(sessionId: string, idleReserved?: boolean): Promise<void>;
  modelCapabilities?(models: CapabilityRequest[]): Promise<ModelCapability[]>;
  hostDiagnostics?: Pick<HostDiagnosticsAdapter, "recordFailure"> &
    Partial<Pick<HostDiagnosticsAdapter, "recordFile" | "recordApproval" | "recordProvenanceGap" | "recordPhoneTurn">>;
  clearTaskHistory?(operation: () => Promise<void>): Promise<void>;
  purgeBrowser?(sessionId: string): Promise<void>;
  prepareUsageDeletion?(session: UsageSession): Promise<() => Promise<void>>;
  workspaceChanged?(sessionId: string): void;
  configChanged?(): void;
  keepAwakeChanged?(enabled: boolean): void;
  proxyChanged?(proxy: ProxyPreferences): void;
  browserArtifact?(sessionId: string, callId: string, turnId?: string, runId?: string): string | null;
  isSessionBusy?(sessionId: string): boolean;
  hasBoundedExecution?(sessionId: string): boolean;
  hasSandboxedEvalBoundary?(sessionId: string): boolean;
  hasEnforcedSandbox?(sessionId: string): boolean;
  runIdleSession?(sessionId: string, task: () => Promise<void>): Promise<void>;
  openFile?(path: string): Promise<OpenFileResult>;
  revealFile?(path: string): Promise<void>;
  applyWorktree?(sessionId: string): Promise<void>;
  discardWorktree?(sessionId: string): Promise<void>;
}
