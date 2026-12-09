import type { SessionKind } from "../../shared/chat";
import type { OmpPermissionProfile } from "../../shared/omp-events";
import type { OmpModelSelection } from "../../shared/omp-connections";
import type { ExpertSnapshot } from "../../shared/experts";

export interface OmpRuntimePaths {
  bunPath: string;
  ompCliPath: string;
  runtimeDirectory?: string;
}
export type OmpSandboxMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";
export type OmpExecutionSandbox = {
  kind: "macos-seatbelt";
  profilePath?: string;
  tempDirectory?: string;
  privateDaemonDirectory?: string;
  additionalReadPaths?: string[];
  additionalWritePaths?: string[];
};
export interface OmpSessionOptions {
  kind?: SessionKind;
  autoTitle?: boolean;
  cwd: string;
  ompConfigDirectory: string;
  /** Application data boundary, independent of a Chat session's private config. */
  applicationRuntimeDirectory?: string;
  sessionDirectory: string;
  environment: Record<string, string>;
  permissionProfile: OmpPermissionProfile;
  /** Codex-compatible OS boundary selected for this session. */
  sandboxMode?: OmpSandboxMode;
  modelSelection?: OmpModelSelection;
  /** `provider/model` for OMP's image role. Chat writes this into its private config instead. */
  imageModelSelector?: string;
  scheduledToolBinding?: { url: string; token: string };
  projectRenameBinding?: { url: string; token: string };
  referenceBinding?: { url: string; token: string };
  globalMemoryBinding?: { url: string; token: string };
  memoryEnabled?: boolean;
  projectMemory?: { root: string; folderId: string };
  figmaToolBinding?: { url: string; token: string };
  /** Cua desktop tool bridge; issued only to the owning main Work session. */
  cuaToolBinding?: { url: string; token: string };
  mcpCreateBinding?: { url: string; token: string };
  skillToolBinding?: { url: string; token: string };
  scopedCommandBinding?: { url: string; token: string };
  skillRuntime?: import("../../shared/skills").SkillRuntime;
  expertContext?: { snapshot: ExpertSnapshot; skillPaths: string[] };
  executionSandbox?: OmpExecutionSandbox;
  bundledRuntimeDirectory?: string;
  /** Original authorized workspace when cwd is an owned managed worktree. */
  sandboxSourceCwd?: string;
  sourceFolders?: string[];
  /** Runtime cwd is private; the saved binding is unavailable and file tools are blocked. */
  workspaceMissing?: boolean;
}

export type OmpProcessDiagnostic = {
  sessionId: string;
  generationId?: string;
  event:
    | "spawned"
    | "ready"
    | "stderr"
    | "abort_failure"
    | "rpc_failure"
    | "projection_failure"
    | "child_error"
    | "child_exit"
    | "stop_requested"
    | "stop_returned"
    | "signal_sent"
    | "stop_cleanup_failure"
    | "terminate_timeout"
    | "interrupted";
  reason?: string;
  pid?: number;
  ready?: boolean;
  stopping?: boolean;
  exited?: boolean;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  errorName?: string;
  errorMessage?: string;
  stderrBytes?: number;
  stderrTail?: string;
};
