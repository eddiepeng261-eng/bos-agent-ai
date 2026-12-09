import { isRecord } from "../shared/omp-protocol.js";

const PREVIEW_LIMIT = 12_000;

function displayData(data: unknown): string | undefined {
  if (data === undefined || data === null) return undefined;
  if (typeof data === "string") return data.trim() || undefined;
  // The common report/summary envelope is prose. Keep all fields for other
  // schemas instead of silently dropping checks, counts, or file references.
  if (isRecord(data)) {
    const keys = Object.keys(data);
    if (
      keys.length === 1 &&
      (keys[0] === "report" || keys[0] === "summary") &&
      typeof data[keys[0]] === "string"
    )
      return displayData(data[keys[0]]);
  }
  return "```json\n" + JSON.stringify(data, null, 2) + "\n```";
}

/** Only OMP-confirmed yield data from a completed run is a delivered result.
 * Tool arguments alone cannot establish acceptance. Incremental sections are
 * displayed separately; the UI does not reimplement OMP's schema assembler. */
export function subagentOutput(
  status: string,
  extracted: unknown,
  recent?: string[],
): { text: string; truncated: boolean } | undefined {
  let output: string | undefined;
  if (
    status === "completed" &&
    isRecord(extracted) &&
    Array.isArray(extracted.yield)
  ) {
    const items = extracted.yield.slice(-100).filter(isRecord);
    const last = items.at(-1);
    if (last?.status === "success") {
      const terminal = items
        .slice()
        .reverse()
        .find((item) => !Array.isArray(item.type) || item.type.length === 0);
      output =
        terminal?.status === "success" ? displayData(terminal.data) : undefined;
      if (!output) {
        output =
          items
            .flatMap((item) => {
              if (
                item.status !== "success" ||
                !Array.isArray(item.type) ||
                !item.type.length
              )
                return [];
              const text = displayData(item.data);
              const labels = item.type.filter(
                (label): label is string => typeof label === "string",
              );
              return text ? [`### ${labels.join(" / ")}\n\n${text}`] : [];
            })
            .join("\n\n") || undefined;
      }
    }
  }
  // OMP recentOutput is newest-first. Restore reading order without mutating
  // the native payload, which other subscribers may still consume.
  output ??= recent?.slice().reverse().join("\n");
  if (output && output.length > PREVIEW_LIMIT) {
    const head = output.slice(0, PREVIEW_LIMIT - 2).replace(/[\uD800-\uDBFF]$/, "");
    return { text: head + "\n…", truncated: true };
  }
  return output === undefined ? undefined : { text: output, truncated: false };
}
