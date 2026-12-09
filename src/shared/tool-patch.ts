import { z } from "zod";

/** Unified diff text stored on a tool card; larger payloads are truncated. */
export const UNIFIED_PATCH_LIMIT = 32 * 1024;

export const toolPatchSchema = z.object({
  path: z.string().min(1).max(4096),
  kind: z.enum(["edit", "write", "delete"]),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  unified: z.string(),
  truncated: z.boolean(),
});
export type ToolPatch = z.infer<typeof toolPatchSchema>;

type EditReplacement = { oldText: string; newText: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function parseArgs(raw: unknown): Record<string, unknown> | undefined {
  if (isRecord(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isReplacement(value: unknown): value is EditReplacement {
  return (
    isRecord(value) &&
    typeof value.oldText === "string" &&
    typeof value.newText === "string"
  );
}

/** Mirror Pi's edit argument coercion without importing the SDK. */
export function normalizeEditReplacements(
  args: Record<string, unknown>,
): EditReplacement[] | undefined {
  let edits = args.edits;
  if (typeof edits === "string") {
    try {
      edits = JSON.parse(edits) as unknown;
    } catch {
      edits = undefined;
    }
  }
  const list: EditReplacement[] = [];
  if (Array.isArray(edits)) {
    for (const item of edits) if (isReplacement(item)) list.push(item);
  } else if (isReplacement(edits)) list.push(edits);
  if (isReplacement(args))
    list.push({ oldText: args.oldText, newText: args.newText });
  return list.length ? list : undefined;
}

/**
 * Show a cwd-relative posix path. Absolute paths outside cwd, `..`, and empty
 * segments are rejected so the renderer never treats them as a safe patch.
 */
export function displayToolPath(
  path: string,
  cwd?: string | null,
): string | undefined {
  const trimmed = path.trim();
  if (!trimmed || trimmed.includes("\0")) return undefined;
  const posix = trimmed.replaceAll("\\", "/");
  if (posix.startsWith("file:")) return undefined;
  const isAbsolute = posix.startsWith("/") || /^[A-Za-z]:\//.test(posix);
  let relative = posix;
  if (cwd?.trim()) {
    const root = cwd.trim().replaceAll("\\", "/").replace(/\/+$/, "");
    if (posix === root) relative = ".";
    else if (posix.startsWith(`${root}/`)) relative = posix.slice(root.length + 1);
    else if (isAbsolute) return undefined;
  } else if (isAbsolute) return undefined;
  if (!relative) return undefined;
  if (relative === ".") return ".";
  const parts = relative.split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".."))
    return undefined;
  return relative;
}

function lineCount(text: string): number {
  if (!text) return 0;
  const parts = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  return text.endsWith("\n") ? Math.max(0, parts.length - 1) : parts.length;
}

function prefixedLines(text: string, prefix: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const endsWithNl = normalized.endsWith("\n");
  const body = endsWithNl ? normalized.slice(0, -1) : normalized;
  const lines = body.split("\n");
  return lines.map((line) => `${prefix}${line}`);
}

function capUnified(text: string): { unified: string; truncated: boolean } {
  if (text.length <= UNIFIED_PATCH_LIMIT)
    return { unified: text, truncated: false };
  return {
    unified: `${text.slice(0, UNIFIED_PATCH_LIMIT)}\n[diff 过长，已截断显示]`,
    truncated: true,
  };
}

function hunkHeader(path: string, kind: ToolPatch["kind"]): string {
  if (kind === "write") return `--- /dev/null\n+++ b/${path}`;
  if (kind === "delete") return `--- a/${path}\n+++ /dev/null`;
  return `--- a/${path}\n+++ b/${path}`;
}

type DiffLine = { kind: " " | "-" | "+"; text: string };

/**
 * Line-level diff between two full file bodies.
 *
 * `filePatchFromContents` treats its arguments as whole-file replacements, which
 * is right for `write`/`delete` but overcounts badly for `edit`: passing full
 * old/new bodies makes every unchanged line look deleted and re-added, so a
 * one-line tweak in a 500-line file reports +500 −500. Workspace and turn
 * scopes compare whole files, so they must come through here instead.
 */
function diffLines(oldText: string, newText: string): DiffLine[] {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  // Trim the common prefix/suffix first so the quadratic table below only
  // spans the genuinely changed region (the usual small case).
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  )
    prefix += 1;
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  )
    suffix += 1;
  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
  const newMiddle = newLines.slice(prefix, newLines.length - suffix);

  const lines: DiffLine[] = [];
  for (let i = 0; i < prefix; i += 1)
    lines.push({ kind: " ", text: oldLines[i]! });
  lines.push(...lcsDiff(oldMiddle, newMiddle));
  for (let i = oldLines.length - suffix; i < oldLines.length; i += 1)
    lines.push({ kind: " ", text: oldLines[i]! });
  return lines;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const body = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return body.split("\n");
}

