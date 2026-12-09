import { constants } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { redactDiagnosticCredentials } from '../../shared/diagnostics-content.js';
import { assertDirectory, MiB } from './files.js';

/** No object inspection or serialization on the console hot path. */
export function safeConsoleText(values: readonly unknown[]): string {
  const text = values.slice(0, 8).map(value => typeof value === 'string' ? value.slice(0, 4096) :
    typeof value === 'number' || typeof value === 'boolean' ? String(value) : '[object omitted]').join(' ').slice(0, 4096);
  if (/\b(?:content|prompt|messages?|body|payload|draft|tool_result)\s*[=:]/i.test(text)) return '[body-bearing print omitted]';
  return redactDiagnosticCredentials(text).text.replace(/(?:\/(?:Users|home)\/|[A-Z]:\\Users\\)[^\s"']+/g, '[local path]');
}
export class BoundedTextLog {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private dropped = 0;
  private lost = false;
  constructor(readonly file: string, private readonly maxBytes = 2 * MiB, private readonly claim: (bytes: number) => boolean = () => true) {}
  write(text: string): void {
    if (this.pending >= 128) { this.dropped++; this.lost = true; return; }
    const line = JSON.stringify({ at: Date.now(), text: safeConsoleText([text]), dropped: this.dropped }) + '\n';
    if (!this.claim(Buffer.byteLength(line))) { this.dropped++; this.lost = true; return; }
    this.dropped = 0; this.pending++;
    this.tail = this.tail.then(async () => {
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 }); assertDirectory(dirname(this.file));
      let handle = await open(this.file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
      try {
        if (!(await handle.stat()).isFile()) throw new Error('unsafe_log');
        if ((await handle.stat()).size + Buffer.byteLength(line) > this.maxBytes) {
          await handle.close();
          await rm(`${this.file}.2`, { force: true });
          for (const [source, target] of [[`${this.file}.1`, `${this.file}.2`], [this.file, `${this.file}.1`]]) {
            try { await rename(source, target); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          }
          handle = await open(this.file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
        }
        await handle.writeFile(line);
        await handle.datasync();
      } finally { await handle.close(); }
    }).catch(() => { this.dropped++; this.lost = true; }).finally(() => { this.pending--; });
  }
  async flush(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([this.tail.then(() => !this.lost), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 1500); })]); }
    finally { clearTimeout(timer); }
  }
}
export function observeMainConsole(sink: BoundedTextLog): () => void {
  const restore: (() => void)[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[level];
    console[level] = (...args: unknown[]) => { original.apply(console, args); try { sink.write(`${level}: ${safeConsoleText(args)}`); } catch { /* isolated */ } };
    restore.push(() => { console[level] = original; });
  }
  return () => { for (const fn of restore) fn(); };
}
