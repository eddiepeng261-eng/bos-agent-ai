import { randomBytes, randomUUID } from "node:crypto";
import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { z } from "zod";
import {
  projectFolderRenameParams,
  type ProjectFolderRenameParams,
} from "../../shared/project-folder-rename";
import type { OmpScheduledToolHooks } from "./process-manager";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import {
  diagnosticsReference,
  diagnosticsSessionReference,
  diagnosticsToolReference,
} from "../diagnostics/omp-adapter";

const bodySchema = z
  .object({
    toolCallId: z.string().min(1).max(200),
    params: projectFolderRenameParams,
  })
  .strict();
type Approval = { requestId: string; key: string; approved: boolean };
type Capability = {
  sessionId: string;
  generation: string;
  fullAccess: boolean;
  approvals: Map<string, Approval>;
  operation?: { key: string; result: Promise<unknown> };
};

/** One bounded, approval-bound mutation per process generation; never accepts an arbitrary source path. */
export class ProjectRenameBridge implements OmpScheduledToolHooks {
  private server: Server | null = null;
  private url = "";
  private capabilities = new Map<string, Capability>();
  constructor(
    private options: {
      rename(
        sessionId: string,
        params: ProjectFolderRenameParams,
        canCommit: () => boolean,
      ): Promise<unknown>;
      changed(sessionId: string): void;
      diagnostics?: Pick<
        HostDiagnosticsAdapter,
        "recordApproval" | "recordFailure"
      >;
    },
  ) {}
  async start() {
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
      throw new Error("Project rename bridge unavailable");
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
      fullAccess,
      approvals: new Map(),
    });
    return { url: this.url, token };
  }
  private capability(sessionId: string, generation: string) {
    return [...this.capabilities.values()].find(
      (cap) => cap.sessionId === sessionId && cap.generation === generation,
    );
  }
  async observeApproval(
    sessionId: string,
    generation: string,
    event: Parameters<OmpScheduledToolHooks["observeApproval"]>[2],
  ) {
    if (event.toolName !== "rename_project_folder" || event.nativeSubagentId)
      return;
    const cap = this.capability(sessionId, generation);
    const parsed = bodySchema.safeParse({
      toolCallId: event.toolCallId,
      params: event.params,
    });
    if (!cap || !parsed.success || cap.approvals.size >= 32) return;
    cap.approvals.set(event.requestId, {
      requestId: event.requestId,
      key: JSON.stringify(parsed.data),
      approved: false,
    });
    this.approvalFact(cap, event.requestId, event.toolCallId, "requested");
  }
  async resolveApproval(
    sessionId: string,
    generation: string,
    requestId: string,
    approved: boolean,
  ) {
    const cap = this.capability(sessionId, generation),
      approval = cap?.approvals.get(requestId);
    if (!cap || !approval) return;
    if (approved) approval.approved = true;
    else cap.approvals.delete(requestId);
    this.approvalFact(
      cap,
      requestId,
      JSON.parse(approval.key).toolCallId,
      approved ? "approved" : "rejected",
    );
  }
  private approvalFact(
    cap: Capability,
    requestId: string,
    callId: string,
    decision: "requested" | "approved" | "rejected",
  ) {
    try {
      this.options.diagnostics?.recordApproval(
        {
          sessionId: diagnosticsSessionReference(cap.sessionId),
          processGeneration: diagnosticsReference("process", cap.generation),
        },
        {
          approvalId: diagnosticsReference(
            "approval",
            requestId,
            cap.generation,
          ),
          toolCallId: diagnosticsToolReference(callId, cap.generation),
          decision,
          phase: decision === "requested" ? "classified" : "grant_committed",
          outcome: "succeeded",
        },
      );
    } catch {}
  }
  revoke(sessionId: string, generation?: string) {
    for (const [token, cap] of this.capabilities)
      if (
        cap.sessionId === sessionId &&
        (!generation || cap.generation === generation)
      )
        this.capabilities.delete(token);
  }
  async close() {
    this.capabilities.clear();
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  private async handle(request: IncomingMessage, response: ServerResponse) {
    const reply = (status: number, body: unknown) => {
      if (!response.destroyed)
        response
          .writeHead(status, {
            "content-type": "application/json",
            "cache-control": "no-store",
          })
          .end(JSON.stringify(body));
    };
    try {
      const token = request.headers.authorization?.match(
        /^Bearer ([a-f0-9]{64})$/,
      )?.[1];
      const cap = token ? this.capabilities.get(token) : undefined;
      if (
        !cap ||
        request.headers.origin !== undefined ||
        request.headers.host !== new URL(this.url).host ||
        request.method !== "POST" ||
        request.url !== "/rename"
      ) {
        request.resume();
        reply(403, { error: "permission_denied" });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      request.setTimeout(10_000, () => request.destroy());
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 8192) {
          reply(413, { error: "invalid_request" });
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      request.setTimeout(0);
      const parsed = bodySchema.safeParse(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
      if (!parsed.success) {
        reply(400, { error: "invalid_request" });
        return;
      }
      const key = JSON.stringify(parsed.data);
      if (
        request.aborted ||
        !token ||
        this.capabilities.get(token) !== cap ||
        (!cap.fullAccess &&
          ![...cap.approvals.values()].some(
            (approval) => approval.approved && approval.key === key,
          ))
      ) {
        reply(403, { error: "permission_denied" });
        return;
      }
      if (cap.operation && cap.operation.key !== key) {
        reply(409, { error: "finish_current_turn" });
        return;
      }
      if (!cap.operation) {
        const operationId = randomUUID();
        const result = Promise.resolve().then(async () => {
          // Revocation while waiting for the request body must prevent admission.
          if (this.capabilities.get(token) !== cap)
            throw new Error("permission_denied");
          const value = await this.options.rename(
            cap.sessionId,
            parsed.data.params,
            () => this.capabilities.get(token) === cap,
          );
          try {
            this.options.changed(cap.sessionId);
          } catch {}
          return value;
        });
        cap.operation = { key, result };
        result.catch(() => {
          cap.operation = undefined;
          try {
            this.options.diagnostics?.recordFailure(
              {
                hostOperationId: operationId,
                sessionId: diagnosticsSessionReference(cap.sessionId),
              },
              {
                operationId,
                boundary: "projection",
                outcome: "failed",
                reasonCode: "unknown",
              },
            );
          } catch {}
        });
      }
      reply(200, await cap.operation.result);
    } catch (error) {
      // These errors originate from the bounded host operation, not model/provider credentials.
      reply(400, {
        error: error instanceof Error ? error.message : "operation_failed",
      });
    }
  }
}
