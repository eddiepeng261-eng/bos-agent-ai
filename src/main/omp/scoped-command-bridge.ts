import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { lstat, mkdir, realpath, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { ScopedCommandGate, type ScopedCommandRequest } from "./scoped-command-gate";
import { runScopedCommand } from "./scoped-command";
import { writeScopedFile } from "./scoped-file";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import { diagnosticsReference, diagnosticsSessionReference, diagnosticsToolReference } from "../diagnostics/omp-adapter";

type FileGrant = { callId: string; path: string; hash: string; bytes: number; approvedUntil: number;
  ancestor: string; parentDev: bigint; parentIno: bigint; target?: { dev: bigint; ino: bigint; size: bigint; mtime: bigint; ctime: bigint } };

function contains(root: string, target: string): boolean {
  // APFS may be case- and normalization-insensitive even when realpath keeps
  // the spelling supplied by the caller. Conservative folding may reject a
  // grant on a case-sensitive volume, but never treats an alias as separate.
  const path = relative(root.normalize("NFD").toLowerCase(), target.normalize("NFD").toLowerCase());
  return !path || (path !== ".." && !path.startsWith("../") && !isAbsolute(path));
}

type Capability = { sessionId: string; generation: string; tempRoot: string;
  approvalCalls: Map<string, { callId: string; approvedUntil: number }>;
  files: Map<string, FileGrant>; fileWorkers: Set<AbortController>;
  observing: Set<string>; cancelledObservations: Set<string>;
  gate: ScopedCommandGate<Awaited<ReturnType<typeof runScopedCommand>>> };

/** Per-process capability; only the Main approval responder can grant a call. */
export class ScopedCommandBridge {
  private server: Server | null = null;
  private url = "";
  private readonly capabilities = new Map<string, Capability>();
  private readonly workers = new Set<Promise<unknown>>();
  private readonly activeFiles = new Set<string>();
  constructor(private readonly workerRoot: string, private readonly diagnostics?: Pick<HostDiagnosticsAdapter, "recordApproval">,
    private readonly cleanupRoot = false) {}

  private executed(cap: Capability, approvalId: string, callId: string, success: boolean): void {
    try { this.diagnostics?.recordApproval({ sessionId: diagnosticsSessionReference(cap.sessionId),
      processGeneration: diagnosticsReference("process", cap.generation) }, {
      approvalId: diagnosticsReference("approval", approvalId, cap.generation),
      toolCallId: diagnosticsToolReference(callId, cap.generation), decision: "approved",
      phase: success ? "executed" : "failed", outcome: success ? "succeeded" : "failed",
    }); } catch { /* Diagnostics must not affect execution. */ }
  }

  async start(): Promise<void> {
    if (this.server) return;
    if (!isAbsolute(this.workerRoot)) throw new Error("Invalid scoped worker root");
    await mkdir(this.workerRoot, { recursive: true, mode: 0o700 });
    const server = createServer((request, response) => { void this.handle(request, response); });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Scoped command bridge unavailable");
    this.server = server; this.url = `http://127.0.0.1:${address.port}`; server.unref();
  }

  issue(sessionId: string, generation: string, profile: string, fullAccess?: boolean, scope?: { cwd: string; writeRoots: string[] }) {
    this.revoke(sessionId);
    if (!this.server || process.platform !== "darwin" || profile !== "default" || fullAccess || !scope) return null;
    let tempRoot: string;
    try {
      tempRoot = realpathSync(this.workerRoot);
    } catch { return null; }
    const token = randomBytes(32).toString("hex");
    const approvalCalls = new Map<string, { callId: string; approvedUntil: number }>();
    const gate = new ScopedCommandGate(async (request, signal) => {
      const approvalId = [...approvalCalls].find(([, entry]) => entry.callId === request.toolCallId)?.[0];
      for (const [id, entry] of approvalCalls) if (entry.callId === request.toolCallId) approvalCalls.delete(id);
      try {
        signal.throwIfAborted();
        const worker = runScopedCommand({ ...request, tempRoot, signal });
        this.workers.add(worker);
        let result: Awaited<typeof worker>;
        try { result = await worker; } finally { this.workers.delete(worker); }
        if (approvalId) this.executed(capability, approvalId, request.toolCallId, result.exitCode === 0);
        return result;
      } catch (error) {
        if (approvalId) this.executed(capability, approvalId, request.toolCallId, false);
        throw error;
      }
    });
    const capability: Capability = { sessionId, generation, tempRoot, gate, approvalCalls,
      files: new Map(), fileWorkers: new Set(), observing: new Set(), cancelledObservations: new Set() };
    this.capabilities.set(token, capability);
    return { url: this.url, token };
  }

  private capability(sessionId: string, generation: string) {
    return [...this.capabilities.values()].find(cap => cap.sessionId === sessionId && cap.generation === generation);
  }

  async observeApproval(sessionId: string, generation: string, event: {
    requestId: string; toolCallId: string; toolName: string; params: unknown; nativeSubagentId?: string;
  }): Promise<void> {
    const cap = this.capability(sessionId, generation);
    if (!cap || !["run_scoped_command", "scoped_file_write"].includes(event.toolName) || event.nativeSubagentId ||
        !event.params || typeof event.params !== "object") throw new Error("Scoped approval unavailable");
    if (cap.observing.size >= 32 || cap.observing.has(event.requestId)) throw new Error("Scoped approval already pending");
    for (const [id, entry] of cap.approvalCalls)
      if (entry.approvedUntil && entry.approvedUntil <= performance.now()) {
        cap.approvalCalls.delete(id);
      }
    cap.observing.add(event.requestId);
    try {
    if (event.toolName === "scoped_file_write") {
      for (const [id, file] of cap.files) if (file.approvedUntil && file.approvedUntil <= performance.now()) cap.files.delete(id);
      const params = event.params as { path?: unknown; hash?: unknown; bytes?: unknown };
      if (typeof params.path !== "string" || params.path.length > 4096 || !isAbsolute(params.path) || /[\0\n\r]/u.test(params.path) || typeof params.hash !== "string" ||
          !/^[a-f0-9]{64}$/.test(params.hash) || typeof params.bytes !== "number" ||
          !Number.isInteger(params.bytes) || params.bytes < 0 || params.bytes > 4_000_000 || cap.files.size >= 32 ||
          cap.files.has(event.requestId) || [...cap.files.values()].some(file => file.callId === event.toolCallId))
        throw new Error("Invalid scoped file request");
      if (resolve(params.path) !== params.path) throw new Error("Invalid scoped file path");
      const parent = dirname(params.path);
      let ancestor = parent;
      let parentInfo;
      for (;;) {
        try { parentInfo = await lstat(ancestor, { bigint: true }); break; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(ancestor) === ancestor) throw error;
          ancestor = dirname(ancestor);
        }
      }
      if (!parentInfo.isDirectory() || await realpath(ancestor) !== ancestor) throw new Error("Scoped file parent unavailable");
      if (contains(cap.tempRoot, params.path)) throw new Error("Scoped worker directory is private");
      const existing = await lstat(params.path, { bigint: true }).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      });
      if (existing && !existing.isFile()) throw new Error("Scoped file target unavailable");
      if (this.capability(sessionId, generation) !== cap || cap.cancelledObservations.has(event.requestId) || cap.files.size >= 32)
        throw new Error("Scoped approval expired");
      cap.files.set(event.requestId, { callId: event.toolCallId, path: params.path, hash: params.hash, bytes: params.bytes,
        approvedUntil: 0, ancestor, parentDev: parentInfo.dev, parentIno: parentInfo.ino,
        ...(existing ? { target: { dev: existing.dev, ino: existing.ino, size: existing.size,
          mtime: existing.mtimeNs, ctime: existing.ctimeNs } } : {}) });
      return;
    }
    const params = event.params as Omit<ScopedCommandRequest, "toolCallId">;
    if (typeof params.command !== "string" || params.command.length > 100_000 ||
        !Array.isArray(params.writePaths) || params.writePaths.length > 32 || !Array.isArray(params.ports) || params.ports.length > 32 ||
        params.writePaths.some(path => typeof path !== "string" || path.length > 4096))
      throw new Error("Invalid scoped command request");
    if (this.capability(sessionId, generation) !== cap || cap.cancelledObservations.has(event.requestId)) throw new Error("Scoped approval expired");
    cap.gate.observe(event.requestId, { ...params, toolCallId: event.toolCallId });
    cap.approvalCalls.set(event.requestId, { callId: event.toolCallId, approvedUntil: 0 });
    } finally { cap.observing.delete(event.requestId); cap.cancelledObservations.delete(event.requestId); }
  }

  async resolveApproval(sessionId: string, generation: string, requestId: string, approved: boolean): Promise<void> {
    const cap = this.capability(sessionId, generation);
    if (cap && !approved && cap.observing.has(requestId)) cap.cancelledObservations.add(requestId);
    const file = cap?.files.get(requestId);
    if (file) { if (approved) file.approvedUntil = performance.now() + 5 * 60_000; else cap!.files.delete(requestId); return; }
    cap?.gate.resolve(requestId, approved);
    const entry = cap?.approvalCalls.get(requestId);
    if (entry && approved) entry.approvedUntil = performance.now() + 5 * 60_000;
    if (cap && !approved) {
      cap.approvalCalls.delete(requestId);
    }
  }

  revoke(sessionId: string, generation?: string): void {
    for (const [token, cap] of this.capabilities)
      if (cap.sessionId === sessionId && (!generation || cap.generation === generation)) {
        this.capabilities.delete(token); cap.approvalCalls.clear(); cap.files.clear();
        cap.gate.revoke(); for (const worker of cap.fileWorkers) worker.abort();
      }
  }

  async close(): Promise<void> {
    for (const cap of this.capabilities.values()) { cap.gate.revoke(); for (const worker of cap.fileWorkers) worker.abort(); }
    this.capabilities.clear();
    const server = this.server; this.server = null;
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
    await Promise.allSettled([...this.workers]);
    if (this.cleanupRoot) await rm(this.workerRoot, { recursive: true, force: true });
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reply = (status: number, body: unknown) => {
      if (!response.destroyed) response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    };
    const token = request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const cap = token ? this.capabilities.get(token) : undefined;
    if (!cap || request.headers.origin !== undefined || request.headers.host !== new URL(this.url).host ||
        request.method !== "POST" || !["/execute", "/write"].includes(request.url ?? "")) { request.resume(); reply(403, { error: "permission_denied" }); return; }
    const abort = new AbortController();
    response.once("close", () => { if (!response.writableFinished) abort.abort(); });
    let fileExecution: { approvalId: string; callId: string } | undefined;
    let lockedFile: string | undefined;
    try {
      const chunks: Buffer[] = []; let size = 0;
      request.setTimeout(10_000, () => request.destroy());
      for await (const chunk of request) {
        size += chunk.length;
        if (size > (request.url === "/write" ? 24_100_000 : 1_500_000)) { reply(413, { error: "invalid_request" }); return; }
        chunks.push(Buffer.from(chunk));
      }
      request.setTimeout(0);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ScopedCommandRequest & { path?: string; content?: string };
      if (request.url === "/write") {
        if (!token || this.capabilities.get(token) !== cap || typeof body.content !== "string" || typeof body.path !== "string") throw new Error("permission_denied");
        const hash = createHash("sha256").update(body.content).digest("hex"), bytes = Buffer.byteLength(body.content);
        const entry = [...cap.files.entries()].find(([, file]) => file.approvedUntil > performance.now() && file.callId === body.toolCallId && file.path === body.path && file.hash === hash && file.bytes === bytes);
        if (!entry) throw new Error("permission_denied");
        cap.files.delete(entry[0]);
        fileExecution = { approvalId: entry[0], callId: entry[1].callId };
        if (this.activeFiles.has(entry[1].path)) throw new Error("Scoped file write already running");
        lockedFile = entry[1].path; this.activeFiles.add(lockedFile);
        const grant = entry[1], parent = dirname(grant.path), info = await stat(grant.ancestor, { bigint: true });
        if (!info.isDirectory() || info.dev !== grant.parentDev || info.ino !== grant.parentIno ||
            await realpath(grant.ancestor) !== grant.ancestor) throw new Error("Scoped file parent changed");
        let currentParent = grant.ancestor, currentInfo = info;
        const missing = relative(grant.ancestor, parent);
        for (const segment of missing ? missing.split(sep) : []) {
          if (this.capabilities.get(token) !== cap || abort.signal.aborted) throw new Error("Scoped approval expired");
          currentParent = resolve(currentParent, segment);
          await mkdir(currentParent);
          currentInfo = await lstat(currentParent, { bigint: true });
          if (!currentInfo.isDirectory() || await realpath(currentParent) !== currentParent) throw new Error("Scoped file parent changed");
        }
        const finalParent = await stat(parent, { bigint: true });
        const current = await lstat(grant.path, { bigint: true }).catch(error => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw error;
        });
        if (this.capabilities.get(token) !== cap || abort.signal.aborted || !finalParent.isDirectory() || finalParent.dev !== currentInfo.dev || finalParent.ino !== currentInfo.ino ||
            await realpath(parent) !== parent ||
            (grant.target ? !current?.isFile() || current.dev !== grant.target.dev || current.ino !== grant.target.ino ||
              current.size !== grant.target.size || current.mtimeNs !== grant.target.mtime || current.ctimeNs !== grant.target.ctime : current !== undefined))
          throw new Error("Scoped file target changed");
        const controller = new AbortController(); cap.fileWorkers.add(controller);
        const cancel = () => controller.abort(); abort.signal.addEventListener("abort", cancel, { once: true });
        if (abort.signal.aborted || this.capabilities.get(token) !== cap) controller.abort();
        const worker = writeScopedFile({ path: grant.path, content: body.content, signal: controller.signal });
        this.workers.add(worker);
        try { await worker; }
        finally { this.workers.delete(worker); abort.signal.removeEventListener("abort", cancel); cap.fileWorkers.delete(controller); }
        this.executed(cap, fileExecution.approvalId, fileExecution.callId, true); fileExecution = undefined;
        reply(200, { written: true }); return;
      }
      if (!token || this.capabilities.get(token) !== cap) throw new Error("permission_denied");
      const result = await cap.gate.execute(body, abort.signal);
      reply(200, result);
    } catch {
      if (fileExecution) this.executed(cap, fileExecution.approvalId, fileExecution.callId, false);
      reply(400, { error: "execution_failed_or_unavailable" });
    } finally { if (lockedFile) this.activeFiles.delete(lockedFile); }
  }
}
