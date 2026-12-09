import type { OmpPermissionProfile } from "../../shared/omp-events.js";
import type { SessionKind } from "../../shared/chat.js";
import type { OmpSandboxMode } from "./process-manager.js";
export declare function ompPermissionArgs(
  profile: OmpPermissionProfile,
  kind?: SessionKind,
  sandboxMode?: OmpSandboxMode,
  figmaReadTool?: boolean,
  referenceTool?: boolean,
  memoryTool?: boolean,
  autoTitle?: boolean,
): string[];
