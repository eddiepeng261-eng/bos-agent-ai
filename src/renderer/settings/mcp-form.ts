import type { McpServerInput, McpServerView } from "../../shared/mcp";

export const emptyForm = (): McpServerInput => ({
  name: "",
  enabled: true,
  transport: "streamable-http",
  command: "",
  argsText: "",
  url: "",
  envText: "",
  headersText: "",
  secretEnvText: "",
  secretHeadersText: "",
  authMode: "none",
});

export function isMcpFormDirty(
  form: McpServerInput,
  initial: McpServerInput,
): boolean {
  return (Object.keys(emptyForm()) as (keyof McpServerInput)[]).some(
    (key) => (form[key] ?? "") !== (initial[key] ?? ""),
  );
}

export function formFromServer(server: McpServerView): McpServerInput {
  return {
    name: server.name,
    enabled: server.enabled,
    transport: server.transport,
    command: server.command ?? "",
    argsText: (server.args ?? []).join("\n"),
    url: server.url ?? "",
    envText: Object.entries(server.env)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n"),
    headersText: Object.entries(server.headers)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n"),
    secretEnvText: server.secretEnvKeys.map((key) => `${key}=`).join("\n"),
    secretHeadersText: server.secretHeaderKeys
      .map((key) => `${key}=`)
      .join("\n"),
    authMode: server.auth === "oauth" ? "oauth" : "none",
  };
}

const MCP_SERVER_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

export type McpValidationErrorKey =
  | "mcp.validation.nameRequired"
  | "mcp.validation.nameInvalid"
  | "mcp.validation.urlRequired"
  | "mcp.validation.urlInvalid"
  | "mcp.validation.commandRequired"
  | "mcp.validation.envOnlyForStdio"
  | "mcp.validation.headersOnlyForHttp";

function hasNonEmptyLines(text: string | undefined): boolean {
  return (text ?? "")
    .split(/\r?\n/)
    .some((line) => line.trim().length > 0);
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateMcpForm(
  form: McpServerInput,
): McpValidationErrorKey | null {
  if (!form.name.trim()) return "mcp.validation.nameRequired";
  if (!MCP_SERVER_NAME_RE.test(form.name)) return "mcp.validation.nameInvalid";
  if (form.transport === "streamable-http") {
    const url = (form.url ?? "").trim();
    if (!url) return "mcp.validation.urlRequired";
    if (!isValidHttpUrl(url)) return "mcp.validation.urlInvalid";
    if (hasNonEmptyLines(form.envText) || hasNonEmptyLines(form.secretEnvText))
      return "mcp.validation.envOnlyForStdio";
  } else {
    if (!(form.command ?? "").trim()) return "mcp.validation.commandRequired";
    if (
      hasNonEmptyLines(form.headersText) ||
      hasNonEmptyLines(form.secretHeadersText)
    )
      return "mcp.validation.headersOnlyForHttp";
  }
  return null;
}

export function endpointLabel(server: McpServerView) {
  // Caller passes localized fallbacks; keep this pure.
  return (noCommand: string, noUrl: string) =>
    server.transport === "stdio"
      ? server.command || noCommand
      : server.url || noUrl;
}
