import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  forwardModelStream,
  interruptModelResponse,
  isUpstreamTimeoutError,
  upstreamErrorCode,
} from "./model-stream.js";
import type { OmpModelSelection } from "../../shared/omp-connections.js";
import { answerImageCapability } from "./model-gateway-image-capability.js";
import { forwardGatewayImage, modelGatewayHeaders, modelGatewayRoute, validateTarget, type Target } from "./model-gateway-transport.js";
export type { Target } from "./model-gateway-transport.js";
import { diagnosticsSessionReference, diagnosticsReference } from "../diagnostics/omp-adapter.js";
import { ModelTransportObservation } from "./model-transport-observation.js";
import type { DiagnosticsFields } from "../../shared/diagnostics.js";
import { answerLocalModelList, isLocalModelListPath } from "./local-model-list.js";

export type ModelGatewayDiagnosticObservation = DiagnosticsFields["gateway.request"] & { readonly sessionRef: string };

export type ModelGatewayDiagnosticsObserver = (
  observation: ModelGatewayDiagnosticObservation,
) => void;

export interface DoctorGatewayBudget {
  readonly maxRequests: number;
  readonly maxInputBytes: number;
  readonly deadline: number;
}

export interface DoctorGatewayBindingOptions {
  readonly doctorTaskId: string;
  readonly generation: number;
  readonly grantId: string;
  readonly budget: DoctorGatewayBudget;
  readonly onUsageUpdate?: (usage: {
    readonly requestsCount: number;
    readonly inputBytes: number;
  }) => void;
}

type DoctorBindingState = {
  readonly doctorTaskId: string;
  readonly generation: number;
  readonly grantId: string;
  readonly budget: DoctorGatewayBudget;
  requestsCount: number;
  inputBytes: number;
  revoked: boolean;
  readonly onUsageUpdate?: (usage: {
    readonly requestsCount: number;
    readonly inputBytes: number;
  }) => void;
};

type Binding = {
  bindingId: string;
  sessionId: string;
  sessionRef: string;
  modelRef: string;
  server: Server;
  url: string;
  capability: string;
  credential: string;
  selection: OmpModelSelection;
  target: Target;
  controllers: Set<AbortController>;
  closed: boolean;
  doctorState?: DoctorBindingState;
};

export interface OmpModelGatewayOptions {
  readonly resolveTarget: (
    selection: OmpModelSelection,
  ) => Promise<Target>;
  readonly observer?: ModelGatewayDiagnosticsObserver;
  /** Idle window between upstream body chunks; 0 disables it. */
  readonly upstreamIdleTimeoutMs?: number;
}

/** A model-only HTTP gateway: provider credentials never enter the OMP environment.
 * The session capability can request the selected model, but cannot retrieve keys,
 * choose arbitrary hosts, follow redirects, or call provider administration APIs. */
export class OmpModelGateway {
  private readonly sessions = new Map<string, Binding>();
  private readonly resolveTarget: (selection: OmpModelSelection) => Promise<Target>;
  private readonly observer?: ModelGatewayDiagnosticsObserver;
  private readonly upstreamIdleTimeoutMs?: number;
  private closed = false;

  constructor(
    resolveTargetOrOptions:
      | ((selection: OmpModelSelection) => Promise<Target>)
      | OmpModelGatewayOptions,
  ) {
    if (typeof resolveTargetOrOptions === "function") {
      this.resolveTarget = resolveTargetOrOptions;
    } else {
      this.resolveTarget = resolveTargetOrOptions.resolveTarget;
      this.observer = resolveTargetOrOptions.observer;
      this.upstreamIdleTimeoutMs = resolveTargetOrOptions.upstreamIdleTimeoutMs;
    }
  }

