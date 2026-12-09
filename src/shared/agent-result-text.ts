import { isRecord } from "./omp-protocol";

/** Repair only the explicitly marked truncation produced by our result cap.
 * Missing content stays missing; close syntax so the available prose can be
 * read, and retain the visible truncation marker. Never rewrite stored data. */
function closeTruncatedJson(source: string): string {
  const closers: string[] = [];
  let quoted = false;
  let escaped = false;
  for (const char of source) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") closers.push("}");
    else if (char === "[") closers.push("]");
    else if (char === "}" || char === "]") closers.pop();
  }
  return (
    (escaped ? source.slice(0, -1) : source) +
    (quoted ? '"' : "") +
    closers.reverse().join("")
  );
}

/** Strip one optional wrapping code fence. Model output is often fenced while
 * OMP's own artifact holds the same text unfenced. */
function unfence(text: string): string {
  const source = text.trim();
  const open = /^```[\w-]*[ \t]*\r?\n/.exec(source);
  if (!open) return source;
  return source.slice(open[0].length).replace(/\r?\n```$/, "").trimEnd();
}

/** Parse a result object: exact JSON, or our marked truncation repaired. */
function resultObject(
  text: string,
): { data: Record<string, unknown>; truncated: boolean } | undefined {
  const source = unfence(text);
  if (!source.startsWith("{")) return undefined;
  try {
    const data: unknown = JSON.parse(source);
    return isRecord(data) ? { data, truncated: false } : undefined;
  } catch {
    if (!source.endsWith("\n…")) return undefined;
    try {
      const data: unknown = JSON.parse(closeTruncatedJson(source.slice(0, -2)));
      return isRecord(data) ? { data, truncated: true } : undefined;
    } catch {
      return undefined;
    }
  }
}

function resultEnvelope(
  text: string,
): { data: Record<string, unknown>; truncated: boolean } | undefined {
  const parsed = resultObject(text);
  if (!parsed) return undefined;
  // Recognize report envelopes only. Genuine JSON code samples and arbitrary
  // structured results keep their original representation.
  if (
    ![parsed.data.summary, parsed.data.conclusion, parsed.data.report].some(
      (value) => typeof value === "string" && value.trim(),
    )
  )
    return undefined;
  return parsed;
}

/** A `sections` report keeps each finding under a titled object with a
 * conclusion. Anything else stays verbatim JSON. */
function resultSections(
  data: Record<string, unknown>,
): Array<[string, Record<string, unknown>]> | undefined {
  if (!isRecord(data.sections)) return undefined;
  const sections = Object.entries(data.sections).filter(
    (entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]),
  );
  if (!sections.length) return undefined;
  const concluded = sections.some(([, section]) => {
    const value = section["结论"] ?? section.conclusion;
    return typeof value === "string" && value.trim() !== "";
  });
  return concluded ? sections : undefined;
}

function conclusionOf(section: Record<string, unknown>): string {
  const value = section["结论"] ?? section.conclusion;
  return typeof value === "string" ? value.trim() : "";
}

const indent = (text: string): string => text.replace(/\n/g, "\n  ");

function fieldText(value: unknown, depth = 0): string {
  if (value === null) return "null";
  if (typeof value !== "object") return String(value);
  if (depth >= 8) return JSON.stringify(value);
  if (Array.isArray(value))
    return value.map((item) => {
      if (isRecord(item) && typeof item.path === "string" && typeof item.detail === "string") {
        const path = item.path.replace(/`/g, "\\`");
        return `- \`${path}\` — ${indent(item.detail.trim())}`;
      }
      return `- ${indent(fieldText(item, depth + 1))}`;
    }).join("\n");
  return Object.entries(value)
    .map(([key, item]) => {
      const label = `**${key.replace(/[\\*_[\]]/g, "\\$&")}**`;
      // Nested lists read as a sub-list, not as a line starting with "- -".
      return item !== null && typeof item === "object"
        ? `- ${label}:\n  ${indent(fieldText(item, depth + 1))}`
        : `- ${label}: ${fieldText(item, depth + 1)}`;
    })
    .join("\n");
}

/** A read-only presentation of old and new result envelopes. */
export function agentResultText(
  text: string,
  labels: Readonly<Record<string, string>> = {},
): string {
  const envelope = resultEnvelope(text);
  if (envelope) {
    const { data, truncated } = envelope;
    const summaryValue = typeof data.summary === "string" ? data.summary : data.conclusion;
    const summary = typeof summaryValue === "string" ? summaryValue.trim() : "";
    const report = typeof data.report === "string" ? data.report.trim() : "";
    const parts = [summary && !report.includes(summary) ? summary : "", report];
    for (const [key, value] of Object.entries(data)) {
      if ((key === "summary" || key === "conclusion" || key === "report") && typeof value === "string")
        continue;
      parts.push(`### ${labels[key] ?? key}\n\n${fieldText(value)}`);
    }
    if (truncated) parts.push("…");
    return parts.filter(Boolean).join("\n\n");
  }
  const parsed = resultObject(text);
  const sections = parsed && resultSections(parsed.data);
  if (!parsed || !sections) return text;
  const scope = typeof parsed.data.scope === "string" ? parsed.data.scope.trim() : "";
  const parts = [scope];
  for (const [title, section] of sections)
    parts.push(`### ${title}\n\n${fieldText(section)}`);
  if (parsed.truncated) parts.push("…");
  return parts.filter(Boolean).join("\n\n");
}

/** A compact conclusion for the inline chat row; the right panel owns detail. */
export function agentResultPreview(text: string, maxLength = 240): string {
  const data = resultObject(text)?.data;
  let conclusion = typeof data?.summary === "string"
    ? data.summary.trim()
    : typeof data?.conclusion === "string" ? data.conclusion.trim() : "";
  if (!conclusion && data) {
    const sections = resultSections(data);
    if (sections)
      conclusion = sections
        .map(([, section]) => conclusionOf(section))
        .filter(Boolean)
        .slice(0, 2)
        .join("\n");
  }
  if (!conclusion && typeof data?.report === "string") conclusion = data.report.trim();
  if (!conclusion) {
    const raw = unfence(text);
    // The row renders plain text, so drop Markdown heading markers instead of
    // showing "# 报告" literally. Structured JSON keeps its exact form.
    conclusion = /^[[{]/.test(raw)
      ? raw
      : raw
        .split("\n")
        .map((line) => line.replace(/^[ \t]*#{1,6}[ \t]+/, "").trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(" ");
  }
  if (conclusion.length <= maxLength) return conclusion;
  return conclusion.slice(0, maxLength - 1).trimEnd() + "…";
}

/** True only for a parsed JSON report object; code samples remain untouched. */
export function isJsonAgentResult(text: string): boolean {
  return !!resultObject(text);
}
