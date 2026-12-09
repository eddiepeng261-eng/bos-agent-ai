import { createHash } from "node:crypto";
import { OmpMcpConfigFile, nativeServer, type NativeFile, type MutationGate, type McpMutationOptions } from "./mcp-config-file.js";
import { z } from "zod";
import { mcpServerInputSchema, MCP_APPLY_HINT, stripAuthorizationHeaders, type McpServerInput, type McpSnapshot, type McpProbeResult, type McpOAuthStatus } from "../../shared/mcp.js";
import type { OmpDataPaths } from "./data-paths.js";
import type { OmpSessionCredentialBroker } from "./session-credential-broker.js";
import type { AgentCommand, AgentResult } from "../../shared/agent.js";
import type { CredentialStore } from "../credential-store.js";
import { ompMcpProbeTargetSchema, type OmpMcpProbeTarget } from "./mcp-probe-process.js";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter.js";
const nameSchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
type Vault = Pick<CredentialStore, "get" | "set" | "delete">;
export interface OmpMcpOAuthAccess {
  status(name: string, url: string): Promise<McpOAuthStatus>;
  login(name: string, url: string): Promise<void>;
  cancel(name: string): Promise<void>;
  forget(name: string): Promise<void>;
  access(name: string, url: string): Promise<string | null>;
}
const secretReference = /^BOSAGENT_MCP_[A-F0-9]{40}$/;
function secretKey(server: string, kind: "env" | "header", key: string): string {
  return "mcp." + createHash("sha256").update(server + "\0" + kind + "\0" + key).digest("hex").slice(0, 40);
}
function secretVariable(server: string, kind: "env" | "header", key: string): string {
  return "BOSAGENT_MCP_" + secretKey(server, kind, key).slice(4).toUpperCase();
}
function literalKeys(server: z.infer<typeof nativeServer> | undefined, kind: "env" | "header"): string[] {
  return (kind === "env" ? server?.bosagent?.literalEnvKeys : server?.bosagent?.literalHeaderKeys) ?? [];
}
function publicValues(values: Record<string, string> | undefined, literals: string[] = []): Record<string, string> {
  return Object.fromEntries(Object.entries(values ?? {}).filter(([key, value]) => literals.includes(key) || !secretReference.test(value)));
}
function secretKeys(values: Record<string, string> | undefined, literals: string[] = []): string[] {
  return Object.entries(values ?? {}).filter(([key, value]) => !literals.includes(key) && secretReference.test(value)).map(([key]) => key);
}

function lines(value: string | undefined): string[] {
  return (value ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}
function keyValues(value: string | undefined): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const line of lines(value)) {
    if (line.startsWith("#")) continue;
    const at = line.indexOf("=");
    if (at <= 0) throw new Error("MCP 环境变量或请求头格式无效，请使用 KEY=value。");
    const key = line.slice(0, at).trim();
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(key) || key === "__proto__") throw new Error("MCP 环境变量或请求头名称无效。");
    const content = line.slice(at + 1);
    result[key] = content;
  }
  return result;
}

