export interface LogWindow { readonly from: number; readonly to: number }
/** Unknown timestamps are reported, never assigned the file's modification time. */
export function filterLogWindow(text: string, window: LogWindow): { text: string; omitted: boolean } {
  const lines: string[] = [];
  let include = false, omitted = false;
  for (const line of text.split('\n')) {
    if (!line) continue;
    let raw: unknown;
    try { const value = JSON.parse(line); raw = value.observedAt ?? value.at ?? value.timestamp ?? value.time; }
    catch { raw = /^\[?(\d{4}-\d{2}-\d{2}[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)/.exec(line)?.[1]; }
    if (raw !== undefined) {
      const at = typeof raw === 'number' ? raw : Date.parse(String(raw));
      include = Number.isFinite(at) && at >= window.from && at <= window.to;
    }
    if (include) lines.push(line); else omitted = true;
  }
  return { text: lines.length ? lines.join('\n') + '\n' : '', omitted };
}
