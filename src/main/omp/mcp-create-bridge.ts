import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  mcpServerFunctionParamsSchema,
  type McpServerFunctionParams,
} from "../../shared/mcp.js";
import type { OmpScheduledToolHooks } from "./host-tool-hooks.js";

const bodySchema = z
  .object({
    toolCallId: z.string().min(1).max(200),
    params: mcpServerFunctionParamsSchema,
  })
  .strict();
// Covers the schema's 50 × 500-character argv, including JSON escaping.
const MAX_BODY_BYTES = 262144;
type Approval = { toolCallId: string; serialized: string; approved: boolean };
type Capability = {
  sessionId: string;
  generation: string;
  token: string;
  fullAccess: boolean;
  approvals: Map<string, Approval>;
};

/** Approval-bound, per-process capability for adding one MCP server to native OMP config. */
export class McpCreateBridge implements OmpScheduledToolHooks {
  private server: Server | null = null;
  private url = "";
  private capabilities = new Map<string, Capability>();

  constructor(
    private readonly create: (
      params: McpServerFunctionParams,
      canCommit: () => boolean,
    ) => Promise<unknown>,
  ) {}

  async start(): Promise<void> {
    if (this.server) return;
    const server = createServer((request, response) => {
      void this.handle(request, response);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("MCP create bridge unavailable");
    this.server = server;
    this.url = `http://127.0.0.1:${address.port}`;
    server.unref();
  }

  issue(
    sessionId: string,
    generation: string,
    profile: string,
    fullAccess = false,
  ) {
    this.revoke(sessionId);
    if (profile !== "default" || !this.server) return null;
    const token = randomBytes(32).toString("hex");
    this.capabilities.set(token, {
      sessionId,
      generation,
      token,
      fullAccess,
      approvals: new Map(),
    });
    return { url: this.url, token };
  }

  async observeApproval(
    sessionId: string,
    generation: string,
    event: {
      requestId: string;
      toolCallId: string;
      toolName: string;
      params: unknown;
      nativeSubagentId?: string;
    },
  ): Promise<void> {
    if (event.toolName !== "create_mcp_server" || event.nativeSubagentId)
      return;
    const cap = this.get(sessionId, generation);
    const parsed = bodySchema.shape.params.safeParse(event.params);
    if (!cap || !parsed.success || cap.approvals.size >= 32) return;
    cap.approvals.set(event.requestId, {
      toolCallId: event.toolCallId,
      serialized: JSON.stringify(parsed.data),
      approved: false,
    });
  }

  async resolveApproval(
    sessionId: string,
    generation: string,
    requestId: string,
    approved: boolean,
  ): Promise<void> {
    const approval = this.get(sessionId, generation)?.approvals.get(requestId);
    if (!approval) return;
    if (approved) approval.approved = true;
    else this.get(sessionId, generation)?.approvals.delete(requestId);
  }

  revoke(sessionId: string, generation?: string): void {
    for (const [token, cap] of this.capabilities)
      if (
        cap.sessionId === sessionId &&
        (!generation || cap.generation === generation)
      )
        this.capabilities.delete(token);
  }

  async close(): Promise<void> {
    this.capabilities.clear();
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  private get(sessionId: string, generation: string) {
    return [...this.capabilities.values()].find(
      (cap) => cap.sessionId === sessionId && cap.generation === generation,
    );
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const reply = (status: number, body: unknown) => {
      if (response.destroyed) return;
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    try {
      if (
        request.headers.origin !== undefined ||
        request.headers.host !== new URL(this.url).host
      )
        return reply(403, { error: "permission_denied" });
      if (request.method !== "POST" || request.url !== "/create")
        return reply(404, { error: "not_found" });
      const token = request.headers.authorization?.match(
        /^Bearer ([a-f0-9]{64})$/,
      )?.[1];
      const cap = token ? this.capabilities.get(token) : undefined;
      if (!cap) return reply(403, { error: "permission_denied" });
      if (
        request.headers["content-type"]?.split(";")[0].trim() !==
        "application/json"
      )
        return reply(400, { error: "validation_failed" });
      if (Number(request.headers["content-length"] ?? 0) > MAX_BODY_BYTES) {
        request.resume();
        return reply(413, { error: "validation_failed" });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      request.setTimeout(10_000, () => request.destroy());
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > MAX_BODY_BYTES)
          return reply(413, { error: "validation_failed" });
        chunks.push(bytes);
      }
      request.setTimeout(0);
      let raw: unknown;
      try {
        raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(400, { error: "validation_failed" });
      }
      const parsed = bodySchema.safeParse(raw);
      if (!parsed.success) return reply(400, { error: "validation_failed" });
      const { toolCallId, params } = parsed.data;
      const approval = [...cap.approvals.values()].find(
        (item) => item.toolCallId === toolCallId,
      );
      if (
        (!cap.fullAccess &&
          (!approval?.approved ||
            approval.serialized !== JSON.stringify(params))) ||
        this.capabilities.get(cap.token) !== cap
      )
        return reply(403, { error: "approval_required" });
      if (approval)
        cap.approvals.delete(
          [...cap.approvals].find(([, item]) => item === approval)![0],
        );
      const result = await this.create(
        params,
        () =>
          this.capabilities.get(cap.token) === cap &&
          !request.aborted &&
          !response.destroyed,
      );
      reply(200, result);
    } catch (error) {
      const message =
        error instanceof Error && error.message.length <= 300
          ? error.message
          : "MCP configuration could not be saved. Check Settings → MCP.";
      reply(500, { error: "create_failed", message });
    }
  }
}
