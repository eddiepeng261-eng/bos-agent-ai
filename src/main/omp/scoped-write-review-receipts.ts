import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { ToolCard } from "../../shared/agent";
import { scopedFileReviewTool } from "./scoped-file-review";

type Identity = { sessionId: string; runId: string; generation: number; processGeneration: string; userContext: string };
type Receipt = { identity: Identity; callId: string; path: string; hash: string; bytes: number; expires: number };

/** A receipt is an in-memory, single-use fact about one reviewed native write. */
export class ScopedWriteReviewReceipts {
  private readonly receipts = new Map<string, Receipt>();

  clearSession(sessionId: string): void {
    for (const [key, receipt] of this.receipts) if (receipt.identity.sessionId === sessionId) this.receipts.delete(key);
  }

  clearCall(sessionId: string, callId: string): void {
    this.receipts.delete(`${sessionId}/${callId}`);
  }

  record(identity: Identity, tool: ToolCard, cwd: string): void {
    try {
      const args = JSON.parse(tool.args);
      if (tool.name !== "write" || typeof args.path !== "string" || typeof args.content !== "string" || !identity.processGeneration) return;
      const bytes = Buffer.byteLength(args.content);
      if (bytes > 24_000) return;
      const receipt: Receipt = { identity, callId: tool.id, path: resolve(cwd, args.path), bytes,
        hash: createHash("sha256").update(args.content).digest("hex"), expires: Date.now() + 300_000 };
      if (this.receipts.size >= 128) this.receipts.delete(this.receipts.keys().next().value!);
      this.receipts.set(`${identity.sessionId}/${tool.id}`, receipt);
    } catch { /* Invalid input cannot create a receipt. */ }
  }

  consume(identity: Identity, fallback: ToolCard, tools: readonly ToolCard[], cwd: string): string | null {
    const matched = scopedFileReviewTool(fallback, tools, cwd);
    if (!matched) return null;
    try {
      const args = JSON.parse(matched.args);
      const matches = tools.filter(tool => tool.name === "write" && tool.status === "running" && (() => {
        try { const value = JSON.parse(tool.args); return resolve(cwd, value.path) === args.path && value.content === args.content; }
        catch { return false; }
      })());
      if (matches.length !== 1) return null;
      const key = `${identity.sessionId}/${matches[0]!.id}`;
      const receipt = this.receipts.get(key);
      if (!receipt || receipt.expires < Date.now() || JSON.stringify(receipt.identity) !== JSON.stringify(identity) ||
          receipt.path !== args.path || receipt.hash !== args.hash || receipt.bytes !== args.bytes) return null;
      this.receipts.delete(key);
      return receipt.callId;
    } catch { return null; }
  }
}
