import type { ScheduledRunReport } from "../shared/scheduled";

/**
 * The host asks a scheduled run for one small, fenced observation at the end of
 * its reply. The block is data only: it never becomes an instruction or a tool
 * call, and a model that omits it keeps the existing digest-based behavior
 * (scheduled-run-report design 4).
 */
const REPORT_LANGUAGE = "bosagent-run-report";
const REPORT_FENCE = "```" + REPORT_LANGUAGE;
export const RUN_REPORT_INSTRUCTION = [
  "最后另起一段，用下面格式报告本轮观察；cursor 写可比较的业务位置（如 git:1a2b3c4），没有把握就整段省略：",
  "",
  REPORT_FENCE,
  '{"cursor": "最新的业务位置", "done": false, "note": "一句话结论"}',
  "```",
].join("\n");
const LEGACY_RUN_REPORT_INSTRUCTION = RUN_REPORT_INSTRUCTION.replace(REPORT_FENCE, "```json");

export const MAX_RUN_REPORT_BLOCK_CHARS = 1024;
export const MAX_RUN_REPORT_CURSOR_CHARS = 200;
export const MAX_RUN_REPORT_NOTE_CHARS = 200;

/**
 * Appends the request at dispatch, so the saved task prompt stays untouched.
 * A task that names a completion goal also tells the model how to fill `done`;
 * without one the field stays a harmless observation the host ignores.
 */
export function scheduledPromptWithReport(
  prompt: string,
  stopCondition?: string | null,
): string {
  const condition = stopCondition?.trim();
  const sections = [prompt];
  if (condition)
    sections.push(
      [
        `结束条件：${condition}`,
        "只有本轮确实观察到该结束条件已经满足，done 才为 true；没有把握时用 false。",
      ].join("\n"),
    );
  sections.push(RUN_REPORT_INSTRUCTION);
  return sections.join("\n\n");
}

export type ScheduledReportFormat = "marked" | "legacy";
type TextRange = Readonly<{ start: number; end: number }>;

export function scheduledReportPrompt(text: string): { format: ScheduledReportFormat; output: string } | undefined {
  const trimmed = text.trimEnd();
  for (const [format, instruction] of [
    ["marked", RUN_REPORT_INSTRUCTION],
    ["legacy", LEGACY_RUN_REPORT_INSTRUCTION],
  ] as const) {
    const suffix = "\n\n" + instruction;
    if (trimmed.endsWith(suffix))
      return { format, output: trimmed.slice(0, -suffix.length) };
  }
}

function parseReport(body: string): ScheduledRunReport | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !["cursor", "done", "note"].includes(key))) return null;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(record, key);
  let cursor: string | null = null;
  let done: boolean | null = null;
  let note: string | null = null;
  if (has("cursor")) {
    if (typeof record.cursor !== "string") return null;
    cursor = record.cursor.trim();
    if (!cursor || cursor.length > MAX_RUN_REPORT_CURSOR_CHARS)
      return null;
  }
  if (has("done")) {
    if (typeof record.done !== "boolean") return null;
    done = record.done;
  }
  if (has("note")) {
    if (typeof record.note !== "string") return null;
    note = record.note.trim() || null;
    if ((note?.length ?? 0) > MAX_RUN_REPORT_NOTE_CHARS)
      return null;
  }
  return cursor === null && done === null && note === null ? null : { cursor, done, note };
}

/** Reserved fences are removed from scheduled replies, including partial stream
 * snapshots. Only a complete, final fence can change scheduler state. */
export function scheduledRunReportRanges(
  text: string,
  format: ScheduledReportFormat,
  streaming = false,
): { ranges: TextRange[]; report: ScheduledRunReport | null } {
  const ranges: TextRange[] = [];
  let report: ScheduledRunReport | null = null;
  if (format === "marked" && !text.includes(REPORT_LANGUAGE)) {
    const lastLine = streaming ? text.slice(text.lastIndexOf("\n") + 1).trimStart() : "";
    if (!lastLine.startsWith("`") || !REPORT_FENCE.startsWith(lastLine.replace(/[ \t]+/g, "")))
      return { ranges, report };
  }

  const lastTextEnd = text.trimEnd().length;
  let open: { start: number; bodyStart: number; fence: string; report: boolean } | undefined;
  for (const line of text.matchAll(/^ {0,3}(`{1,}|~{3,})([^\r\n]*)\r?(\n|$)/gm)) {
    const start = line.index;
    const end = start + line[0].length;
    const fence = line[1]!;
    const info = line[2]!.trim();
    if (open) {
      if (fence[0] !== open.fence[0] || fence.length < open.fence.length || info) continue;
      if (open.report) {
        const final = end >= lastTextEnd;
        const parsed = !streaming && final && end - open.start <= MAX_RUN_REPORT_BLOCK_CHARS
          ? parseReport(text.slice(open.bodyStart, start))
          : null;
        if (format === "marked") {
          ranges.push({ start: open.start, end });
          if (final) report = parsed;
        } else if (parsed && parsed.done !== null && parsed.note) {
          // A legacy reply shares its language with ordinary JSON. Require
          // both a completion flag and a note. The cursor was optional.
          ranges.push({ start: open.start, end });
          report = parsed;
        }
      }
      open = undefined;
      continue;
    }

    if (streaming && format === "marked" && !line[3] && REPORT_FENCE.startsWith(fence + info)) {
      ranges.push({ start, end });
      break;
    }
    if (fence.length < 3 || (fence[0] === "`" && info.includes("`"))) continue;
    const reportLanguage = format === "marked" ? info === REPORT_LANGUAGE : info.toLowerCase() === "json";
    open = { start, bodyStart: end, fence, report: fence === "```" && reportLanguage };
  }
  if (format === "marked" && open?.report)
    ranges.push({ start: open.start, end: text.length });
  return { ranges, report };
}

export function withoutScheduledReportRanges(text: string, ranges: readonly TextRange[], offset = 0): string {
  let index = 0;
  let output = "";
  for (const range of ranges) {
    if (range.end <= offset) continue;
    if (range.start >= offset + text.length) break;
    const start = Math.max(0, range.start - offset);
    output += text.slice(index, start);
    index = range.end - offset;
  }
  return output + text.slice(index);
}

export function readScheduledRunReport(text: string, captured?: ScheduledRunReport): { report: ScheduledRunReport | null; output: string } {
  if (captured) return { report: captured, output: text.trimEnd() };
  const { ranges, report } = scheduledRunReportRanges(text, "marked");
  const output = ranges.length ? withoutScheduledReportRanges(text, ranges).trimEnd() : text;
  return { report, output };
}
