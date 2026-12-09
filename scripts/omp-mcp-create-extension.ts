import {
  mcpServerFunctionParameters,
  mcpServerFunctionParamsSchema,
} from "../src/shared/mcp.ts";
import { createHostExtensionBridge } from "./omp-extension-bridge.ts";

/** Creates a non-secret MCP entry through a Main-issued, approval-bound capability. */
export default function (pi: any) {
  if (
    process.env.BOSAGENT_SESSION_KIND !== "work" ||
    process.env.BOSAGENT_PERMISSION_PROFILE !== "default"
  )
    throw new Error("MCP creation capability unavailable");
  const bridge = createHostExtensionBridge({
    url: process.env.BOSAGENT_MCP_CREATE_URL,
    token: process.env.BOSAGENT_MCP_CREATE_TOKEN,
    directory: process.env.BOSAGENT_MCP_CREATE_SESSION_DIRECTORY,
    unavailableMessage: "MCP creation capability unavailable",
    invalidMessage: "Invalid MCP creation capability",
  })!;
  pi.registerTool({
    name: "create_mcp_server",
    label: "Create MCP server",
    approval: "write",
    loadMode: "essential",
    description:
      "Create and save an MCP server in Bosagent Settings → MCP. Use when the user explicitly asks to configure an MCP server and provides its connection details. Ask for missing name, URL or command. Never invent connection details. This saves a non-secret configuration only; credentials must be added in Settings → MCP. After success, report that it is saved and will apply when the next runtime is created.",
    strict: false,
    parameters: mcpServerFunctionParameters,
    async execute(
      toolCallId: string,
      raw: unknown,
      signal: AbortSignal | undefined,
      _update: unknown,
      ctx: any,
    ) {
      const parsed = mcpServerFunctionParamsSchema.safeParse(raw);
      if (!parsed.success)
        return {
          content: [{ type: "text", text: "MCP server details are invalid." }],
          isError: true,
        };
      try {
        if (!bridge.isOwningMainSession(ctx))
          return {
            content: [
              {
                type: "text",
                text: "MCP creation is limited to the owning Work session.",
              },
            ],
            isError: true,
          };
        const response = await bridge.postJson(
          "/create",
          { toolCallId, params: parsed.data },
          { signal, timeoutMs: 30_000 },
        );
        const result = await response.json();
        if (!response.ok)
          return {
            content: [
              {
                type: "text",
                text:
                  result.message ??
                  result.error ??
                  "MCP configuration could not be saved.",
              },
            ],
            isError: true,
          };
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          details: result,
        };
      } catch {
        return {
          content: [
            {
              type: "text",
              text: "MCP configuration result is unavailable. Check Settings → MCP before retrying.",
            },
          ],
          isError: true,
        };
      }
    },
  });
}
