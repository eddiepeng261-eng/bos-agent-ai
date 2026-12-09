import { dirname, join } from "node:path";
import type { OmpSessionOptions } from "./process-manager.js";

export function figmaProcessBinding(
  bunPath: string,
  session: OmpSessionOptions,
  env: NodeJS.ProcessEnv,
): string[] {
  if (session.kind === "chat" || !session.figmaToolBinding) return [];
  env.BOSAGENT_FIGMA_TOOL_URL = session.figmaToolBinding.url;
  env.BOSAGENT_FIGMA_TOOL_TOKEN = session.figmaToolBinding.token;
  env.BOSAGENT_FIGMA_SESSION_DIRECTORY = session.sessionDirectory;
  return [
    "--extension",
    join(dirname(bunPath), "..", "scripts", "omp-figma-extension.ts"),
  ];
}