/** Standard LCS edit script; `old`/`new` are already prefix/suffix trimmed. */
function lcsDiff(oldLines: string[], newLines: string[]): DiffLine[] {
  const rows = oldLines.length;
  const cols = newLines.length;
  if (!rows && !cols) return [];
  if (!rows) return newLines.map((text) => ({ kind: "+" as const, text }));
  if (!cols) return oldLines.map((text) => ({ kind: "-" as const, text }));
  // Bound the quadratic table for large, unrelated text files.
  if (rows * cols > 1_000_000) return [
    ...oldLines.map((text) => ({ kind: "-" as const, text })),
    ...newLines.map((text) => ({ kind: "+" as const, text })),
  ];

  // table[i][j] = LCS length of oldLines[i..] and newLines[j..]
  const table: number[][] = Array.from({ length: rows + 1 }, () =>
    new Array<number>(cols + 1).fill(0),
  );
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i]![j] =
        oldLines[i] === newLines[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (oldLines[i] === newLines[j]) {
      lines.push({ kind: " ", text: oldLines[i]! });
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      lines.push({ kind: "-", text: oldLines[i]! });
      i += 1;
    } else {
      lines.push({ kind: "+", text: newLines[j]! });
      j += 1;
    }
  }
  while (i < rows) {
    lines.push({ kind: "-", text: oldLines[i]! });
    i += 1;
  }
  while (j < cols) {
    lines.push({ kind: "+", text: newLines[j]! });
    j += 1;
  }
  return lines;
}

/** Render diff lines as a unified body, collapsing runs of unchanged context. */
function renderDiffLines(path: string, kind: ToolPatch["kind"], lines: DiffLine[]): string {
  const context = 3;
  const keep = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind === " ") return;
    for (let k = index - context; k <= index + context; k += 1)
      if (k >= 0 && k < lines.length) keep.add(k);
  });
  const body: string[] = [hunkHeader(path, kind)];
  let index = 0;
  while (index < lines.length) {
    if (!keep.has(index)) {
      index += 1;
      continue;
    }
    // Emit a hunk header: recompute the 1-based start lines reached so far.
    let oldLine = 1;
    let newLine = 1;
    for (let k = 0; k < index; k += 1) {
      if (lines[k]!.kind !== "+") oldLine += 1;
      if (lines[k]!.kind !== "-") newLine += 1;
    }
    const hunkLines: DiffLine[] = [];
    while (index < lines.length && keep.has(index)) {
      hunkLines.push(lines[index]!);
      index += 1;
    }
    const oldCount = hunkLines.filter((line) => line.kind !== "+").length;
    const newCount = hunkLines.filter((line) => line.kind !== "-").length;
    body.push(`@@ -${oldLine},${oldCount} +${newLine},${newCount} @@`);
    for (const line of hunkLines) body.push(`${line.kind}${line.text}`);
  }
  return body.join("\n");
}

/**
 * Diff two full file bodies and report the real changed-line stats.
 * Use this for `edit`-style comparisons; `filePatchFromContents` is only
 * correct when one side is genuinely empty (`write`/`delete`).
 */
export function editedFilePatch(
  path: string,
  oldText: string,
  newText: string,
): ToolPatch | undefined {
  if (oldText === newText) return undefined;
  const lines = diffLines(oldText, newText);
  const additions = lines.filter((line) => line.kind === "+").length;
  const deletions = lines.filter((line) => line.kind === "-").length;
  if (!additions && !deletions) return undefined;
  const { unified, truncated } = capUnified(
    renderDiffLines(path, "edit", lines),
  );
  return { path, kind: "edit", additions, deletions, unified, truncated };
}

export function filePatchFromContents(
  path: string,
  kind: ToolPatch["kind"],
  oldText: string,
  newText: string,
): ToolPatch | undefined {
  if (oldText === newText && kind === "edit") return undefined;
  const deletions = lineCount(oldText);
  const additions = lineCount(newText);
  const lines = [
    hunkHeader(path, kind),
    "@@",
    ...prefixedLines(oldText, "-"),
    ...prefixedLines(newText, "+"),
  ];
  const { unified, truncated } = capUnified(lines.join("\n"));
  return { path, kind, additions, deletions, unified, truncated };
}

export function projectToolPatch(input: {
  name: string;
  args: unknown;
  cwd?: string | null;
}): ToolPatch | undefined {
  const args = parseArgs(input.args);
  if (!args) return undefined;
  const path = displayToolPath(
    typeof args.path === "string" ? args.path : "",
    input.cwd,
  );
  if (!path) return undefined;
  if (input.name === "write") {
    if (typeof args.content !== "string") return undefined;
    return filePatchFromContents(path, "write", "", args.content);
  }
  if (input.name !== "edit") return undefined;
  const replacements = normalizeEditReplacements(args);
  if (!replacements) return undefined;
  let additions = 0;
  let deletions = 0;
  const hunks: string[] = [hunkHeader(path, "edit")];
  let anyChange = false;
  for (const edit of replacements) {
    if (edit.oldText === edit.newText) continue;
    anyChange = true;
    additions += lineCount(edit.newText);
    deletions += lineCount(edit.oldText);
    hunks.push("@@");
    hunks.push(...prefixedLines(edit.oldText, "-"));
    hunks.push(...prefixedLines(edit.newText, "+"));
  }
  if (!anyChange) return undefined;
  const { unified, truncated } = capUnified(hunks.join("\n"));
  return {
    path,
    kind: "edit",
    additions,
    deletions,
    unified,
    truncated,
  };
}

export function formatPatchSummary(patch: ToolPatch): string {
  const stats = `+${patch.additions} −${patch.deletions}`;
  return `${patch.path} · ${stats}${patch.truncated ? " · 已截断" : ""}`;
}
