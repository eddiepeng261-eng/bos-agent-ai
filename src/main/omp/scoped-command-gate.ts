import { isAbsolute } from "node:path";

export type ScopedCommandRequest = {
  toolCallId: string; command: string; cwd: string; writePaths: string[]; ports: number[];
};

/** A gate belongs to one Main-owned process generation and is discarded on revoke. */
export class ScopedCommandGate<T> {
  private readonly pending = new Map<string, { key: string; approvedUntil: number }>();
  private readonly seenCalls = new Set<string>();
  private readonly active = new Set<AbortController>();
  private closed = false;
  constructor(private readonly run: (request: ScopedCommandRequest, signal: AbortSignal) => Promise<T>,
    private readonly now: () => number = () => performance.now()) {}

  private key(request: ScopedCommandRequest): string {
    if (!request || typeof request.toolCallId !== "string" || !request.toolCallId || request.toolCallId.length > 200 ||
        typeof request.command !== "string" || !request.command || request.command.length > 100_000 ||
        typeof request.cwd !== "string" || request.cwd.length > 4096 || !isAbsolute(request.cwd) || /[\0\n\r]/u.test(request.cwd) ||
        !Array.isArray(request.writePaths) || request.writePaths.length > 32 ||
        request.writePaths.some(path => typeof path !== "string" || path.length > 4096 || !isAbsolute(path) || /[\0\n\r]/u.test(path)) ||
        !Array.isArray(request.ports) || request.ports.length > 32 ||
        request.ports.some(port => !Number.isInteger(port) || port < 1 || port > 65535))
      throw new Error("Invalid scoped command request");
    return JSON.stringify({ toolCallId: request.toolCallId, command: request.command, cwd: request.cwd,
      writePaths: request.writePaths, ports: request.ports });
  }

  observe(approvalId: string, request: ScopedCommandRequest): void {
    const key = this.key(request);
    for (const [id, pending] of this.pending)
      if (pending.approvedUntil && pending.approvedUntil <= this.now()) this.pending.delete(id);
    if (this.closed || !approvalId || this.pending.size >= 32 || this.pending.has(approvalId) || this.seenCalls.has(request.toolCallId))
      throw new Error("Scoped approval unavailable");
    this.seenCalls.add(request.toolCallId);
    this.pending.set(approvalId, { key, approvedUntil: 0 });
  }

  resolve(approvalId: string, approved: boolean): void {
    const pending = this.pending.get(approvalId);
    if (!pending || this.closed) return;
    if (approved) pending.approvedUntil = this.now() + 5 * 60_000;
    else this.pending.delete(approvalId);
  }

  async execute(request: ScopedCommandRequest, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const key = this.key(request);
    const entry = [...this.pending.entries()].find(([, value]) => value.approvedUntil > this.now() && value.key === key);
    if (this.closed || !entry) throw new Error("Scoped command not approved");
    this.pending.delete(entry[0]);
    const controller = new AbortController();
    this.active.add(controller);
    const cancel = () => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) controller.abort();
    try { return await this.run(JSON.parse(key) as ScopedCommandRequest, controller.signal); }
    finally { signal?.removeEventListener("abort", cancel); this.active.delete(controller); }
  }

  revoke(): void {
    this.closed = true;
    this.pending.clear();
    for (const controller of this.active) controller.abort();
  }
}
