import type { McpServerFunctionParams } from "../../shared/mcp.js";
import type { OmpCapabilitiesAdapter } from "./capabilities-adapter.js";
import type { BrowserWindow } from "electron";
import { IPC_CHANNELS } from "../../shared/channels.js";
import { McpCreateBridge } from "./mcp-create-bridge.js";

export async function startMcpCreateBridge(
  getCapabilities: () => OmpCapabilitiesAdapter | undefined,
  getWindow: () => BrowserWindow | null | undefined,
): Promise<McpCreateBridge> {
  const create = createMcpServerHandler(getCapabilities);
  const bridge = new McpCreateBridge(async (params, canCommit) => {
    const result = await create(params, canCommit);
    try {
      const window = getWindow();
      if (window && !window.isDestroyed())
        window.webContents.send(IPC_CHANNELS.event, {
          type: "mcpConfigChanged",
        });
    } catch {
      /* A closed Renderer cannot undo a committed configuration. */
    }
    return result;
  });
  await bridge.start();
  return bridge;
}

export function createMcpServerHandler(
  getCapabilities: () => OmpCapabilitiesAdapter | undefined,
) {
  return async (
    params: McpServerFunctionParams,
    canCommit: () => boolean = () => true,
  ) => {
    const capabilities = getCapabilities();
    if (!capabilities) throw new Error("MCP configuration is not ready.");
    const current = await capabilities.mcpConfig();
    if (current.servers.some((server) => server.name === params.name))
      throw new Error(
        `MCP server ${params.name} already exists. Open Settings → MCP to edit it.`,
      );
    const saved = await capabilities.saveMcpServer(
      {
        name: params.name,
        enabled: true,
        transport: params.transport,
        command: params.transport === "stdio" ? params.command : "",
        url: params.transport === "streamable-http" ? params.url : "",
        envText: "",
        headersText: "",
        secretEnvText: "",
        secretHeadersText: "",
        authMode: "none",
      },
      current.revision,
      {
        args: params.transport === "stdio" ? params.args : undefined,
        canCommit,
        createOnly: true,
      },
    );
    const server = saved.servers.find((item) => item.name === params.name);
    if (!server)
      throw new Error(
        "Saved MCP server was not present in the updated configuration.",
      );
    return {
      name: server.name,
      transport: server.transport,
      endpoint: server.transport === "stdio" ? server.command : server.url,
      applyHint: saved.applyHint,
    };
  };
}