/** Uses the native file that OMP discovers, with no host-side MCP catalog. */
export class OmpCapabilitiesAdapter {
  private readonly configFile: OmpMcpConfigFile;
  constructor(paths: OmpDataPaths, private readonly options: { credentials?: Vault; mutate?: MutationGate; oauth?: OmpMcpOAuthAccess; memory?: () => Promise<unknown>; probe?: (target: OmpMcpProbeTarget) => Promise<McpProbeResult>; hostDiagnostics?: HostDiagnosticsAdapter } = {}) { this.configFile = new OmpMcpConfigFile(paths.ompConfigDirectory, options); }
  get runtimeGeneration(): number { return this.configFile.generation; }
  withRuntimeConfig<T>(launch: () => Promise<T>): Promise<T> { return this.configFile.withRuntimeConfig(launch); }
  async mcpConfig(): Promise<McpSnapshot> {
    const { file, raw } = await this.configFile.read();
    const servers = (await Promise.all(Object.entries(file.mcpServers ?? {}).map(async ([name, config]) => ({
      name, enabled: !(file.disabledServers ?? []).includes(name) && (config.enabled !== false || (file.enabledServers ?? []).includes(name)),
      transport: config.type === "stdio" || (!config.type && !!config.command) ? "stdio" as const : "streamable-http" as const,
      ...(config.command ? { command: config.command } : {}),
      ...(config.args ? { args: config.args } : {}),
      ...(config.url ? { url: config.url } : {}),
      env: publicValues(config.env, literalKeys(config, "env")), headers: publicValues(config.headers, literalKeys(config, "header")),
      secretEnvKeys: secretKeys(config.env, literalKeys(config, "env")), secretHeaderKeys: secretKeys(config.headers, literalKeys(config, "header")),
      ...(config.auth?.type === "oauth" ? { auth: "oauth" as const, oauth: await this.options.oauth?.status(name, config.url ?? "") ?? { status: "error" as const, detail: "OMP OAuth 授权服务尚未准备完成。" } } : {}),
    })))).sort((a, b) => a.name.localeCompare(b.name));
    return { revision: this.configFile.revision(raw), servers, applyHint: MCP_APPLY_HINT };
  }
  private async mutate(revision: string, change: (file: NativeFile) => NativeFile | Promise<NativeFile>, afterWrite?: (before: NativeFile, after: NativeFile) => Promise<void>, options?: McpMutationOptions): Promise<McpSnapshot> {
    await this.configFile.mutate(revision, change, afterWrite, options);
    return this.mcpConfig();
  }
  async saveMcpServer(rawInput: McpServerInput, revision: string, operation: { args?: readonly string[]; canCommit?: () => boolean; createOnly?: boolean } = {}): Promise<McpSnapshot> {
    const input = mcpServerInputSchema.parse(rawInput);
    const args = operation.args ? z.array(z.string().max(500)).max(50).parse(operation.args) : lines(input.argsText);
    if (input.authMode === "oauth" && (!this.options.oauth || input.transport === "stdio")) throw new Error("OMP MCP OAuth 仅支持已准备授权服务的 HTTP 服务器。");
    if (input.transport === "stdio" && (lines(input.headersText).length || lines(input.secretHeadersText).length)
      || input.transport !== "stdio" && (lines(input.envText).length || lines(input.secretEnvText).length)) {
      throw new Error("MCP 环境变量仅用于 stdio，请求头仅用于 HTTP。");
    }
    if ((lines(input.secretEnvText).length || lines(input.secretHeadersText).length) && !this.options.credentials) throw new Error("MCP 本地凭据存储不可用，不能将密钥写入普通配置。");
    const rollback: Array<{ key: string; previous: string | undefined }> = [];
    let committed = false;
    return this.mutate(revision, async file => {
      const existing = file.mcpServers?.[input.name];
      if (operation.createOnly && existing) throw new Error(`MCP server ${input.name} already exists. Open Settings → MCP to edit it.`);
      if (existing?.auth?.type === "apikey" || existing?.type === "sse" || (existing && Object.keys(existing).some(key => !["type", "enabled", "command", "args", "url", "env", "headers", "auth", "bosagent"].includes(key)))) {
        throw new Error("该 OMP MCP 配置包含原页面无法编辑的原生选项，请在原生配置中修改。");
      }
      const env = await this.mergeValues(input.name, "env", input.envText, input.secretEnvText, existing?.env, rollback, false, literalKeys(existing, "env"));
      const authMode = input.authMode ?? (existing?.auth?.type === "oauth" ? "oauth" : "none");
      let headers = await this.mergeValues(input.name, "header", input.headersText, input.secretHeadersText, existing?.headers, rollback, authMode === "oauth", literalKeys(existing, "header"));
      if (authMode === "oauth") headers = stripAuthorizationHeaders(headers) ?? {};
      const config = input.transport === "stdio"
        ? { type: "stdio" as const, enabled: input.enabled, command: input.command?.trim() ?? "", ...(args.length ? { args } : {}), ...(Object.keys(env).length ? { env } : {}) }
        : { type: "http" as const, enabled: input.enabled, url: input.url?.trim() ?? "", ...(Object.keys(headers).length ? { headers } : {}), ...(authMode === "oauth" ? { auth: { type: "oauth" as const, credentialId: "mcp_oauth:profile:default:" + input.url?.trim() } } : {}) };
      const metadata = { version: 1 as const,
        literalEnvKeys: Object.keys(keyValues(input.envText)).filter(key => !(key in keyValues(input.secretEnvText))),
        literalHeaderKeys: Object.keys(keyValues(input.headersText)).filter(key => !(key in keyValues(input.secretHeadersText)) && !(authMode === "oauth" && key.toLowerCase() === "authorization")) };
      if (config.type === "stdio" ? !config.command : !z.string().url().safeParse(config.url).success) throw new Error("MCP 服务器地址或命令无效。");
      return { ...file, mcpServers: { ...file.mcpServers, [input.name]: { ...config, bosagent: metadata } } };
    }, async (before, after) => {
      committed = true;
      const old = before.mcpServers?.[input.name], currentServer = after.mcpServers?.[input.name];
      if (old?.auth?.type === "oauth" && (currentServer?.auth?.type !== "oauth" || old.url !== currentServer?.url)) await this.options.oauth?.forget(input.name);
      for (const kind of ["env", "header"] as const) {
        const previous = before.mcpServers?.[input.name]?.[kind === "env" ? "env" : "headers"];
        const current = after.mcpServers?.[input.name]?.[kind === "env" ? "env" : "headers"];
        for (const key of secretKeys(previous, literalKeys(old, kind))) {
          if (!secretKeys(current, literalKeys(currentServer, kind)).includes(key) || current?.[key] !== secretVariable(input.name, kind, key)) await this.options.credentials?.delete(secretKey(input.name, kind, key));
        }
      }
    }, { canCommit: operation.canCommit, allowNewServer: input.name, rollback: async () => {
      if (!committed) {
        for (const { key, previous } of rollback.reverse()) {
          if (previous === undefined) await this.options.credentials?.delete(key);
          else await this.options.credentials?.set(key, previous);
        }
      }
    } });
  }
  private async mergeValues(name: string, kind: "env" | "header", plain: string | undefined, secret: string | undefined, previous: Record<string, string> | undefined, rollback: Array<{ key: string; previous: string | undefined }>, oauth = false, literals: string[] = []): Promise<Record<string, string>> {
    const result = { ...Object.fromEntries(secretKeys(previous, literals).map(key => [key, previous![key]])), ...keyValues(plain) };
    for (const [key, value] of Object.entries(keyValues(secret))) {
      if (oauth && key.toLowerCase() === "authorization") continue;
      const variable = secretVariable(name, kind, key);
      if (!value) {
        if (literals.includes(key) || previous?.[key] !== variable) throw new Error(`MCP 密钥 ${key} 尚未配置，不能留空。`);
        if (!await this.options.credentials?.get(secretKey(name, kind, key))) throw new Error(`MCP 密钥 ${key} 不可用，请重新保存配置。`);
      } else {
        if (!this.options.credentials) throw new Error("MCP 本地凭据存储不可用。");
        const id = secretKey(name, kind, key);
        rollback.push({ key: id, previous: await this.options.credentials.get(id) });
        await this.options.credentials.set(id, value);
      }
      result[key] = variable;
    }
    return result;
  }
  async setMcpServerEnabled(name: string, enabled: boolean, revision: string): Promise<McpSnapshot> {
    nameSchema.parse(name);
    return this.mutate(revision, file => {
      const current = file.mcpServers?.[name];
      if (!current) throw new Error("找不到 MCP 服务器 " + name + "。");
      return { ...file,
        disabledServers: enabled ? (file.disabledServers ?? []).filter(item => item !== name) : file.disabledServers,
        enabledServers: enabled ? file.enabledServers : (file.enabledServers ?? []).filter(item => item !== name),
        mcpServers: { ...file.mcpServers, [name]: { ...current, enabled } } };
    });
  }
  async deleteMcpServer(name: string, revision: string): Promise<McpSnapshot> {
    nameSchema.parse(name);
    return this.mutate(revision, file => {
      if (!file.mcpServers?.[name]) throw new Error("找不到 MCP 服务器 " + name + "。");
      const { [name]: _removed, ...remaining } = file.mcpServers;
      return { ...file, mcpServers: remaining };
    }, async before => {
      await this.options.oauth?.forget(name);
      for (const [kind, values] of [["env", before.mcpServers?.[name]?.env], ["header", before.mcpServers?.[name]?.headers]] as const) {
        for (const key of secretKeys(values, literalKeys(before.mcpServers?.[name], kind))) await this.options.credentials?.delete(secretKey(name, kind, key));
      }
    });
  }

