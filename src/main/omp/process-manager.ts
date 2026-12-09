import { diagnosticProcessSignal } from "../../shared/process-lifecycle-diagnostics.js";
import { revokeHostTools } from "./host-tool-bindings";
import { OmpUiRequests } from "./ui-requests";
import { PrivateDaemonLifetimes, waitPrivateDaemon } from "./private-daemon";
import { observeHostApproval } from "./host-approval-routing";
import { issueProcessTools, prepareProcessProjectMemory, type ProcessToolHooks } from "./process-tool-bindings";
import { SubagentMessageIdentity } from "./subagent-message-identity";
import { projectScheduledOmpFrame } from "./scheduled-reply";
import type { OmpRuntimePaths, OmpSessionOptions, OmpProcessDiagnostic } from "./process-contract";
export type { OmpRuntimePaths, OmpSandboxMode, OmpExecutionSandbox, OmpSessionOptions, OmpProcessDiagnostic } from "./process-contract";
export type { OmpScheduledToolHooks } from "./host-tool-hooks";
import { captureDiagnosticStderr, sanitizeDiagnostic } from "./process-diagnostic-text.js";
import { recordComputerTimings } from './computer-timings.js';
import { randomUUID } from "node:crypto";
import { spawnOmpProcess, type OmpSpawnOptions } from "./child-process.js";
import { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";
import type {
  OmpExtensionUiResponse,
  OmpRpcCommand,
  OmpServerFrame,
} from "../../shared/omp-protocol.js";
import { OmpRpcClient, type OmpRpcRequestOptions } from "../../transport/omp-rpc-client.js";
import {
  projectOmpFrame,
  type BosagentRuntimeEvent,
} from "../../transport/omp-event-projector.js";
import { prepareMacosSeatbeltSandbox } from "./macos-seatbelt.js";
import { runtimeInterruption } from "./runtime-event-delivery.js";
import {
  ompModelSelectionSchema,
} from "../../shared/omp-connections.js";
import { ompRuntimeOrigin, type OmpFrameObservation, type OmpRuntimeOrigin } from "../../shared/omp-provenance.js";
import type { DiagnosticLiveSample, DiagnosticsScope } from "../../shared/diagnostics.js";
import { diagnosticsReference, diagnosticsSessionReference, diagnosticsRpcReference, diagnosticsRunReference, diagnosticsOperationReference } from "../diagnostics/omp-adapter.js";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter.js";
import { classifyDiagnosticFailure, isDiagnosticCancellation } from "../../shared/diagnostics-failure.js";
export type OmpProcessObservation = OmpFrameObservation & Readonly<{ sessionId: string; processGeneration: string }>;
export interface OmpChildProcess extends EventEmitter {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
  pid?: number;
  killed?: boolean;
}
export type { OmpSpawnOptions };

type Session = {
  sessionId: string;
  generation: string;
  origin?: OmpRuntimeOrigin;
  scheduledPrompt?: { runId: string; jobId: string };
  scheduledRevoked: boolean;
  scheduledBound: boolean;
  child: OmpChildProcess;
  client: OmpRpcClient;
  listeners: Set<(event: BosagentRuntimeEvent) => void>;
  ready: boolean;
  stopping: boolean;
  interrupted: boolean;
  exited: boolean;
  termination?: Promise<void>;
  uiRequests: OmpUiRequests;
  stoppingChildren: Set<string>;
  aborting?: boolean;
  abortOperation?: Promise<unknown>;
  exit?: Promise<void>;
  resolveExit?: () => void;
  stderrBytes: number;
  stderrTail: string;
};

type ManagerOptions = ProcessToolHooks & {
  runtime: OmpRuntimePaths;
  startupTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  spawn?: (
    bunPath: string,
    ompCliPath: string,
    options: OmpSessionOptions,
  ) => OmpChildProcess;
  openExternal?: (url: string) => Promise<void>;
  onStartupFailure?: (detail: { sessionId: string; error: Error }) => void;
  onDiagnostic?: (detail: OmpProcessDiagnostic) => void;
  onObservation?: (observation: OmpProcessObservation) => void;
  onAutomaticTitle?: (sessionId: string, title: string, current: () => boolean) => void;
  onSessionExit?: (sessionId: string, processGeneration: string, expected: boolean) => void;
  hostDiagnostics?: HostDiagnosticsAdapter;
  onDiagnosticStderr?: (sessionRef: string, text: string, processGenerationRef: string) => void;
};

export class OmpProcessManager {
  private readonly sessions = new Map<string, Session>();
  private readonly daemons = new PrivateDaemonLifetimes();

  private revokeTools(id: string, generation?: string): void {
    revokeHostTools(this.options, id, generation);
  }
  private readonly startupTimeout: number;
  private readonly shutdownTimeout: number;
  private shuttingDown = false;

  constructor(private readonly options: ManagerOptions) {
    // The runtime loads its extension graph from TypeScript sources on first
    // use; a cold Windows start measured ~20s on the packaging host, so the old
    // 15s cap killed healthy starts and every send failed with a timeout. One
    // uniform 60s budget keeps every platform working without per-OS tuning.
    this.startupTimeout = options.startupTimeoutMs ?? 60_000;
    this.shutdownTimeout = options.shutdownTimeoutMs ?? 2_000;
  }

  sessionIds(): string[] {
    return [...this.sessions.keys()];
  }

  async sampleDiagnostics(sessionId: string): Promise<DiagnosticLiveSample> {
    const session = this.sessions.get(sessionId);
    const sessionRef = diagnosticsSessionReference(sessionId);
    const now = Date.now();
    if (!session) {
      return {
        sessionId,
        sessionRef,
        status: "inactive",
        processGenerationRef: null,
        sampleAt: now,
        isReady: false,
        isStopping: false,
        isExited: true,
        activeUiRequestsCount: 0,
      };
    }
    const processGenerationRef = diagnosticsReference("process", session.generation);
    if (!session.ready || session.stopping || session.exited) {
      return {
        sessionId,
        sessionRef,
        status: session.stopping ? "unavailable" : "inactive",
        processGenerationRef,
        sampleAt: now,
        isReady: session.ready,
        isStopping: session.stopping,
        isExited: session.exited,
        activeUiRequestsCount: session.uiRequests.pending.size,
      };
    }
    let registeredToolsCount: number | undefined;
    let subagentsCount: number | undefined;
    let totalMessagesCount: number | undefined;
    const issues: string[] = [];
    await Promise.all([
      (async () => {
        try {
          const state = await session.client.request<{ dumpTools?: unknown[] }>({ type: "get_state" }, { timeoutMs: 1000 });
          if (Array.isArray(state?.dumpTools)) registeredToolsCount = state.dumpTools.length;
          else issues.push("state_fields_missing");
        } catch (error) {
          issues.push(error instanceof Error && /timed? ?out/i.test(error.message) ? "state_rpc_timeout" : "state_rpc_failed");
        }
      })(),
      (async () => {
        try {
          const stats = await session.client.request<{ totalMessages?: number }>({ type: "get_session_stats" }, { timeoutMs: 1000 });
          if (Number.isSafeInteger(stats?.totalMessages) && stats.totalMessages! >= 0) totalMessagesCount = stats.totalMessages;
          else issues.push("stats_fields_missing");
        } catch (error) {
          issues.push(error instanceof Error && /timed? ?out/i.test(error.message) ? "stats_rpc_timeout" : "stats_rpc_failed");
        }
      })(),
      (async () => {
        try {
          const result = await session.client.request<{ subagents?: unknown[] }>({ type: "get_subagents" }, { timeoutMs: 1000 });
          if (Array.isArray(result?.subagents)) subagentsCount = result.subagents.length;
          else issues.push("subagents_fields_missing");
        } catch (error) {
          issues.push(error instanceof Error && /timed? ?out/i.test(error.message) ? "subagents_rpc_timeout" : "subagents_rpc_failed");
        }
      })(),
    ]);
    if (this.sessions.get(sessionId) !== session || session.exited || session.stopping || !session.ready) {
      issues.push("source_changed");
      registeredToolsCount = subagentsCount = totalMessagesCount = undefined;
    }
    return {
      sessionId,
      sessionRef,
      status: issues.length ? "unavailable" : "active",
      processGenerationRef,
      sampleAt: now,
      isReady: session.ready,
      isStopping: session.stopping,
      isExited: session.exited,
      activeUiRequestsCount: session.uiRequests.pending.size,
      ...(registeredToolsCount !== undefined ? { registeredToolsCount } : {}),
      ...(subagentsCount !== undefined ? { subagentsCount } : {}),
      ...(totalMessagesCount !== undefined ? { totalMessagesCount } : {}),
      ...(issues.length ? { issues } : {}),
    };
  }
  private diagnostic(
    sessionId: string,
    event: OmpProcessDiagnostic["event"],
    detail: Omit<OmpProcessDiagnostic, "sessionId" | "event"> = {},
  ): void {
    const generation = detail.generationId ?? this.sessions.get(sessionId)?.generation ?? "";
    const scope: DiagnosticsScope = { sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", generation) };
    if (event === "spawned") {
      this.options.hostDiagnostics?.recordProcessLifecycle(scope, { phase: "spawned", outcome: "succeeded" });
    } else if (event === "ready") {
      this.options.hostDiagnostics?.recordProcessLifecycle(scope, { phase: "ready", outcome: "succeeded" });
    } else if (event === "stop_requested") {
      this.options.hostDiagnostics?.recordProcessLifecycle(scope, { phase: "stop_requested", outcome: "succeeded" });
    } else if (event === "stop_returned") {
      this.options.hostDiagnostics?.recordProcessLifecycle(scope, { phase: "stop_returned", outcome: detail.exited ? "succeeded" : "outcome_unknown" });
    } else if (event === "signal_sent") {
      this.options.hostDiagnostics?.recordProcessLifecycle(scope, { phase: "signal_sent", outcome: "succeeded",
        signal: diagnosticProcessSignal(detail.signal) });
    } else if (event === "child_exit") {
      this.options.hostDiagnostics?.recordProcessLifecycle(scope, { phase: "exit_confirmed", outcome: detail.stopping ? "succeeded" : "failed", exitCode: detail.exitCode ?? undefined, stderrBytes: detail.stderrBytes,
        signal: diagnosticProcessSignal(detail.signal) });
    } else if (event === "terminate_timeout") {
      this.options.hostDiagnostics?.recordProcessLifecycle(scope, { phase: "timeout", outcome: "outcome_unknown" });
    } else if (event === "interrupted") {
      this.options.hostDiagnostics?.recordProcessLifecycle(scope, { phase: "interrupted", outcome: "cancelled" });
    }
    this.options.onDiagnostic?.({
      sessionId,
      event,
      ...(generation ? { generationId: generation } : {}),
      ...detail,
    });
  }

  async start(
    sessionId: string,
    sessionOptions: OmpSessionOptions,
  ): Promise<void> {
    if (this.shuttingDown)
      throw new Error("OMP process manager is shutting down");
    if (this.sessions.has(sessionId))
      throw new Error(`OMP session already exists: ${sessionId}`);
    if (
      !sessionId ||
      !sessionOptions.cwd ||
      !sessionOptions.ompConfigDirectory ||
      !sessionOptions.sessionDirectory
    )
      throw new Error("OMP session identity and directories are required");
    const selection =
      sessionOptions.modelSelection &&
      ompModelSelectionSchema.parse(sessionOptions.modelSelection);
    const spawn =
      this.options.spawn ??
      ((bun: string, cli: string, opts: OmpSessionOptions) =>
        spawnOmpProcess(bun, cli, opts) as OmpChildProcess);
    const generation = randomUUID();
    const bindings = issueProcessTools(this.options, sessionId, generation, sessionOptions);
    const { scheduledToolBinding: binding, referenceBinding, figmaToolBinding, cuaToolBinding,
      projectRenameBinding, mcpCreateBinding, skillToolBinding, scopedCommandBinding, globalMemoryBinding } = bindings;
    let child: OmpChildProcess;
    let spawnOptions = sessionOptions;
    try {
      const projectMemory = await prepareProcessProjectMemory(this.options.memoryTools,
        { ...sessionOptions, memoryEnabled: bindings.memoryEnabled }, sessionId, generation);
      spawnOptions = await prepareMacosSeatbeltSandbox(sessionOptions, this.options.runtime, projectMemory);
      if (projectMemory && this.options.memoryTools?.needsRestart?.(sessionId, generation))
        throw new DOMException("Project memory authorization expired", "AbortError");
      child = spawn(
        this.options.runtime.bunPath,
        this.options.runtime.ompCliPath,
        { ...spawnOptions, ...bindings, projectMemory },
      );
    } catch (error) {
      this.revokeTools(sessionId, generation);
      if (!isDiagnosticCancellation(error)) this.options.hostDiagnostics?.recordRuntimeFailure({
        sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", generation),
      }, { boundary: "process", outcome: "failed", ...classifyDiagnosticFailure(error) });
      throw error;
    }
    this.daemons.track(child, error => this.diagnostic(sessionId, "interrupted", {
      generationId: generation, reason: "daemon_cleanup_failed", errorName: error.name, errorMessage: error.message,
    }));
    if (!child.stdin || !child.stdout || !child.stderr) {
      this.revokeTools(sessionId, generation);
      child.kill();
      this.options.hostDiagnostics?.recordRuntimeFailure({
        sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", generation),
      }, { boundary: "process", outcome: "failed", reasonCode: "unknown" });
      throw new Error("OMP process did not expose piped stdio");
    }
    const client = new OmpRpcClient(child.stdout, child.stdin, {
      onMetadata: this.options.hostDiagnostics ? metadata => {
        const commandId = metadata.commandId !== undefined ? diagnosticsRpcReference(metadata.commandId, generation) : undefined;
        const origin = metadata.originContext;
        const scope: DiagnosticsScope = {
          sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", generation),
          ...(commandId ? { commandId } : {}),
          ...(origin?.runId ? { runId: diagnosticsRunReference(origin.runId) } : {}),
          ...(origin?.hostOperationId ? { hostOperationId: diagnosticsOperationReference(origin.hostOperationId) } : {}),
          ...(metadata.inputSeq !== undefined ? { inputSeq: metadata.inputSeq } : {}),
        };
        this.options.hostDiagnostics!.recordRpc(scope, {
          command: metadata.command, phase: metadata.phase, outcome: metadata.outcome, correlation: metadata.correlation,
          ...(commandId ? { commandId } : {}),
          ...(origin?.queueId ? { queueId: diagnosticsReference("queue", origin.queueId) } : {}),
          ...(origin?.jobId ? { jobId: diagnosticsReference("job", origin.jobId, generation), scheduledRunId: diagnosticsReference("job", origin.jobId) } : {}),
          ...(metadata.durationMs !== undefined ? { durationMs: metadata.durationMs } : {}),
        });
        if (metadata.phase === "timeout" || metadata.phase === "transport_lost" || metadata.phase === "protocol_failed" || metadata.phase === "local_rejected") {
          this.options.hostDiagnostics!.recordRuntimeFailure(scope, {
            boundary: "transport", outcome: "failed", reasonCode: metadata.phase === "timeout" ? "timeout" : "unknown",
            ...(commandId ? { commandId } : {}),
          });
        }
      } : undefined,
      onObservation: this.options.onObservation
        ? observation => this.options.onObservation!({ ...observation, sessionId, processGeneration: generation })
        : undefined,
    });
    const record: Session = {
      sessionId,
      generation,
      scheduledRevoked: false,
      scheduledBound: Boolean(referenceBinding || binding || figmaToolBinding || cuaToolBinding || projectRenameBinding || mcpCreateBinding || skillToolBinding || scopedCommandBinding || globalMemoryBinding),
      child,
      client,
      listeners: new Set(),
      ready: false,
      stopping: false,
      interrupted: false,
      exited: false,
      uiRequests: new OmpUiRequests({
        sessionId, generation,
        send: response => client.sendExtensionUiResponse(response),
        available: () => record.ready && !record.stopping && !record.aborting && !record.interrupted,
        consumed: requestId => {
          for (const handler of record.listeners) handler({ sessionId, type: "runtime.ui-cancel", requestId });
        },
      }),
      stoppingChildren: new Set(),
      stderrBytes: 0,
      stderrTail: "",
    };
    this.sessions.set(sessionId, record);
    this.diagnostic(sessionId, "spawned", {
      pid: child.pid,
      ready: false,
      stopping: false,
      exited: false,
    });
    record.exit = new Promise((resolve) => {
      record.resolveExit = resolve;
    });
    let resolveReady!: (frame: OmpServerFrame) => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<OmpServerFrame>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    let sawReady = false;
    let startupStderr = "";
    const subagentMessageIdentity = new SubagentMessageIdentity();
    client.onFrame((frame, input) => {
      const bindOrigin = (event: BosagentRuntimeEvent): BosagentRuntimeEvent => ({
        ...event, origin: record.origin = ompRuntimeOrigin(generation, input),
      });
      if (frame.type === "ready" && !sawReady) {
        sawReady = true;
        resolveReady(frame);
        return;
      }
      if (frame.type === "session_info_update" && frame.source === "auto") {
        const current = () => !this.shuttingDown && this.sessions.get(sessionId) === record &&
          !record.stopping && !record.interrupted && !record.exited;
        if (sessionOptions.autoTitle && current() && typeof frame.title === "string" &&
            frame.title.length > 0 && frame.title.length <= 300)
          this.options.onAutomaticTitle?.(sessionId, frame.title, current);
        return;
      }
      if (record.uiRequests.observe(frame)) return;
      if (
        frame.type === "extension_ui_request" &&
        frame.method === "input" &&
        frame.secret === true
      ) {
        this.interrupt(
          sessionId,
          record,
          new Error(
            "OMP requested secret UI input; this credential path is unsupported",
          ),
          "unsupported_secret_input",
        );
        return;
      }
      if (
        frame.type === "extension_ui_request" &&
        frame.method === "open_url"
      ) {
        const url = typeof frame.url === "string" ? frame.url : "";
        if (!this.isAllowedOAuthUrl(url) || !this.options.openExternal) {
          this.interrupt(
            sessionId,
            record,
            new Error(
              "OMP requested an unsupported external authentication URL",
            ),
            "unsupported_oauth_url",
          );
          return;
        }
        void this.options.openExternal(url).catch((error) => {
          this.interrupt(
            sessionId,
            record,
            error instanceof Error
              ? error
              : new Error("could not open authentication URL"),
            "oauth_open_failed",
          );
        });
        return;
      }
      if (frame.type === "extension_ui_request") {
        if (
          record.aborting &&
          typeof frame.id === "string" &&
          ["confirm", "select", "input", "editor", "ask", "form"].includes(
            String(frame.method),
          )
        ) {
          void client
            .sendExtensionUiResponse({
              type: "extension_ui_response",
              id: frame.id,
              cancelled: true,
            })
            .catch(() => undefined);
          return;
        }
        if (frame.method === "cancel" && typeof frame.targetId === "string") {
          record.uiRequests.pending.delete(frame.targetId);
          void this.options.projectTools?.resolveApproval(sessionId, generation, frame.targetId, false).catch(() => undefined);
          void this.options.mcpTools?.resolveApproval(sessionId, generation, frame.targetId, false).catch(() => undefined);
          void this.options.skillTools?.resolveApproval(sessionId, generation, frame.targetId, false).catch(() => undefined);
          void this.options.scopedTools?.resolveApproval(sessionId, generation, frame.targetId, false).catch(() => undefined);
          void this.options.scheduledTools
            ?.resolveApproval(sessionId, generation, frame.targetId, false)
            .catch(() => undefined);
        } else if (
          (frame.method === "confirm" ||
            frame.method === "select" ||
            frame.method === "input" ||
            frame.method === "editor" ||
            frame.method === "ask" || frame.method === "form") &&
          typeof frame.id === "string"
        ) {
          const projectedUi = record.uiRequests.present(frame, projectOmpFrame(sessionId, frame));
          if (projectedUi?.type === "runtime.ui-request") {
            if (
              projectedUi.nativeSubagentId &&
              record.stoppingChildren.has(projectedUi.nativeSubagentId)
            ) {
              void client
                .sendExtensionUiResponse({
                  type: "extension_ui_response",
                  id: frame.id,
                  cancelled: true,
                })
                .catch(() => undefined);
              return;
            }
            const { hostTools, scheduledApproval } = observeHostApproval(sessionId, generation, projectedUi, {
              project: this.options.projectTools, mcp: this.options.mcpTools, skill: this.options.skillTools,
              scheduled: this.options.scheduledTools, scoped: this.options.scopedTools,
            });
            if (!record.uiRequests.register(frame, projectedUi, { scheduledApproval, hostTools })) return;
            for (const handler of record.listeners) handler(bindOrigin(projectedUi));
            return;
          }
        }
        const projectedCancel = projectOmpFrame(sessionId, frame);
        if (projectedCancel)
          for (const handler of record.listeners) handler(bindOrigin(projectedCancel));
        if (projectedCancel?.type === "runtime.status") return;
        if (frame.method !== "open_url" && typeof frame.id === "string") {
          void client
            .sendExtensionUiResponse({
              type: "extension_ui_response",
              id: frame.id,
              cancelled: true,
            })
            .catch(() => undefined);
        }
        return;
      }
      const scheduledJobId = input.source?.trigger === "rpc" && input.source.runId === record.scheduledPrompt?.runId
        ? record.scheduledPrompt?.jobId
        : undefined;
      const projected = projectScheduledOmpFrame(sessionId, frame, scheduledJobId);
      if (projected) {
        const event = bindOrigin(subagentMessageIdentity.tag(projected));
        for (const handler of record.listeners) handler(event);
      }
    });
    client.onceFailure((error) => {
      rejectReady(error);
      this.diagnostic(sessionId, "rpc_failure", {
        reason: "stdout_or_protocol",
        errorName: error.name,
        errorMessage: sanitizeDiagnostic(error.message),
        ready: record.ready,
        stopping: record.stopping,
        stderrBytes: record.stderrBytes,
        stderrTail: sanitizeDiagnostic(record.stderrTail, 8000),
      });
      this.interrupt(sessionId, record, error, "rpc_failure");
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      const text = String(chunk);
      captureDiagnosticStderr(record, sessionId, text, this.options.onDiagnosticStderr);
      if (!record.ready) startupStderr = (startupStderr + text).slice(-4096);
      for (const handler of record.listeners)
        handler({
          sessionId,
          type: "runtime.status",
          status: "diagnostic",
          message: "OMP wrote diagnostic output; details were withheld.",
        });
    });
    child.once("error", (error) => {
      this.diagnostic(sessionId, "child_error", {
        errorName: error.name,
        errorMessage: sanitizeDiagnostic(error.message),
        ready: record.ready,
        stopping: record.stopping,
        stderrBytes: record.stderrBytes,
        stderrTail: sanitizeDiagnostic(record.stderrTail, 8000),
      });
      this.interrupt(sessionId, record, error, "child_error");
      rejectReady(error);
    });
    child.once("exit", (code, signal) => {
      record.exited = true;
      this.options.onSessionExit?.(sessionId, generation, record.stopping);
      this.revokeTools(sessionId, generation);
      record.uiRequests.clear();
      this.diagnostic(sessionId, "child_exit", {
        generationId: record.generation,
        pid: child.pid,
        ready: record.ready,
        stopping: record.stopping,
        exited: true,
        exitCode: code,
        signal,
        stderrBytes: record.stderrBytes,
        stderrTail: sanitizeDiagnostic(record.stderrTail, 8000),
      });
      rejectReady(new Error("OMP process exited before startup completed"));
      this.interrupt(
        sessionId,
        record,
        new Error(`OMP process exited (${code ?? signal ?? "unknown"})`),
        "child_exit",
      );
      record.resolveExit?.();
      if (this.sessions.get(sessionId) === record)
        this.sessions.delete(sessionId);
    });
    try {
      const readyFrame = await this.withTimeout(
        ready,
        this.startupTimeout,
        "OMP RPC ready handshake timed out",
      );
      if (
        readyFrame.protocolVersion !== 1 ||
        !Array.isArray(readyFrame.supportedProtocolVersions) ||
        !readyFrame.supportedProtocolVersions.includes(2)
      )
        throw new Error("OMP RPC process does not support protocol v2");
      if (
        typeof readyFrame.maxFrameBytes !== "number" ||
        typeof readyFrame.maxReassembledFrameBytes !== "number"
      )
        throw new Error("OMP RPC ready frame omitted frame limits");
      client.setFrameLimits(
        readyFrame.maxFrameBytes,
        readyFrame.maxReassembledFrameBytes,
      );
      await client.negotiateProtocolV2(this.startupTimeout);
      client.enableProtocolV2(
        readyFrame.maxFrameBytes,
        readyFrame.maxReassembledFrameBytes,
      );
      const opened = await client.request<{ cancelled: boolean }>(
        { type: "open_session", sessionDir: sessionOptions.sessionDirectory, ...(sessionOptions.kind !== "chat" ? { bosagentPreserveCwd: true } : {}), ...selection },
        { timeoutMs: this.startupTimeout },
      );
      if (opened?.cancelled)
        throw new Error("OMP refused to open the requested session directory");
      if (selection) {
        // Open with the selected model even if history names a removed model,
        // then verify the exact selection and gateway before accepting prompts.
        const selected = await client.request<{ provider: string; id: string; baseUrl?: string }>(
          {
            type: "set_model",
            provider: selection.provider,
            modelId: selection.modelId,
          },
          { timeoutMs: this.startupTimeout },
        );
        if (
          selected?.provider !== selection.provider ||
          selected.id !== selection.modelId
        )
          throw new Error("OMP did not select the requested model");
        const gatewayUrl = sessionOptions.environment.BOSAGENT_MODEL_GATEWAY_URL;
        if (gatewayUrl && selected.baseUrl !== gatewayUrl)
          throw new Error("模型网关扩展未生效，会话已停止；请重新启动应用。");
      }
      if (binding || projectRenameBinding || mcpCreateBinding || skillToolBinding || scopedCommandBinding) {
        const state = await client.request<{
          dumpTools?: Array<{ name: string }>;
        }>({ type: "get_state" }, { timeoutMs: this.startupTimeout });
        for (const name of [binding && "create_scheduled_task", binding && "manage_scheduled_tasks", projectRenameBinding && "rename_project_folder", mcpCreateBinding && "create_mcp_server", skillToolBinding && "install_skill", skillToolBinding && "search_skills", scopedCommandBinding && "run_scoped_command"].filter(Boolean))
          if (!state.dumpTools?.some(tool => tool.name === name))
            throw new Error(`Required ${name} extension did not register its tool at startup`);
      }
      if (sessionOptions.kind !== "chat")
        await client.request(
          { type: "set_subagent_subscription", level: "events" },
          { timeoutMs: this.startupTimeout },
        );
      await client.request({ type: "set_ask_dialog", enabled: true }, { timeoutMs: this.startupTimeout });
      record.ready = true;
      const opId = `sandbox-${sessionId}`;
      const scope: DiagnosticsScope = { sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", generation), hostOperationId: opId };
      const profile = sessionOptions.permissionProfile;
      const requestedPolicy = sessionOptions.sandboxMode === "danger-full-access" ? "danger-full-access" : profile ?? "default";
      this.options.hostDiagnostics?.recordSandbox(scope, {
        hostOperationId: opId,
        requestedPolicy,
        actualCapability: sessionOptions.executionSandbox?.kind === "macos-seatbelt" ? "seatbelt" : "process_isolated",
        phase: "ready",
        outcome: "succeeded",
      });
      this.diagnostic(sessionId, "ready", {
        pid: child.pid,
        ready: true,
        stopping: false,
        exited: false,
        stderrBytes: record.stderrBytes,
        stderrTail: sanitizeDiagnostic(record.stderrTail, 8000),
      });
      for (const handler of record.listeners)
        handler({ sessionId, type: "runtime.status", status: "ready" });
    } catch (error) {
      record.stopping = true;
      if (!record.interrupted && !isDiagnosticCancellation(error)) this.options.hostDiagnostics?.recordRuntimeFailure({
        sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", generation),
      }, { boundary: "process", outcome: "failed", ...classifyDiagnosticFailure(error) });
      this.revokeTools(sessionId, generation);
      client.dispose();
      await this.terminate(record);
      if (/No models available\.|No default model selected\./.test(startupStderr)) {
        this.options.onStartupFailure?.({
          sessionId,
          error: error instanceof Error ? error : new Error(String(error)),
        });
        throw new Error(
          "OMP 没有可用模型。请先打开“模型连接”，保存供应商的 API Key，然后重新创建或连接会话。",
        );
      }
      this.options.onStartupFailure?.({
        sessionId,
        error: error instanceof Error ? error : new Error(String(error)),
      });
      throw error;
    }
  }

  async request<T = unknown>(
    sessionId: string,
    command: OmpRpcCommand,
    options: OmpRpcRequestOptions = {},
  ): Promise<T> {
    const session = this.sessions.get(sessionId);
    if (!session || !session.ready || session.stopping)
      throw new Error(`OMP session is not available: ${sessionId}`);
    if (
      command.type === "bosagent_stop_subagent" &&
      typeof command.subagentId === "string"
    ) {
      const id = command.subagentId;
      session.stoppingChildren.add(id);
      const response = session.client.request<T>(command, options);
      void response.catch(() => undefined);
      for (const [requestId, pending] of session.uiRequests.pending) {
        if (pending.nativeSubagentId !== id) continue;
        session.uiRequests.pending.delete(requestId);
        await session.client.sendExtensionUiResponse({
          type: "extension_ui_response",
          id: requestId,
          cancelled: true,
        });
        for (const handler of session.listeners)
          handler({ sessionId, type: "runtime.ui-cancel", requestId });
      }
      try {
        return await response;
      } catch (error) {
        session.stoppingChildren.delete(id);
        throw error;
      }
    }
    if (command.type === "abort") {
      if (session.abortOperation) return session.abortOperation as Promise<T>;
      session.aborting = true;
      this.revokeTools(sessionId, session.generation);
      session.scheduledRevoked = session.scheduledBound;
      const operation = (async () => {
        // Native abort waits for the agent loop. An extension UI promise is
        // independent of its abort signal, so release those waits as cancelled
        // while abort is in flight; never turn Stop into an approval.
        const response = session.client.request<T>(command, options);
        void response.catch(() => undefined);
        const ids = [...session.uiRequests.pending.keys()];
        session.uiRequests.clear();
        for (const id of ids)
          await session.client.sendExtensionUiResponse({
            type: "extension_ui_response",
            id,
            cancelled: true,
          });
        return await response;
      })();
      session.abortOperation = operation;
      try {
        return await operation;
      } finally {
        session.aborting = false;
        session.abortOperation = undefined;
      }
    }
    const { runId, jobId } = options.originContext ?? {};
    if (command.type === "prompt" && runId && jobId) session.scheduledPrompt = { runId, jobId };
    const result = await session.client.request<T>(command, options);
    if (command.type === "bosagent_computer_status") recordComputerTimings(result, sessionId, session.generation, this.options.hostDiagnostics);
    return result;
  }

  async respondUiRequest(
    sessionId: string,
    requestId: string,
    response: OmpExtensionUiResponse,
    otherText?: string,
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || !session.ready || session.stopping)
      throw new Error("OMP session is not available");
    if (session.aborting)
      throw new Error(
        "OMP UI request is no longer pending while the session aborts",
      );
    await session.uiRequests.respond(requestId, response, otherText);
  }

  subscribe(
    sessionId: string,
    handler: (event: BosagentRuntimeEvent) => void,
  ): () => void {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`OMP session is not available: ${sessionId}`);
    session.listeners.add(handler);
    return () => session.listeners.delete(handler);
  }

  needsScheduledRestart(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    return !!session && (session.scheduledRevoked || this.options.memoryTools?.needsRestart?.(sessionId, session.generation) === true);
  }

  async needsProjectMemoryRestart(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    return !!session && await this.options.memoryTools?.projectSourceChanged?.(sessionId, session.generation) === true;
  }

  async stop(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.stopping = true;
    session.uiRequests.clear();
    this.revokeTools(sessionId, session.generation);
    this.diagnostic(sessionId, "stop_requested", {
      generationId: session.generation,
      pid: session.child.pid,
      ready: session.ready,
      stopping: true,
      exited: session.exited,
      stderrBytes: session.stderrBytes,
      stderrTail: sanitizeDiagnostic(session.stderrTail, 8000),
    });
    // The caller has already requested cancellation. Signal the process now
    // instead of waiting for OMP's foreground abort handler, which may be
    // blocked behind a worker/tool operation.
    await this.terminate(session);
    session.client.dispose(new Error("OMP session stopped"));
    // A timed-out SIGKILL has not proved exit. Retain the slot until the exit
    // event so another process cannot exceed the manager's live-process cap.
    if (session.exited && this.sessions.get(sessionId) === session)
      this.sessions.delete(sessionId);
    this.diagnostic(sessionId, "stop_returned", {
      generationId: session.generation,
      pid: session.child.pid,
      ready: session.ready,
      stopping: session.stopping,
      exited: session.exited,
      stderrBytes: session.stderrBytes,
      stderrTail: sanitizeDiagnostic(session.stderrTail, 8000),
    });
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const results = await Promise.allSettled(
      [...this.sessions.values()].map(async (session) => {
        session.stopping = true;
        session.uiRequests.clear();
        for (const [sessionId, entry] of this.sessions)
          if (entry === session)
            this.revokeTools(sessionId, session.generation);
        if (session.ready)
          await session.client
            .request(
              { type: "abort" },
              { timeoutMs: Math.min(500, this.shutdownTimeout) },
            )
            .catch((error: unknown) => {
              const failure =
                error instanceof Error ? error : new Error(String(error));
              this.diagnostic(session.sessionId, "abort_failure", {
                generationId: session.generation,
                reason: "shutdown_abort_rpc",
                pid: session.child.pid,
                ready: session.ready,
                stopping: session.stopping,
                errorName: failure.name,
                errorMessage: sanitizeDiagnostic(failure.message),
                stderrBytes: session.stderrBytes,
                stderrTail: sanitizeDiagnostic(session.stderrTail, 8000),
              });
            });
        await this.terminate(session);
        session.client.dispose(new Error("OMP application shutting down"));
      }),
    );
    this.sessions.clear();
    try { await this.options.memoryTools?.close(); }
    finally { await this.daemons.drain(); }
    if (results.some(result => result.status === "rejected")) throw new Error("OMP process shutdown failed");
  }

  private async terminate(session: Session): Promise<void> {
    if (session.exited) return waitPrivateDaemon(session.child);
    session.termination ??= (async () => {
      const exited = session.exit ?? Promise.resolve();
      if (session.child.kill("SIGTERM"))
        this.diagnostic(session.sessionId, "signal_sent", { generationId: session.generation, signal: "SIGTERM" });
      const graceful = await this.withTimeout(
        exited.then(() => true),
        this.shutdownTimeout,
        "OMP termination timed out",
      ).catch(() => false);
      if (!graceful) {
        this.diagnostic(session.sessionId, "terminate_timeout", {
          generationId: session.generation,
          pid: session.child.pid,
          ready: session.ready,
          stopping: session.stopping,
          exited: session.exited,
          reason: "sigterm_timeout",
          stderrBytes: session.stderrBytes,
          stderrTail: sanitizeDiagnostic(session.stderrTail, 8000),
        });
        if (session.child.kill("SIGKILL"))
          this.diagnostic(session.sessionId, "signal_sent", { generationId: session.generation, signal: "SIGKILL" });
        await this.withTimeout(
          exited,
          this.shutdownTimeout,
          "OMP forced termination timed out",
        ).catch(() => undefined);
      }
    })();
    await session.termination;
    if (session.exited) await waitPrivateDaemon(session.child);
  }

  private interrupt(
    sessionId: string,
    session: Session,
    error: Error,
    reason = "unknown",
  ): void {
    if (session.stopping || session.interrupted) return;
    if (!isDiagnosticCancellation(error)) this.options.hostDiagnostics?.recordRuntimeFailure({
      sessionId: diagnosticsSessionReference(sessionId), processGeneration: diagnosticsReference("process", session.generation),
    }, { boundary: reason === "rpc_failure" ? "transport" : "process", outcome: "failed", ...classifyDiagnosticFailure(error) });
    session.interrupted = true;
    this.revokeTools(sessionId, session.generation);
    session.ready = false;
    const message = sanitizeDiagnostic(error.message);
    this.diagnostic(sessionId, "interrupted", {
      reason,
      pid: session.child.pid,
      ready: false,
      stopping: session.stopping,
      exited: session.exited,
      errorName: error.name,
      errorMessage: message,
      stderrBytes: session.stderrBytes,
      stderrTail: sanitizeDiagnostic(session.stderrTail, 8000),
    });
    for (const handler of session.listeners)
      handler(runtimeInterruption(sessionId, "process_failure", session.origin, message));
    session.uiRequests.clear();
    session.client.dispose(error);
    if (!session.exited) {
      session.stopping = true;
      void this.terminate(session).catch(() => undefined); // Cleanup failures are retained by daemons and diagnosed.
    }
  }

  private isAllowedOAuthUrl(value: string): boolean {
    try {
      const url = new URL(value);
      if (url.username || url.password) return false;
      if (url.protocol === "https:") return true;
      return (
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      );
    } catch {
      return false;
    }
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    message: string,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new Error(message)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
