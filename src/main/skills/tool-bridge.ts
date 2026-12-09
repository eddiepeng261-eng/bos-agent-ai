import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { z } from "zod";
import {
  skillInstallParamsSchema,
  skillSearchParamsSchema,
} from "../../shared/skills";
import type { OmpScheduledToolHooks } from "../omp/host-tool-hooks";
import type { SkillService } from "./service";

const installBody = z
  .object({
    toolCallId: z.string().min(1).max(200),
    params: skillInstallParamsSchema,
  })
  .strict();
type Capability = {
  sessionId: string;
  generation: string;
  token: string;
  fullAccess: boolean;
  approvals: Map<
    string,
    { toolCallId: string; params: string; approved: boolean }
  >;
  pending: Set<AbortController>;
};

/** A root Work process may search; writes require the exact native tool approval. */
export class SkillToolBridge implements OmpScheduledToolHooks {
  private server: Server | null = null;
  private url = "";
  private capabilities = new Map<string, Capability>();
  constructor(private readonly service: SkillService) {}
  async start() {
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
      throw new Error("Skill bridge unavailable.");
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
    if (!this.server || profile !== "default") return null;
    const token = randomBytes(32).toString("hex");
    this.capabilities.set(token, {
      sessionId,
      generation,
      token,
      fullAccess,
      approvals: new Map(),
      pending: new Set(),
    });
    return { url: this.url, token };
  }
  private get(sessionId: string, generation: string) {
    return [...this.capabilities.values()].find(
      (cap) => cap.sessionId === sessionId && cap.generation === generation,
    );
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
  ) {
    if (event.toolName !== "install_skill" || event.nativeSubagentId) return;
    const cap = this.get(sessionId, generation),
      parsed = skillInstallParamsSchema.safeParse(event.params);
    if (!cap || !parsed.success || cap.approvals.size >= 32) return;
    cap.approvals.set(event.requestId, {
      toolCallId: event.toolCallId,
      params: JSON.stringify(parsed.data),
      approved: false,
    });
  }
  async resolveApproval(
    sessionId: string,
    generation: string,
    requestId: string,
    approved: boolean,
  ) {
    const cap = this.get(sessionId, generation),
      approval = cap?.approvals.get(requestId);
    if (!approval) return;
    if (approved) approval.approved = true;
    else cap?.approvals.delete(requestId);
  }
  revoke(sessionId: string, generation?: string) {
    for (const [token, cap] of this.capabilities)
      if (
        cap.sessionId === sessionId &&
        (!generation || generation === cap.generation)
      ) {
        this.capabilities.delete(token);
        for (const controller of cap.pending) controller.abort();
      }
  }
  async close() {
    for (const cap of this.capabilities.values())
      for (const controller of cap.pending) controller.abort();
    this.capabilities.clear();
    this.service.close();
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  private async handle(request: IncomingMessage, response: ServerResponse) {
    const reply = (status: number, value: unknown) => {
      if (response.destroyed) return;
      response.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify(value));
    };
    let cap: Capability | undefined, controller: AbortController | undefined;
    try {
      if (
        request.headers.origin !== undefined ||
        request.headers.host !== new URL(this.url).host
      )
        return reply(403, { error: "permission_denied" });
      if (
        request.method !== "POST" ||
        !["/search", "/install"].includes(request.url ?? "")
      )
        return reply(404, { error: "not_found" });
      const token = request.headers.authorization?.match(
        /^Bearer ([a-f0-9]{64})$/,
      )?.[1];
      cap = token ? this.capabilities.get(token) : undefined;
      if (!cap || cap.pending.size >= 4)
        return reply(403, { error: "permission_denied" });
      if (
        request.headers["content-type"]?.split(";")[0].trim() !==
        "application/json"
      )
        return reply(400, { error: "invalid_request" });
      const chunks: Buffer[] = [];
      let size = 0;
      request.setTimeout(10_000, () => request.destroy());
      for await (const chunk of request) {
        size += chunk.length;
        // Includes JSON escaping for the maximum schema-valid target and call ID.
        if (size > 32768) return reply(413, { error: "invalid_request" });
        chunks.push(Buffer.from(chunk));
      }
      request.setTimeout(0);
      const raw: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      controller = new AbortController();
      cap.pending.add(controller);
      const binding = cap,
        signal = controller.signal;
      response.once("close", () => {
        if (!response.writableEnded) controller?.abort();
      });
      const canCommit = () =>
        this.capabilities.get(binding.token) === binding &&
        !signal.aborted &&
        !request.aborted &&
        !response.destroyed;
      if (!canCommit()) return reply(403, { error: "permission_denied" });
      if (request.url === "/search")
        return reply(
          200,
          await this.service.search(skillSearchParamsSchema.parse(raw), signal),
        );
      const body = installBody.parse(raw);
      const approval = [...cap.approvals.entries()].find(
        ([, entry]) => entry.toolCallId === body.toolCallId,
      );
      if (
        !cap.fullAccess &&
        (!approval?.[1].approved ||
          approval[1].params !== JSON.stringify(body.params))
      )
        return reply(403, { error: "approval_required" });
      if (approval) cap.approvals.delete(approval[0]);
      reply(
        200,
        await this.service.installFromAgent(
          cap.sessionId,
          body.params,
          canCommit,
          signal,
        ),
      );
    } catch (error) {
      reply(400, {
        error: "skill_operation_failed",
        message:
          error instanceof Error
            ? error.message.slice(0, 300)
            : "Skill operation failed. Check Settings → Skill collection.",
      });
    } finally {
      if (controller) cap?.pending.delete(controller);
    }
  }
}