  /** Combine MCP secrets and OAuth with the model credential route for one Work session. */
  async sessionMcpEnvironment(
    sessionId: string,
    modelEnvironment: Record<string, string>,
    credentials: Pick<OmpSessionCredentialBroker, "attach">,
  ): Promise<Record<string, string>> {
    const environment = await this.mcpEnvironment();
    const targets = (await this.mcpConfig()).servers
      .flatMap(server => server.enabled && server.auth === "oauth" && server.url
        ? [{name: server.name, url: server.url}] : []);
    if (!targets.length) return environment;
    const {OMP_AUTH_BROKER_URL: url, OMP_AUTH_BROKER_TOKEN: token} = modelEnvironment;
    const broker = await credentials.attach(sessionId, targets, url && token ? {url, token} : undefined);
    return {
      ...environment,
      OMP_AUTH_BROKER_URL: broker.url,
      OMP_AUTH_BROKER_TOKEN: broker.token,
      OMP_AUTH_BROKER_SNAPSHOT_TTL_MS: "0",
    };
  }

  async mcpEnvironment(): Promise<Record<string, string>> {
    const { file } = await this.configFile.read();
    const env: Record<string, string> = {};
    for (const [name, server] of Object.entries(file.mcpServers ?? {})) {
      if ((file.disabledServers ?? []).includes(name) || (server.enabled === false && !(file.enabledServers ?? []).includes(name))) continue;
      for (const [kind, values] of [["env", server.env], ["header", server.headers]] as const) {
        for (const [key, variable] of Object.entries(values ?? {})) {
          if (literalKeys(server, kind).includes(key) || !secretReference.test(variable)) continue;
          if (variable !== secretVariable(name, kind, key)) throw new Error("MCP 密钥引用与服务器配置不匹配。");
          const value = await this.options.credentials?.get(secretKey(name, kind, key));
          if (!value) throw new Error(`MCP 密钥 ${name}/${key} 不可用，请重新保存配置。`);
          env[variable] = value;
        }
      }
    }
    return env;
  }