  private emit(observation: ModelGatewayDiagnosticObservation): void {
    if (this.observer) {
      try {
        this.observer(observation);
      } catch {
        // Safe diagnostics: observer failures must not crash the gateway loop
      }
    }
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  matches(
    sessionId: string,
    selection: OmpModelSelection | undefined,
  ): boolean {
    const current = this.sessions.get(sessionId)?.selection;
    return (
      !!current &&
      current.provider === selection?.provider &&
      current.modelId === selection.modelId
    );
  }

  getPort(sessionId: string): number | null {
    const binding = this.sessions.get(sessionId);
    if (!binding || !binding.url) return null;
    const port = new URL(binding.url).port;
    return port ? Number(port) : null;
  }

  getDoctorUsage(sessionId: string): { readonly requestsCount: number; readonly inputBytes: number } | null {
    const binding = this.sessions.get(sessionId);
    if (!binding || !binding.doctorState) return null;
    return {
      requestsCount: binding.doctorState.requestsCount,
      inputBytes: binding.doctorState.inputBytes,
    };
  }

  revokeDoctorGrant(
    sessionId: string,
    doctorTaskId: string,
    generation: number,
    grantId: string,
  ): boolean {
    const binding = this.sessions.get(sessionId);
    if (
      !binding ||
      binding.closed ||
      !binding.doctorState ||
      binding.doctorState.doctorTaskId !== doctorTaskId ||
      binding.doctorState.generation !== generation ||
      binding.doctorState.grantId !== grantId
    ) {
      return false;
    }
    binding.doctorState.revoked = true;
    for (const controller of binding.controllers) {
      controller.abort();
    }
    return true;
  }

  async attach(
    sessionId: string,
    selection: OmpModelSelection,
    environment: Record<string, string>,
    doctorOptions?: DoctorGatewayBindingOptions,
  ): Promise<Record<string, string>> {
    if (this.closed) throw new Error("模型请求服务已关闭。");
    await this.detach(sessionId);
    const target = await this.resolveTarget(selection);
    const entries = Object.entries(environment);
    if (!target.request && (entries.length !== 1 || !entries[0]![1]))
      throw new Error("模型凭据环境无效。");
    validateTarget(target);
    const bindingId = randomBytes(16).toString("hex");
    const sessionRef = diagnosticsSessionReference(sessionId);
    const modelRef = diagnosticsReference("model", JSON.stringify([selection.provider, selection.modelId]));

    const doctorState: DoctorBindingState | undefined = doctorOptions
      ? {
          doctorTaskId: doctorOptions.doctorTaskId,
          generation: doctorOptions.generation,
          grantId: doctorOptions.grantId,
          budget: {
            maxRequests: doctorOptions.budget.maxRequests,
            maxInputBytes: doctorOptions.budget.maxInputBytes,
            deadline: doctorOptions.budget.deadline,
          },
          requestsCount: 0,
          inputBytes: 0,
          revoked: false,
          onUsageUpdate: doctorOptions.onUsageUpdate,
        }
      : undefined;

    const binding: Binding = {
      bindingId,
      sessionId,
      sessionRef,
      modelRef,
      server: createServer(),
      url: "",
      capability: randomBytes(32).toString("base64url"),
      credential: entries[0]?.[1] ?? "",
      selection,
      target,
      controllers: new Set(),
      closed: false,
      doctorState,
    };
    binding.server.on("request", (req, res) => {
      void this.handle(binding, req, res);
    });
    await new Promise<void>((resolve, reject) => {
      binding.server.once("error", reject);
      binding.server.listen(0, "127.0.0.1", () => {
        binding.server.removeListener("error", reject);
        resolve();
      });
    });
    const address = binding.server.address();
    if (!address || typeof address === "string")
      throw new Error("模型请求服务启动失败。");
    binding.url = `http://127.0.0.1:${address.port}`;
    if (this.closed) {
      await this.close(binding);
      throw new Error("模型请求服务已关闭。");
    }
    this.sessions.set(sessionId, binding);
    this.emit({
      hostOperationId: randomBytes(8).toString("hex"),
      bindingId: binding.bindingId,
      sessionRef: binding.sessionRef,
      phase: "bound",
      outcome: "succeeded",
      modelRef: binding.modelRef,
    });
    return {
      ...(target.request ? { BOSAGENT_OFFICIAL_MODEL: selection.modelId } : { [entries[0]![0]]: binding.capability }),
      BOSAGENT_MODEL_GATEWAY_KEY: binding.capability,
      BOSAGENT_MODEL_GATEWAY_PROVIDER: selection.provider,
      BOSAGENT_MODEL_GATEWAY_URL: binding.url,
    };
  }

  async retarget(
    sessionId: string,
    selection: OmpModelSelection,
    environment: Record<string, string>,
  ): Promise<() => void> {
    const binding = this.sessions.get(sessionId);
    const values = Object.values(environment);
    if (!binding || binding.closed || binding.target.request || values.length !== 1 || !values[0])
      throw new Error("此模型连接需要在当前操作结束后重启会话。");
    const target = await this.resolveTarget(selection);
    validateTarget(target);
    if (binding.closed || this.sessions.get(sessionId) !== binding)
      throw new Error("当前会话已停止。");
    const previous = {
      selection: binding.selection,
      credential: binding.credential,
      target: binding.target,
      modelRef: binding.modelRef,
    };
    const newModelRef = diagnosticsReference("model", JSON.stringify([selection.provider, selection.modelId]));
    Object.assign(binding, { selection, credential: values[0], target, modelRef: newModelRef });
    return () => {
      if (!binding.closed) Object.assign(binding, previous);
    };
  }

  private async handle(
    binding: Binding,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const hostOperationId = randomBytes(16).toString("hex");
    const transport = this.observer ? new ModelTransportObservation() : undefined;
    const fail = (status: number, reasonCode: NonNullable<ModelGatewayDiagnosticObservation["reasonCode"]> = "rejected", message?: string,
      requestShape?: ModelGatewayDiagnosticObservation["requestShape"]) => {
      this.emit({
        hostOperationId,
        bindingId: binding.bindingId,
        sessionRef: binding.sessionRef,
        phase: "rejected",
        ...(transport ? { transport: transport.snapshot() } : {}),
        httpStatus: status,
        outcome: "failed",
        reasonCode,
        modelRef: binding.modelRef,
        ...(requestShape ? { requestShape } : {}),
      });
      interruptModelResponse(response, binding.target.api, status, message);
    };

    let upstreamFailed = false;
    let downstreamCompleted = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort("request_timeout"), 15 * 60_000);
    binding.controllers.add(controller);
    response.on("close", () => {
      if (!response.writableFinished && !upstreamFailed)
        controller.abort(downstreamCompleted ? "downstream_completed" : "client_disconnected");
    });

    try {
      const { credential, selection, target: endpoint } = binding;
      const url = new URL(request.url ?? "/", binding.url);
      if (
        binding.closed ||
        url.origin !== binding.url ||
        request.headers.host !== new URL(binding.url).host
      ) {
        fail(401, "unauthorized_origin");
        return;
      }
      const capability =
        request.headers.authorization?.replace(/^Bearer /u, "") ??
        request.headers["x-api-key"] ??
        request.headers["x-goog-api-key"] ??
        url.searchParams.get("key");
      if (capability !== binding.capability) {
        fail(401, "invalid_capability");
        return;
      }

      // Doctor grant checks
      if (binding.doctorState) {
        if (binding.doctorState.revoked) {
          fail(403, "doctor_grant_revoked", "Doctor grant revoked");
          return;
        }
        if (Date.now() > binding.doctorState.budget.deadline) {
          fail(408, "doctor_deadline_exceeded", "Doctor grant deadline exceeded");
          return;
        }
        if (binding.doctorState.requestsCount >= binding.doctorState.budget.maxRequests) {
          fail(429, "doctor_requests_budget_exhausted", "Doctor request budget exhausted");
          return;
        }
      }

      if (!binding.doctorState && request.method === "GET" && url.pathname === "/bosagent/image-capability") {
        if (url.searchParams.get("model") !== selection.modelId || url.searchParams.get("provider") !== selection.provider) {
          fail(403, "model_mismatch");
          return;
        }
        await answerImageCapability({ response, target: endpoint, selection, credential, signal: controller.signal,
          current: () => !binding.closed && binding.selection === selection });
        return;
      }

      const { google, geminiRequest, imageGeneration, allowed, encodedPath } =
        modelGatewayRoute(endpoint.api, url.pathname, request.url ?? "/");
      // OMP reads the provider catalogue when a session opens. Answer it here:
      // this binding serves exactly one model, so an upstream probe could only
      // fail or advertise models the gateway then rejects.
      if (request.method === "GET" && !google && !binding.doctorState && isLocalModelListPath(url.pathname)) {
        answerLocalModelList(response, selection.modelId);
        return;
      }
      if (request.method !== "POST" || !allowed || encodedPath) {
        fail(403, "method_or_path_disallowed", undefined, {
          method: request.method === "POST" ? "POST" : request.method === "GET" ? "GET" : "other",
          path: encodedPath ? "encoded" : allowed ? "allowed" : "not_allowed",
        });
        return;
      }

      const maxBytes = binding.doctorState
        ? Math.min(32 * 1024 * 1024, binding.doctorState.budget.maxInputBytes - binding.doctorState.inputBytes)
        : 32 * 1024 * 1024;

      if (binding.doctorState && maxBytes <= 0) {
        fail(413, "doctor_input_bytes_exhausted", "Doctor input bytes budget exhausted");
        return;
      }

      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > maxBytes) {
          fail(413, binding.doctorState ? "doctor_input_bytes_exhausted" : "body_too_large");
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks).toString("utf8");
      let parsed: { model?: unknown };
      try {
        parsed = JSON.parse(body) as { model?: unknown };
      } catch {
        // OMP posts the edit body as multipart; the gateway only transports the
        // JSON shape, so say so instead of reporting a transport failure.
        const unsupported = imageGeneration && /^multipart\/form-data/i.test(String(request.headers["content-type"] ?? ""));
        fail(unsupported ? 400 : 503, unsupported ? "image_invalid_request" : "upstream_fetch_error",
          unsupported ? "Reference images must be sent as base64 data URLs" : "模型请求格式无效，本次生成已中止。");
        return;
      }
      const model = google && !imageGeneration
        ? geminiRequest?.modelId
        : parsed.model;
      if (model !== selection.modelId) {
        fail(403, "model_mismatch");
        return;
      }

      // Check doctor state once more after reading full body
      if (binding.doctorState) {
        if (binding.doctorState.revoked) {
          fail(403, "doctor_grant_revoked", "Doctor grant revoked");
          return;
        }
        if (Date.now() > binding.doctorState.budget.deadline) {
          fail(408, "doctor_deadline_exceeded", "Doctor grant deadline exceeded");
          return;
        }
        if (binding.doctorState.requestsCount >= binding.doctorState.budget.maxRequests) {
          fail(429, "doctor_requests_budget_exhausted", "Doctor request budget exhausted");
          return;
        }
        const bodyBytes = Buffer.byteLength(body, "utf8");
        if (binding.doctorState.inputBytes + bodyBytes > binding.doctorState.budget.maxInputBytes) {
          fail(413, "doctor_input_bytes_exhausted", "Doctor input bytes budget exhausted");
          return;
        }
        // Count request and bytes for upstream dispatch (including retries)
        binding.doctorState.requestsCount++;
        binding.doctorState.inputBytes += bodyBytes;
        binding.doctorState.onUsageUpdate?.({
          requestsCount: binding.doctorState.requestsCount,
          inputBytes: binding.doctorState.inputBytes,
        });
      }

      if (imageGeneration) {
        if (endpoint.request) return fail(404, "rejected");
        await forwardGatewayImage({
          target: endpoint, body: parsed, credential, signal: controller.signal, transport, response, fail,
          observe: fields => this.emit({
            hostOperationId, bindingId: binding.bindingId, sessionRef: binding.sessionRef, modelRef: binding.modelRef, ...fields,
          }),
        });
        return;
      }

      const headers = modelGatewayHeaders(request, endpoint.api, credential);
      await forwardModelStream({
        baseUrl: endpoint.baseUrl, api: endpoint.api, url, headers, body,
        signal: controller.signal, response, credential, transport,
        idleTimeoutMs: this.upstreamIdleTimeoutMs, request: endpoint.request,
        onUpstreamFailure: () => { upstreamFailed = true; },
        onTerminal: () => { downstreamCompleted = true; },
        observe: (fields) => this.emit({
          hostOperationId, bindingId: binding.bindingId, sessionRef: binding.sessionRef,
          modelRef: binding.modelRef, ...fields,
          ...(transport ? { transport: transport.snapshot() } : {}),
        }),
      });
    } catch (error) {
      const terminalDelivered = controller.signal.reason === "downstream_completed";
      transport?.end(terminalDelivered ? "completed" : controller.signal.aborted
        ? controller.signal.reason === "request_timeout" ? "request_timeout" : binding.closed ? "detached" : "client_disconnected"
        : upstreamFailed ? "upstream_error" : "unknown", terminalDelivered ? undefined : error);
      if (terminalDelivered) {
        // The client closed after the terminal frame: the generation finished, so
        // releasing the upstream request is cleanup rather than a cancellation.
        this.emit({
          hostOperationId,
          bindingId: binding.bindingId,
          sessionRef: binding.sessionRef,
          phase: "completed",
          ...(transport ? { transport: transport.snapshot() } : {}),
          outcome: "succeeded",
          modelRef: binding.modelRef,
        });
        response.destroy();
        return;
      }
      if (controller.signal.aborted && controller.signal.reason !== "request_timeout") {
        this.emit({
          hostOperationId,
          bindingId: binding.bindingId,
          sessionRef: binding.sessionRef,
          phase: "aborted",
          ...(transport ? { transport: transport.snapshot() } : {}),
          outcome: "cancelled",
          reasonCode: binding.closed ? "detached" : "stream_interrupted",
          modelRef: binding.modelRef,
        });
        response.destroy();
        return;
      }
      // Express only known facts: the request deadline fired, or the upstream
      // transport timed out. Every other upstream error stays unclassified.
      if (controller.signal.reason === "request_timeout") {
        fail(503, "upstream_timeout", "模型请求超时：上游超过 15 分钟未完成响应，已中止。");
      } else if (isUpstreamTimeoutError(error)) {
        fail(503, "upstream_timeout", "上游模型响应中断：流式传输长时间未返回数据，已中止。");
      } else {
        // Name the safe transport code: "no answer" and "connection dropped"
        // otherwise reach the user as the same sentence.
        const code = upstreamErrorCode(error);
        fail(503, "upstream_fetch_error", code
          ? `上游模型服务连接中断（${code}），本次生成已中止。`
          : "上游模型服务连接中断，本次生成已中止。");
      }
    } finally {
      clearTimeout(timer);
      binding.controllers.delete(controller);
      request.resume();
    }
  }

  async detach(sessionId: string): Promise<void> {
    const binding = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    if (binding) {
      this.emit({
        hostOperationId: randomBytes(8).toString("hex"),
        bindingId: binding.bindingId,
        sessionRef: binding.sessionRef,
        phase: "detached",
        outcome: "succeeded",
        modelRef: binding.modelRef,
      });
      await this.close(binding);
    }
  }

  private async close(binding: Binding): Promise<void> {
    binding.closed = true;
    for (const controller of binding.controllers) controller.abort();
    binding.credential = "";
    binding.server.closeAllConnections();
    await new Promise<void>((resolve) => binding.server.close(() => resolve()));
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.sessions.keys()].map((id) => this.detach(id)));
  }
}
