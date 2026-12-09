import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { renameReplacingFile } from "../../infrastructure/atomic-file.js";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter.js";

export const nativeServer = z
  .object({
    type: z.enum(["stdio", "http", "sse"]).optional(),
    enabled: z.boolean().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    url: z.string().optional(),
    env: z.record(z.string(), z.string()).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    bosagent: z
      .object({
        version: z.literal(1),
        literalEnvKeys: z.array(z.string()).max(1000),
        literalHeaderKeys: z.array(z.string()).max(1000),
      })
      .strict()
      .optional(),
    auth: z
      .object({ type: z.enum(["oauth", "apikey"]) })
      .passthrough()
      .optional(),
  })
  .passthrough();
const nativeFile = z
  .object({
    mcpServers: z.record(z.string(), nativeServer).optional(),
    disabledServers: z.array(z.string()).optional(),
    enabledServers: z.array(z.string()).optional(),
  })
  .passthrough();
export type NativeFile = z.infer<typeof nativeFile>;
type ConfigState = { file: NativeFile; raw: string | null };
export type MutationGate = <T>(task: () => Promise<T>) => Promise<T>;
export type McpMutationOptions = {
  canCommit?: () => boolean;
  allowNewServer?: string;
  rollback?: () => Promise<void>;
};

async function readMaybe(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Owns the native MCP file, serial commits, revision checks and temporary files. */
export class OmpMcpConfigFile {
  private queue: Promise<void> = Promise.resolve();
  private readonly launches = new Set<Promise<unknown>>();
  private committedGeneration = 0;
  constructor(
    private readonly directory: string,
    private readonly options: {
      mutate?: MutationGate;
      hostDiagnostics?: HostDiagnosticsAdapter;
    } = {},
  ) {}
  get generation(): number {
    return this.committedGeneration;
  }
  withRuntimeConfig<T>(launch: () => Promise<T>): Promise<T> {
    // Keep the config stable while the host reads credentials and starts OMP.
    // Only launches reserve the config here, so prompts can keep running.
    const result = this.queue.then(launch);
    this.launches.add(result);
    return result.finally(() => this.launches.delete(result));
  }
  private path(): string {
    return join(this.directory, "mcp.json");
  }
  revision(raw: string | null): string {
    return createHash("sha256")
      .update(raw ?? "")
      .digest("hex")
      .slice(0, 32);
  }
  async read(): Promise<ConfigState> {
    const raw = await readMaybe(this.path());
    if (raw === null) return { file: { mcpServers: {} }, raw };
    try {
      return { file: nativeFile.parse(JSON.parse(raw)), raw };
    } catch {
      throw new Error("OMP mcp.json 格式无效，请检查原生配置文件。");
    }
  }
  async readScheduledServer(name: string) {
    const { file } = await this.read();
    const server = Object.hasOwn(file.mcpServers ?? {}, name) ? file.mcpServers?.[name] : undefined;
    if (server?.type !== "http" || !server.url || server.auth?.type === "apikey" ||
      file.disabledServers?.includes(name) || (server.enabled === false && !file.enabledServers?.includes(name)))
      throw new Error("The scheduled MCP server is unavailable");
    if (Object.keys(server).some(key => !["type", "url", "enabled", "headers", "auth", "bosagent"].includes(key)))
      throw new Error("The scheduled MCP server uses unsupported native options");
    const url = new URL(server.url);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) ||
      url.username || url.password || url.hash || url.search)
      throw new Error("The scheduled MCP server address is invalid");
    return { server, url: server.url, binding: createHash("sha256").update(JSON.stringify([name, server])).digest("hex") };
  }

  private checkCommit(canCommit: () => boolean, hostOperationId: string): void {
    if (canCommit()) return;
    this.options.hostDiagnostics?.recordCapability(
      { hostOperationId },
      {
        capabilityId: "mcp",
        kind: "mcp",
        phase: "revoke",
        outcome: "succeeded",
      },
    );
    throw new Error("MCP configuration operation was revoked before commit.");
  }
  async mutate(
    revision: string,
    change: (file: NativeFile) => NativeFile | Promise<NativeFile>,
    afterWrite?: (before: NativeFile, after: NativeFile) => Promise<void>,
    { canCommit = () => true, allowNewServer, rollback }: McpMutationOptions = {},
  ): Promise<void> {
    const launches = [...this.launches];
    const result = this.queue.then(async () => {
      await Promise.allSettled(launches);
      const { file, raw } = await this.read();
      const hostOperationId = randomUUID();
      this.checkCommit(canCommit, hostOperationId);
      if (this.revision(raw) !== revision) {
        this.options.hostDiagnostics?.recordCapability(
          { hostOperationId },
          {
            capabilityId: "mcp",
            kind: "mcp",
            phase: "commit",
            outcome: "failed",
            reasonCode: "mcp_conflict",
          },
        );
        throw new Error("OMP MCP 配置已变化，请重新加载后重试。");
      }
      const isNew = allowNewServer !== undefined && !Object.hasOwn(file.mcpServers ?? {}, allowNewServer);
      const commit = async () => {
        try {
          await this.commit(file, raw, hostOperationId, change, afterWrite, canCommit);
        } catch (error) {
          await rollback?.();
          throw error;
        }
      };
      await (this.options.mutate && !isNew ? this.options.mutate(commit) : commit());
    });
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async commit(
    file: NativeFile,
    raw: string | null,
    hostOperationId: string,
    change: (file: NativeFile) => NativeFile | Promise<NativeFile>,
    afterWrite: ((before: NativeFile, after: NativeFile) => Promise<void>) | undefined,
    canCommit: () => boolean,
  ): Promise<void> {
    const updated = nativeFile.parse(await change(file));
    const path = this.path(),
      temporary = path + "." + randomUUID() + ".tmp";
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      await writeFile(temporary, JSON.stringify(updated, null, 2) + "\n", {
        flag: "wx",
        mode: 0o600,
      });
      if ((await readMaybe(path)) !== raw)
        throw new Error("OMP MCP 配置已变化，请重新加载后重试。");
      this.checkCommit(canCommit, hostOperationId);
      await renameReplacingFile(temporary, path);
      this.committedGeneration++;
      this.options.hostDiagnostics?.recordCapability(
        { hostOperationId },
        {
          capabilityId: "mcp",
          kind: "mcp",
          phase: "commit",
          outcome: "succeeded",
        },
      );
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    if (afterWrite) {
      try {
        await afterWrite(file, updated);
        this.options.hostDiagnostics?.recordCapability(
          { hostOperationId },
          {
            capabilityId: "mcp",
            kind: "mcp",
            phase: "cleanup",
            outcome: "succeeded",
          },
        );
      } catch (cleanupErr) {
        this.options.hostDiagnostics?.recordCapability(
          { hostOperationId },
          {
            capabilityId: "mcp",
            kind: "mcp",
            phase: "cleanup",
            outcome: "failed",
            reasonCode: "invalid_config",
          },
        );
        throw cleanupErr;
      }
    }
  }
}