  async testMcpServer(command: Extract<AgentCommand, { action: "testMcpServer" }>): Promise<McpProbeResult> {
    const { file } = await this.configFile.read();
    const name = command.server?.name ?? command.name!;
    const previous = file.mcpServers?.[name];
    let config: OmpMcpProbeTarget["config"];
    const environment: Record<string, string> = {};
    const resolveReferences = async (kind: "env" | "header", values: Record<string, string> | undefined, literals: string[] = []) => {
      for (const [key, variable] of Object.entries(values ?? {})) {
        if (literals.includes(key) || !secretReference.test(variable)) continue;
        if (variable !== secretVariable(name, kind, key)) throw new Error("MCP 密钥引用与服务器配置不匹配。");
        const value = await this.options.credentials?.get(secretKey(name, kind, key));
        if (!value) throw new Error(`MCP 密钥 ${name}/${key} 不可用，请重新保存配置。`);
        environment[variable] = value;
      }
    };
    if (command.server) {
      const input = mcpServerInputSchema.parse(command.server);
      const buildValues = async (kind: "env" | "header", plain: string | undefined, secret: string | undefined, existing: Record<string, string> | undefined) => {
        const priorLiterals = literalKeys(previous, kind);
        const values = { ...Object.fromEntries(secretKeys(existing, priorLiterals).map(key => [key, existing![key]])), ...keyValues(plain) };
        const literals = Object.keys(keyValues(plain)).filter(key => !(key in keyValues(secret)));
        await resolveReferences(kind, values, literals);
        for (const [key, value] of Object.entries(keyValues(secret))) {
          const variable = secretVariable(name, kind, key);
          if (value) environment[variable] = value;
          else {
            if (priorLiterals.includes(key) || existing?.[key] !== variable) throw new Error(`MCP 密钥 ${key} 尚未配置，不能留空。`);
            await resolveReferences(kind, { [key]: variable });
          }
          values[key] = variable;
        }
        return values;
      };
      config = input.transport === "stdio"
        ? { type: "stdio", command: input.command?.trim(), args: lines(input.argsText), env: await buildValues("env", input.envText, input.secretEnvText, previous?.env), envLiteralKeys: Object.keys(keyValues(input.envText)).filter(key => !(key in keyValues(input.secretEnvText))) }
        : { type: "http", url: input.url?.trim(), headers: await buildValues("header", input.headersText, input.secretHeadersText, previous?.headers), headerLiteralKeys: Object.keys(keyValues(input.headersText)).filter(key => !(key in keyValues(input.secretHeadersText))), headerPolicy: "origin-locked" };
    } else {
      if (!previous) throw new Error("找不到 MCP 服务器 " + name + "。");
      if (previous.auth?.type === "apikey" || previous.oauth) return { ok: false, reason: "unsupportedAuth" };
      if (previous.type === "sse" || previous.envPolicy || previous.envLiteralKeys || previous.headerPolicy) throw new Error("该服务器使用原页面尚未适配的 OMP 原生传输选项。");
      const stdio = previous.type === "stdio" || (!previous.type && !!previous.command);
      config = stdio ? { type: "stdio", command: previous.command, args: previous.args, env: previous.env, envLiteralKeys: literalKeys(previous, "env") }
        : { type: "http", url: previous.url, headers: previous.headers, ...(previous.bosagent ? { headerLiteralKeys: literalKeys(previous, "header"), headerPolicy: "origin-locked" as const } : {}) };
      await resolveReferences(stdio ? "env" : "header", stdio ? config.env : config.headers, literalKeys(previous, stdio ? "env" : "header"));
    }
    const oauth = command.server ? command.server.authMode === "oauth" || (command.server.authMode === undefined && previous?.auth?.type === "oauth") : previous?.auth?.type === "oauth";
    if (oauth) {
      if (config.type !== "http" || !config.url || config.url !== previous?.url) return { ok: false, reason: "saveBeforeOAuth" };
      const token = await this.options.oauth?.access(name, config.url);
      if (!token) return { ok: false, reason: "oauthRequired" };
      const variable = secretVariable(name, "header", "Authorization");
      environment[variable] = "Bearer " + token;
      config.headerLiteralKeys = config.headerLiteralKeys?.filter(key => key.toLowerCase() !== "authorization");
      config.headers = { ...stripAuthorizationHeaders(config.headers), Authorization: variable };
    }
    const target = ompMcpProbeTargetSchema.parse({ name, config, environment });
    if (!this.options.probe) throw new Error("OMP MCP 测试进程未准备完成。");
    return this.options.probe(target);
  }

