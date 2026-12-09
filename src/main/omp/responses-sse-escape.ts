// Relay compatibility: the outer JSON string may contain a bare \d.
// Bound the lookahead so large events can continue to stream as received.
const MAX_EVENT_CHARS = 256 * 1024;
const EVENT_SEPARATOR = /(?:\r\n|\r(?!\n)|\n){2}/g;
const LINE_SEPARATOR = /(\r\n|\r|\n)/;

function repairEvent(event: string): string {
  if (!event.includes("\\d")) return event;
  const pieces = event.split(LINE_SEPARATOR);
  const dataLines = pieces
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.startsWith("data:"));
  const payload = dataLines.map(({ line }) => line.slice(line.startsWith("data: ") ? 6 : 5)).join("\n");
  // Consume escape pairs together so valid escaped backslashes stay intact.
  // JSON keys and every other escape retain their exact spelling.
  const repaired = payload.replace(/("(?:[^"\\\r\n]|\\[^\r\n])*")([ \t\r\n]*:)?/g,
    (match, value: string, keySeparator?: string) => keySeparator
      ? match
      : value.replace(/\\[^\r\n]/g, (escape) => escape === "\\d" ? "\\\\d" : escape));
  if (repaired === payload) return event;
  try {
    const envelope: unknown = JSON.parse(repaired);
    if (!envelope || typeof envelope !== "object" || !("type" in envelope) ||
        typeof envelope.type !== "string" || !/^response\.[a-z_]+(?:\.[a-z_]+)*$/.test(envelope.type)) return event;
  } catch {
    return event;
  }
  const repairedLines = repaired.split("\n");
  dataLines.forEach(({ line, index }, offset) => {
    pieces[index] = (line.startsWith("data: ") ? "data: " : "data:") + repairedLines[offset];
  });
  return pieces.join("");
}

/** Request-local SSE framing. Only complete, bounded events are candidates for repair. */
export class ResponsesSseEscapeRepair {
  private pending = "";
  private oversized = false;

  push(chunk: string, emit: (text: string) => void, endOfStream = false): void {
    const input = this.pending + chunk;
    // The pending prefix was already scanned. A separator spans at most four characters.
    const scanFrom = Math.max(0, this.pending.length - 4);
    let start = 0;
    for (const match of input.slice(scanFrom).matchAll(EVENT_SEPARATOR)) {
      const separator = scanFrom + match.index;
      const end = separator + match[0].length;
      // An ending CR can be the first half of a split CRLF.
      if (!endOfStream && end === input.length && input.endsWith("\r")) break;
      const event = input.slice(start, separator);
      emit((this.oversized || event.length > MAX_EVENT_CHARS ? event : repairEvent(event)) + match[0]);
      this.oversized = false;
      start = end;
    }
    const remainder = input.slice(start);
    if (endOfStream) {
      emit(remainder);
      this.pending = "";
    } else if (this.oversized || remainder.length > MAX_EVENT_CHARS) {
      this.oversized = true;
      const tail = Math.min(remainder.length, 3);
      // Retain only enough to find a separator split across transport chunks.
      emit(remainder.slice(0, remainder.length - tail));
      this.pending = remainder.slice(remainder.length - tail);
    } else {
      this.pending = remainder;
    }
  }
}
