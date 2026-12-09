// Executed only by application-managed Bun, with the locked OMP dependency tree.
import { createInterface } from "node:readline";
import { logger } from "@oh-my-pi/pi-utils";
import type { MCPServerConfig, MCPServerConnection } from "@oh-my-pi/pi-coding-agent/mcp/types";
import { readQueryArguments, scheduledReadQuerySchema, type ScheduledReadQuery } from "../src/shared/scheduled-read-query.ts";
import type { McpProbeResult } from "../src/shared/mcp.ts";

logger.setTransports({ file: false, console: false });
const { connectToServer, listTools, callTool, disconnectServer } = await import("@oh-my-pi/pi-coding-agent/mcp/client");
const { LocalMcpHost } = await import("@oh-my-pi/pi-coding-agent/mcp/host/local");
const { McpStore } = await import("@oh-my-pi/pi-coding-agent/mcp/host/store");
const { mcpUpstreams } = await import("@oh-my-pi/pi-coding-agent/mcp/host/peers");
// A settings probe is neither a shared session nor a persistent discovery cache.
const host = new LocalMcpHost({ store: McpStore.memory(), upstreams: mcpUpstreams });
const { resolveConfigValue } = await import("@oh-my-pi/pi-coding-agent/config/resolve-config-value");
const input = createInterface({ input: process.stdin });
const controller = new AbortController();
process.once("SIGTERM", () => controller.abort());
let handled = false;
input.on("line", async line => {
  if (handled) { controller.abort(); return; }
  handled = true;
  input.close();
  let connection: MCPServerConnection | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let result: McpProbeResult | { ok: true; evidence: string } | { ok: false };
  let query: ScheduledReadQuery | undefined;
  let isStdio = false;
  try {
    if (Buffer.byteLength(line) > 1024 * 1024) throw new Error();
    const target = JSON.parse(line) as { name: string; config: MCPServerConfig & { headerLiteralKeys?: string[] }; environment: Record<string, string>; timeoutMs: number; query?: unknown };
    if (target.query !== undefined) query = scheduledReadQuerySchema.parse(target.query);
    if (!target.name || !target.config || !["stdio", "http"].includes(target.config.type ?? "stdio")
      || !Number.isSafeInteger(target.timeoutMs) || target.timeoutMs < 1 || target.timeoutMs > 30_000) throw new Error();
    if (query && (target.config.type !== "http" || target.name !== query.server)) throw new Error();
    isStdio = target.config.type !== "http";
    for (const [key, value] of Object.entries(target.environment)) {
      if (!/^BOSAGENT_MCP_[A-F0-9]{40}$/.test(key) || typeof value !== "string") throw new Error();
      process.env[key] = value;
    }
    timer = setTimeout(() => controller.abort(), target.timeoutMs);
    const config = { ...target.config, timeout: target.timeoutMs };
    const values = config.type === "http" ? config.headers : config.env;
    if (values) {
      const resolved: Record<string, string> = Object.create(null);
      const literals = new Set(config.type === "http" ? config.headerLiteralKeys : config.envLiteralKeys);
      for (const [key, value] of Object.entries(values)) {
        // The native manager resolves the same values before calling this client.
        if (literals.has(key)) { resolved[key] = value; continue; }
        const next = await resolveConfigValue(value);
        if (next) resolved[key] = next;
      }
      if (config.type === "http") config.headers = resolved;
      else config.env = resolved;
    }
    connection = await connectToServer(target.name, config, { signal: controller.signal, live: true, access: host });
    const discovered = await listTools(connection, { signal: controller.signal });
    if (query) {
      const tool = discovered.find(entry => entry.name === query!.tool);
      if (tool?.annotations?.readOnlyHint !== true || tool.annotations.destructiveHint === true) throw new Error();
      const response = await callTool(connection, query.tool, readQueryArguments(query.argumentsJson), { signal: controller.signal });
      if (response.isError) throw new Error();
      const text = response.content.flatMap(part => part.type === "text" && part.text.trim() ? [part.text] : []);
      const evidence = response.structuredContent === undefined ? text.join("\n") : JSON.stringify(response.structuredContent);
      if (!evidence.trim() || evidence.length > 24_000) throw new Error();
      result = { ok: true, evidence };
    } else {
      const serverName = connection.serverInfo?.name?.slice(0, 200);
      const serverVersion = connection.serverInfo?.version?.slice(0, 200);
      result = {
        ok: true, serverName, serverVersion, toolCount: discovered.length,
        tools: discovered.slice(0, 1000).map(tool => tool.name.slice(0, 200)),
      };
    }
  } catch (error) {
    const raw = error instanceof Error ? error.message : "";
    const reason = controller.signal.aborted ? "timedOut"
      : isStdio && /ENOENT|not found|spawn/i.test(raw) ? "commandNotFound"
      : /401|403|unauthorized|forbidden|invalid[_ ]token|insufficient[_ ]scope/i.test(raw) ? "accessDenied"
      : /ENOTFOUND|ECONNREFUSED|fetch failed/i.test(raw) ? "unreachable"
      : "failed";
    result = query ? { ok: false } : { ok: false, reason };
  } finally {
    clearTimeout(timer);
    if (connection) await disconnectServer(connection).catch(() => undefined);
    await host.dispose();
  }
  process.stdout.write(JSON.stringify(result) + "\n", () => process.exit(0));
});
input.on("close", () => { if (!handled) process.exit(1); });