  async scheduledReadBinding(name: string): Promise<string> {
    nameSchema.parse(name);
    return (await this.configFile.readScheduledServer(name)).binding;
  }

  async scheduledReadTarget(name: string, binding: string): Promise<OmpMcpProbeTarget> {
    const { server, url, binding: current } = await this.configFile.readScheduledServer(name);
    if (current !== binding) throw new Error("The scheduled MCP server has changed");
    let headers = { ...server.headers };
    let literals = literalKeys(server, "header");
    const environment: Record<string, string> = Object.create(null);
    for (const [key, variable] of Object.entries(headers)) {
      if (literals.includes(key) && key.toLowerCase() !== "authorization") continue;
      if (variable !== secretVariable(name, "header", key)) throw new Error("Unsupported scheduled MCP header");
      const secret = await this.options.credentials?.get(secretKey(name, "header", key));
      if (!secret) throw new Error("The scheduled MCP credential is unavailable");
      environment[variable] = secret;
    }
    if (server.auth?.type === "oauth") {
      const token = await this.options.oauth?.access(name, url);
      if (!token) throw new Error("The scheduled MCP authorization is unavailable");
      const variable = secretVariable(name, "header", "Authorization");
      headers = { ...stripAuthorizationHeaders(headers), Authorization: variable };
      literals = literals.filter(key => key.toLowerCase() !== "authorization");
      environment[variable] = "Bearer " + token;
    }
    if ((await this.configFile.readScheduledServer(name)).binding !== binding)
      throw new Error("The scheduled MCP server has changed");
    return { name, config: { type: "http", url, headers, headerLiteralKeys: literals, headerPolicy: "origin-locked" }, environment };
  }
  async mcpOAuth(action: "mcpOAuthLogin" | "mcpOAuthCancel" | "mcpOAuthLogout", name: string): Promise<McpSnapshot> {
    nameSchema.parse(name);
    const server = (await this.configFile.read()).file.mcpServers?.[name];
    if (!server || server.auth?.type !== "oauth" || !server.url || !this.options.oauth) throw new Error("MCP OAuth 服务器或授权服务不可用。");
    if (action === "mcpOAuthLogin") await this.options.oauth.login(name, server.url);
    else if (action === "mcpOAuthCancel") await this.options.oauth.cancel(name);
    else await this.options.oauth.forget(name);
    return this.mcpConfig();
  }
  async memoryStatus(): Promise<{ backend: string; available: boolean; detail: string }> {
    const raw = await this.options.memory?.();
    if (!raw) return { backend: "off", available: false, detail: "没有运行中的 OMP 会话，Memory 运行状态不可用。" };
    const status = z.object({ backend: z.enum(["off", "local", "hindsight", "mnemopi", "sharpshooter"]), active: z.boolean(), writable: z.boolean(), searchable: z.boolean(), failed: z.boolean() }).strict().safeParse(raw);
    if (!status.success) throw new Error("OMP Memory 运行状态无效。");
    const { backend, active, failed } = status.data;
    return { backend, available: active && !failed, detail: failed ? "OMP Memory 运行异常，请检查原生配置。" : active ? "OMP 原生 Memory 已启用；提取、保存与召回仍按实际会话验收。" : "OMP 原生 Memory 未启用。" };
  }
}

export async function executeOmpCapabilityAction(adapter: OmpCapabilitiesAdapter, command: AgentCommand): Promise<Pick<AgentResult, "mcp" | "mcpProbe">> {
  switch (command.action) {
    case "mcpConfig": return { mcp: await adapter.mcpConfig() };
    case "saveMcpServer": return { mcp: await adapter.saveMcpServer(command.server, command.revision) };
    case "deleteMcpServer": return { mcp: await adapter.deleteMcpServer(command.name, command.revision) };
    case "setMcpServerEnabled": return { mcp: await adapter.setMcpServerEnabled(command.name, command.enabled, command.revision) };
    case "testMcpServer": return { mcpProbe: await adapter.testMcpServer(command) };
    case "mcpOAuthLogin":
    case "mcpOAuthLogout":
    case "mcpOAuthCancel": return { mcp: await adapter.mcpOAuth(command.action, command.name) };
    default: throw new Error("不是 MCP 能力操作。");
  }
}
