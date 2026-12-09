import { dirname, isAbsolute } from "node:path";

type StdioMcpServer = {
  enabled: boolean;
  transport: string;
  command?: string;
  args?: string[];
};

/**
 * MCP configuration is an execution input, not a write grant. The executable
 * directory is readable so the command can be resolved, while absolute
 * arguments are exposed only at their exact path. Writable MCP data must use a
 * future explicit capability instead of inheriting permission from config.
 */
export function mcpSandboxPaths(
  servers: readonly StdioMcpServer[],
): { readPaths: string[]; writePaths: string[] } {
  const readPaths = new Set<string>();
  for (const server of servers) {
    if (!server.enabled || server.transport !== "stdio") continue;
    if (server.command && isAbsolute(server.command))
      readPaths.add(dirname(server.command));
    for (const argument of server.args ?? []) {
      if (isAbsolute(argument)) readPaths.add(argument);
    }
  }
  return { readPaths: [...readPaths], writePaths: [] };
}
