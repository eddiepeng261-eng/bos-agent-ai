/** How many result lines stay visible after a tool row is opened. */
const PREVIEW_LINES = 8;
/** A single preview line stays on one visual row. */
const PREVIEW_LINE_CHARS = 160;
/** Matches the existing display cap for a folded tool result. */
const OUTPUT_DISPLAY_LIMIT = 30_000;

const MATCH_LINE = /^\*[0-9]+[:|]/;
const TRUNCATION =
  /Showing files \d+-\d+ of |Searched only the first \d+MB|Skipped \d+ unreadable large file/;

export type ToolResultChip =
  | { kind: "matches" | "files"; count: number }
  | { kind: "truncated" };

function searchMatchCount(output: string): number | null {
  let count = 0;
  for (const line of output.split("\n")) {
    if (MATCH_LINE.test(line)) count += 1;
  }
  if (count > 0) return count;
  if (/^No matches found\b/m.test(output)) return 0;
  return null;
}

function listFileCount(output: string): number | null {
  if (/^No files found matching pattern/m.test(output)) return 0;
  let count = 0;
  for (const line of output.split("\n")) {
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    if (text.startsWith("Skipped ") || text.startsWith("Showing ")) continue;
    count += 1;
  }
  return count > 0 ? count : null;
}

/** Outcome badges for a collapsed tool row, read from the result text. */
export function toolResultChips(
  action: string,
  output: string,
  extraTruncated = false,
): ToolResultChip[] {
  const chips: ToolResultChip[] = [];
  if (action === "search") {
    const matches = searchMatchCount(output);
    if (matches !== null) chips.push({ kind: "matches", count: matches });
  } else if (action === "list") {
    const files = listFileCount(output);
    if (files !== null) chips.push({ kind: "files", count: files });
  }
  if (extraTruncated || TRUNCATION.test(output))
    chips.push({ kind: "truncated" });
  return chips;
}

/** A short opened-row preview. The remainder stays behind the output disclosure. */
export function toolOutputPreview(output: string): {
  preview: string;
  folded: boolean;
} {
  if (!output) return { preview: "", folded: false };
  const lines = output.split("\n");
  const head = lines.slice(0, PREVIEW_LINES).map((line) =>
    line.length > PREVIEW_LINE_CHARS
      ? `${line.slice(0, PREVIEW_LINE_CHARS)}…`
      : line,
  );
  const preview = head.join("\n");
  const folded =
    lines.length > PREVIEW_LINES ||
    lines.slice(0, PREVIEW_LINES).some((line) => line.length > PREVIEW_LINE_CHARS) ||
    output.length > OUTPUT_DISPLAY_LIMIT;
  return { preview, folded };
}
