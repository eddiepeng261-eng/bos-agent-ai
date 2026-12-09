import { dirname, join } from "node:path";
import type { OmpSessionOptions } from "./process-contract.js";

/** Bind the Computer Use tool to this process; Chat and read-only never get it. */
export function cuaProcessBinding(
  bunPath: string,
  session: OmpSessionOptions,
  env: NodeJS.ProcessEnv,
): string[] {
  if (session.kind === "chat" || !session.cuaToolBinding) return [];
  env.BOSAGENT_CUA_TOOL_URL = session.cuaToolBinding.url;
  env.BOSAGENT_CUA_TOOL_TOKEN = session.cuaToolBinding.token;
  env.BOSAGENT_CUA_SESSION_DIRECTORY = session.sessionDirectory;
  // The Cua tool is the only `computer` surface in this worker. Suppress the
  // legacy native prelude (the OMP `computer` tool and the eval `computer`
  // object), whose actions (capabilities/windows/run) use a different schema
  // and would otherwise be routed into the Cua authorizer and rejected.
  env.BOSAGENT_CUA_EXCLUSIVE = "1";
  return ["--extension", join(dirname(bunPath), "..", "scripts", "omp-cua-extension.ts")];
}
