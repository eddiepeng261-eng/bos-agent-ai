import type { OmpSandboxMode } from "./process-contract";
import type { OmpPermissionProfile } from "../../shared/omp-events";

type SandboxModeOption = (
  sessionId: string,
  permissionProfile: OmpPermissionProfile,
) => Promise<OmpSandboxMode | undefined> | OmpSandboxMode | undefined;

/** Pure sandbox-mode resolution; extracted from OmpSessionHost so the option
 * holder stays focused on session lifecycle rather than option plumbing. */
export async function resolveSandboxMode(
  sandboxMode: SandboxModeOption | undefined,
  sessionId: string,
  permissionProfile: OmpPermissionProfile,
): Promise<OmpSandboxMode> {
  return (
    (await sandboxMode?.(sessionId, permissionProfile)) ??
    (permissionProfile === "default" ? "workspace-write" : "read-only")
  );
}
