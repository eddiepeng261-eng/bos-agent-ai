import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import type { ToolCard } from "../../shared/agent";

/** Match the fallback to one in-flight write; never trust a hash without bytes. */
export function scopedFileReviewTool(tool: ToolCard, tools: readonly ToolCard[], cwd?: string): ToolCard | null {
  try {
    const target: unknown = JSON.parse(tool.args);
    if (!target || typeof target !== "object" || Array.isArray(target)) return null;
    const { path, hash, bytes } = target as Record<string, unknown>;
    if (typeof path !== "string" || !isAbsolute(path) || typeof hash !== "string" ||
        typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 0 || bytes > 24_000) return null;
    const matches = tools.filter(candidate => {
      if (candidate.name !== "write" || candidate.status !== "running") return false;
      try {
        const args = JSON.parse(candidate.args);
        if (typeof args.path !== "string" || typeof args.content !== "string" ||
            (!isAbsolute(args.path) && !cwd)) return false;
        return resolve(cwd ?? "/", args.path) === path && Buffer.byteLength(args.content) === bytes &&
          createHash("sha256").update(args.content).digest("hex") === hash;
      } catch { return false; }
    });
    if (matches.length !== 1) return null;
    const content: string = JSON.parse(matches[0]!.args).content;
    return { ...tool, args: JSON.stringify({ path, hash, bytes, content }) };
  } catch { return null; }
}
