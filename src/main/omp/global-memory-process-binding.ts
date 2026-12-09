import { dirname, join } from "node:path";
import type { OmpSessionOptions } from "./process-contract";

export function globalMemoryProcessBinding(bunPath: string, session: OmpSessionOptions, env: NodeJS.ProcessEnv): string[] {
  const binding = session.globalMemoryBinding;
  if (!binding || session.workspaceMissing) return [];
  if (session.kind !== "chat" && (session.permissionProfile !== "default" || session.sandboxMode === "read-only"))
    env.BOSAGENT_GLOBAL_MEMORY_RECALL_ONLY = "1";
  env.BOSAGENT_GLOBAL_MEMORY_URL = binding.url;
  env.BOSAGENT_GLOBAL_MEMORY_TOKEN = binding.token;
  env.BOSAGENT_GLOBAL_MEMORY_SESSION_DIRECTORY = session.sessionDirectory;
  return ["--extension", join(dirname(bunPath), "..", "scripts/omp-global-memory-extension.ts")];
}
