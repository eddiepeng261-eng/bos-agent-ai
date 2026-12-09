import { isModelDiagnosticEndpoint, modelDiagnosticId } from "../shared/model-diagnostic-endpoint.js";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";

export type DesktopLogFields = Readonly<Record<string, string | number | boolean | null>>;
export type DesktopLogLevel = "info" | "warn" | "error";
export interface DesktopLogSink {
  record(event: string, fields?: DesktopLogFields, level?: DesktopLogLevel): boolean;
  flush(timeoutMs?: number): Promise<boolean>;
}

const PRIVATE_FIELD = /token|secret|password|authorization|cookie|draft|notes|fingerprint|url|path|cwd|message|stack|content|detail/i;
const IDENTIFIER = /^[a-zA-Z0-9_.:+-]{0,256}$/;

/** Main-owned, metadata-only JSON lines. No console interception or raw errors. */
export class DesktopLog implements DesktopLogSink {
  private readonly directory: string;
  private readonly file: string;
  private readonly maxBytes: number;
  private readonly maxPending: number;
  private readonly onFailure: () => void;
  private readonly canAppend: (bytes: number) => boolean;
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private lost = false;
  private warned = false;

  constructor(userDataDirectory: string, options: {
    directory?: string;
    canAppend?: (bytes: number) => boolean;
    maxBytes?: number;
    maxPending?: number;
    onFailure?: () => void;
  } = {}) {
    this.canAppend = options.canAppend ?? (() => true);
    this.directory = options.directory ?? join(userDataDirectory, "host", "logs");
    this.file = join(this.directory, "desktop.log");
    this.maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
    this.maxPending = options.maxPending ?? 128;
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes < 256 ||
        !Number.isSafeInteger(this.maxPending) || this.maxPending < 1)
      throw new Error("Invalid desktop log limits");
    this.onFailure = options.onFailure ?? (() => process.stderr.write("BOSAGENT_DESKTOP_LOG_UNAVAILABLE\n"));
  }

  /** true means queued, not persisted. Callers supply only non-sensitive metadata. */
  record(event: string, fields: DesktopLogFields = {}, level: DesktopLogLevel = "info"): boolean {
    try {
      if (!/^[a-z][a-z0-9_.-]{0,95}$/.test(event) || this.pending >= this.maxPending) {
        this.failed();
        return false;
      }
      const safe: Record<string, string | number | boolean | null> = {};
      for (const [key, value] of Object.entries(fields).slice(0, 32)) {
        if (event === "model.http" && key === "modelId") {
          if (typeof value === "string" && modelDiagnosticId(value, "")) safe[key] = value;
          continue;
        }
        if (event === "model.http" && (key === "baseEndpoint" || key === "requestEndpoint")) {
          if (typeof value === "string" && isModelDiagnosticEndpoint(value)) safe[key] = value;
          continue;
        }
        if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key) || PRIVATE_FIELD.test(key)) continue;
        if (typeof value === "string" ? IDENTIFIER.test(value) :
          value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))
          safe[key] = value;
      }
      const line = `${JSON.stringify({ ...safe, timestamp: new Date().toISOString(), level, event })}\n`;
      if (Buffer.byteLength(line) > Math.min(4096, this.maxBytes)) {
        this.failed();
        return false;
      }
      if (!this.canAppend(Buffer.byteLength(line))) { this.failed(); return false; }
      this.pending++;
      this.tail = this.tail.then(() => this.append(line)).catch(() => this.failed()).finally(() => {
        this.pending--;
      });
      return true;
    } catch {
      this.failed();
      return false;
    }
  }

  /** Best effort with a deadline: logging must not prevent quit or installation. */
  async flush(timeoutMs = 2000): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.tail.then(() => !this.lost),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => { this.failed(); resolve(false); }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private failed(): void {
    this.lost = true;
    if (this.warned) return;
    this.warned = true;
    try { this.onFailure(); } catch { /* Logging failures never escape into business work. */ }
  }

  private async openFile() {
    const file = await open(this.file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      if (!(await file.stat()).isFile()) throw new Error("Invalid desktop log file");
      await file.chmod(0o600);
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  private async move(source: string, destination: string): Promise<void> {
    try { await rename(source, destination); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  private async append(line: string): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.directory)).isDirectory()) throw new Error("Invalid desktop log directory");
    let file = await this.openFile();
    try {
      if ((await file.stat()).size + Buffer.byteLength(line) > this.maxBytes) {
        await file.close();
        await rm(`${this.file}.2`, { force: true });
        await this.move(`${this.file}.1`, `${this.file}.2`);
        await this.move(this.file, `${this.file}.1`);
        file = await this.openFile();
      }
      await file.writeFile(line);
      await file.datasync();
    } finally {
      await file.close();
    }
  }
}
