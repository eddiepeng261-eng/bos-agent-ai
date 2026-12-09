/** Build the compact display summary independently of the full tool details. */
export function sdkToolSummary(
  name: string | undefined,
  args: string | undefined,
): string | undefined {
  const tool = name?.toLowerCase();
  if (
    !tool ||
    !["read", "glob", "grep", "write", "edit"].includes(tool) ||
    !args
  )
    return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    // Runtime args may have been truncated upstream; never fall back to raw text.
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return undefined;
  const fields = parsed as Record<string, unknown>;
  const display = (key: string): string | undefined => {
    const value = fields[key];
    if (typeof value !== "string") return undefined;
    return value.replace(/[\s\p{Cc}]+/gu, " ").trim() || undefined;
  };
  const parts: string[] = [];
  const path = display("path") ?? display("file_path");
  if (path) parts.push(`path: ${path}`);
  if (tool === "glob" || tool === "grep") {
    const pattern = display("pattern") ?? display("query");
    const include = display("include");
    if (pattern) parts.push(`pattern: ${pattern}`);
    if (include) parts.push(`include: ${include}`);
  }
  const summary = parts.join(" \u00b7 ");
  if (!summary) return undefined;
  if (summary.length <= 2000) return summary;
  // Include the ellipsis in the wire limit and never split a UTF-16 pair.
  let end = 1999;
  if (/[\uD800-\uDBFF]/.test(summary[end - 1]!)) end--;
  return summary.slice(0, end) + "\u2026";
}
