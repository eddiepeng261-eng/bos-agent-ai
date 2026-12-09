import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  normalizeScheduledToolParamsInput,
  scheduledToolParamsSchema,
  scheduledProjectRefSchema,
  type ScheduledProjectOption,
} from "../../shared/scheduled-model";
import { ScheduledTaskService } from "../scheduled-task-service";
import {
  sameScheduledProject,
} from "../scheduled-primitives";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter.js";
import { diagnosticsSessionReference, diagnosticsReference, diagnosticsToolReference } from "../diagnostics/omp-adapter.js";
import { scheduledManagementParamsSchema } from "../../shared/scheduled-management-tool";
import { manageScheduledTasks } from "../scheduled-tool-management";
import { scheduledCommandHash } from "../scheduled-primitives";
import type { ScheduledReadQueries } from "../scheduled-ports";
const managementBodySchema = z.object({ toolCallId: z.string().min(1).max(200), params: scheduledManagementParamsSchema }).strict();
const bodySchema = z
  .object({
    toolCallId: z.string().min(1).max(200),
    params: scheduledToolParamsSchema,
  })
  .strict();
type Approval = {
  toolName: string;
  requestId: string;
  toolCallId: string;
  hash: string;
  project: ScheduledProjectOption;
  approved: boolean;
  readBinding?: string;
  hostOperationId: string;
  approvalRef: string;
  toolRef: string;
};
type Capability = {
  sessionId: string;
  generation: string;
  token: string;
  fullAccess: boolean;
  approvals: Map<string, Approval>;
  requests: Set<AbortController>;
};
export class ScheduledToolBridge {
  private server: Server | null = null;
  private url = "";
  private capabilities = new Map<string, Capability>();
  constructor(
    private readonly options: {
      service: ScheduledTaskService;
      projectForSource: (sessionId: string) => Promise<ScheduledProjectOption>;
      hostDiagnostics?: HostDiagnosticsAdapter;
      readQueries?: ScheduledReadQueries;
    },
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
      throw new Error("scheduled bridge did not bind");
    this.server = server;
    this.url = `http://127.0.0.1:${address.port}`;
    server.unref();
  }
  issue(
    sessionId: string,
    generation: string,
    profile: string,
    fullAccess = false,
  ): { url: string; token: string } | null {
    this.revoke(sessionId);
    if (profile !== "default" || !this.server) return null;
    const token = randomBytes(32).toString("hex");
    this.capabilities.set(token, {
      sessionId,
      generation,
      token,
      fullAccess,
      approvals: new Map(),
      requests: new Set(),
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
    event: {
      requestId: string;
      toolCallId: string;
      toolName: string;
      params: unknown;
      nativeSubagentId?: string;
    },
  ): Promise<void> {
    if (!["create_scheduled_task", "manage_scheduled_tasks"].includes(event.toolName) || event.nativeSubagentId)
      return;
    const cap = this.capability(sessionId, generation);
    if (!cap) return;
    const parsed = (event.toolName === "manage_scheduled_tasks" ? managementBodySchema : bodySchema).safeParse({
      toolCallId: event.toolCallId,
      params: normalizeScheduledToolParamsInput(event.params),
    });
    if (!parsed.success) return;
    const hostOperationId = randomUUID();
    const approvalRef = diagnosticsReference("approval", event.requestId, generation);
    const toolRef = diagnosticsToolReference(event.toolCallId, generation);
    const project = await this.options.projectForSource(sessionId);
    const query = "readQuery" in parsed.data.params ? parsed.data.params.readQuery : undefined;
    const readBinding = query ? await this.options.readQueries?.identify(query).catch(() => undefined) : undefined;
    if (!project.available || this.capability(sessionId, generation) !== cap)
      return;
    cap.approvals.set(event.requestId, {
      requestId: event.requestId,
      toolName: event.toolName,
      hostOperationId, approvalRef, toolRef,
      toolCallId: event.toolCallId,
      hash: scheduledCommandHash(parsed.data.params),
      project: {
        ...project,
        ref: scheduledProjectRefSchema.parse(project.ref),
      },
      approved: false,
      ...(readBinding ? { readBinding } : {}),
    });
    this.options.hostDiagnostics?.recordApproval(
      { sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", generation), hostOperationId },
      { approvalId: approvalRef, toolCallId: toolRef, decision: "requested", phase: "classified", outcome: "succeeded" },
    );
  }
  async resolveApproval(
    sessionId: string,
    generation: string,
    requestId: string,
    approved: boolean,
  ): Promise<void> {
    const cap = this.capability(sessionId, generation),
      approval = cap?.approvals.get(requestId);
    if (!approval) return;
    if (!approved) {
      cap!.approvals.delete(requestId);
      this.options.hostDiagnostics?.recordApproval(
        { sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", generation), hostOperationId: approval.hostOperationId },
        { approvalId: approval.approvalRef, toolCallId: approval.toolRef, decision: "rejected", phase: "grant_committed", outcome: "succeeded" },
      );
      return;
    }
    const project = await this.options.projectForSource(sessionId);
    if (
      this.capability(sessionId, generation) !== cap ||
      !sameScheduledProject(project, approval.project)
    )
      throw new BridgeFault(409, "request_conflict");
    approval.approved = true;
    this.options.hostDiagnostics?.recordApproval(
      { sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", generation), hostOperationId: approval.hostOperationId },
      { approvalId: approval.approvalRef, toolCallId: approval.toolRef, decision: "approved", phase: "grant_committed", outcome: "succeeded" },
    );
  }
  revoke(sessionId: string, generation?: string) {
    for (const [token, cap] of this.capabilities)
      if (
        cap.sessionId === sessionId &&
        (!generation || cap.generation === generation)
      ) {
        for (const approval of cap.approvals.values())
          this.options.hostDiagnostics?.recordApproval(
            { sessionId: diagnosticsSessionReference(cap.sessionId), processGeneration: diagnosticsReference("process", cap.generation), hostOperationId: approval.hostOperationId },
            { approvalId: approval.approvalRef, toolCallId: approval.toolRef, decision: "revoked", phase: "grant_committed", outcome: "succeeded" },
          );
        this.capabilities.delete(token);
        cap.approvals.clear();
        for (const controller of cap.requests) controller.abort();
      }
  }
  async close(): Promise<void> {
    for (const cap of [...this.capabilities.values()])
      this.revoke(cap.sessionId);
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  private async handle(request: IncomingMessage, response: ServerResponse) {
    const controller = new AbortController();
    let cap: Capability | undefined;
    request.on("aborted", () => controller.abort());
    response.on("close", () => {
      if (!response.writableEnded) controller.abort();
    });
    const reply = (status: number, value: unknown) => {
      if (!response.destroyed) {
        response.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        response.end(JSON.stringify(value));
      }
    };
    try {
      if (
        request.headers.origin !== undefined ||
        request.headers.host !== new URL(this.url).host
      )
        throw new BridgeFault(403, "permission_denied");
      if (request.method !== "POST")
        throw new BridgeFault(405, "permission_denied");
      if (!["/create", "/recover", "/manage"].includes(request.url ?? ""))
        throw new BridgeFault(404, "not_found");
      const token = request.headers.authorization?.match(
        /^Bearer ([a-f0-9]{64})$/,
      )?.[1];
      cap = token ? this.capabilities.get(token) : undefined;
      if (!cap) throw new BridgeFault(403, "permission_denied");
      if (
        request.headers["content-type"]?.split(";")[0].trim() !==
        "application/json"
      )
        throw new BridgeFault(400, "validation_failed");
      if (Number(request.headers["content-length"] ?? 0) > 131072) {
        request.resume();
        throw new BridgeFault(413, "validation_failed");
      }
      cap.requests.add(controller);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > 131072) throw new BridgeFault(413, "validation_failed");
        chunks.push(bytes);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw new BridgeFault(400, "validation_failed");
      }
      const management = request.url === "/manage";
      const parsed = (management ? managementBodySchema : bodySchema).safeParse(raw);
      if (!parsed.success) throw new BridgeFault(400, "validation_failed");
      if (controller.signal.aborted || this.capabilities.get(cap.token) !== cap)
        throw new BridgeFault(403, "permission_denied");
      const { toolCallId, params } = parsed.data;
      if (request.url === "/recover") {
        reply(
          200,
          await this.options.service.recoverFromTool(
            cap.sessionId,
            toolCallId,
            scheduledToolParamsSchema.parse(params),
          ),
        );
        return;
      }
      const approval = [...cap.approvals.values()].find(
        (value) => value.toolCallId === toolCallId && value.toolName === (management ? "manage_scheduled_tasks" : "create_scheduled_task") && value.approved,
      );
      if (!cap.fullAccess && !approval && !(management && "action" in params && params.action === "list"))
        throw new BridgeFault(403, "permission_denied");
      if (approval && approval.hash !== scheduledCommandHash(params))
        throw new BridgeFault(409, "request_conflict");
      if ("readQuery" in params && params.readQuery && !approval?.readBinding)
        throw new BridgeFault(403, "permission_denied");
      if ("readQuery" in params && params.readQuery &&
        await this.options.readQueries?.identify(params.readQuery).catch(() => undefined) !== approval?.readBinding)
        throw new BridgeFault(409, "request_conflict");
      const project = await this.options.projectForSource(cap.sessionId);
      if (approval && !sameScheduledProject(project, approval.project))
        throw new BridgeFault(409, "request_conflict");
      if (controller.signal.aborted || this.capabilities.get(cap.token) !== cap)
        throw new BridgeFault(403, "permission_denied");
      if (management) {
        reply(200, await manageScheduledTasks({
          service: this.options.service, projectForSource: this.options.projectForSource,
          sourceSessionId: cap.sessionId, toolCallId,
          params: scheduledManagementParamsSchema.parse(params),
          approvedProject: approval?.project ?? project, signal: controller.signal,
        }));
        return;
      }
      const summary = await this.options.service.createFromTool({
        sourceSessionId: cap.sessionId,
        toolCallId,
        params: scheduledToolParamsSchema.parse(params),
        signal: controller.signal,
        approvedProject: approval?.project ?? project,
        approvedReadBinding: approval?.readBinding,
        diagnosticsScope: { sessionId: diagnosticsSessionReference(cap.sessionId), processGeneration: diagnosticsReference("process", cap.generation), hostOperationId: approval?.hostOperationId ?? randomUUID() },
      });
      reply(200, summary);
    } catch (error) {
      const fault = error instanceof BridgeFault ? error : null;
      const code =
        fault?.code ??
        (error && typeof error === "object" && "detail" in error
          ? (error.detail as { code?: string }).code
          : undefined) ??
        "operation_failed";
      reply(
        fault?.status ??
          (code === "permission_denied" ? 403 : code === "not_found"
            ? 404
            : code === "request_conflict"
              ? 409
              : code === "request_cancelled"
                ? 409
                : 400),
        { error: { code, fields: error && typeof error === "object" && "detail" in error
          ? (error.detail as { fields?: unknown }).fields ?? {} : {} } },
      );
    } finally {
      cap?.requests.delete(controller);
    }
  }
}
class BridgeFault extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
