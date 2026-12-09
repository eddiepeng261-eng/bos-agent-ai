import { closeSync, constants, fchmodSync, mkdirSync, openSync, writeSync, fstatSync } from "node:fs";
import { join } from "node:path";
import { release } from "node:os";
import { STARTUP_STAGES, type DiagnosticsFields, type StartupErrorCode } from "../shared/diagnostics.js";
type StartupStage = DiagnosticsFields["host.startup"]["stage"];
type StartupCheckpoint = (stage: StartupStage) => void;


export type StartupDiagnosticsObserver = (observation: DiagnosticsFields["host.startup"]) => void;

interface StartupOptions {
  userDataDirectory: string;
  logDirectory?: string;
  version: string;
  packaged: boolean;
  onFailure: (message: string) => void | Promise<void>;
  operationId?: string;
  diagnosticsObserver?: StartupDiagnosticsObserver;
  diagnosticsReady?: () => boolean;
}

function failureCode(error: unknown): StartupErrorCode {
  const message = error instanceof Error ? error.message : "";
  if (/OMP .*SHA-256 mismatch/.test(message)) return "runtime-integrity";
  if (/unsupported .*OMP|unsupported OMP manifest/.test(message)) return "runtime-unsupported";
  if (/OMP .*missing/.test(message) || (error && typeof error === "object" && "code" in error && error.code === "ENOENT")) return "runtime-resource-missing";
  return "desktop-initialization";
}

export async function runDesktopStartup(start: (checkpoint: StartupCheckpoint) => Promise<void>, options: StartupOptions): Promise<void> {
  const operationId = options.operationId ?? `startup-${Date.now()}`;
  let stage: StartupStage = "starting";
  const observe = (st: StartupStage, phase: 'enter' | 'complete' | 'failed', outcome?: 'succeeded' | 'failed', errorCode?: StartupErrorCode) => {
    try {
      options.diagnosticsObserver?.({ operationId, stage: st, phase, ...(outcome ? { outcome } : {}), ...(errorCode ? { errorCode } : {}) });
    } catch { /* diagnostics isolation */ }
  };
  const record = (status: "starting" | "checkpoint" | "ready" | "failed", code?: StartupErrorCode) => {
    if (options.diagnosticsReady?.()) return;
    let descriptor: number | undefined;
    try {
      const directory = options.logDirectory ?? join(options.userDataDirectory, "host", "logs");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      // Only a fixed, bounded bootstrap fallback; never raw errors, paths or stacks.
      descriptor = openSync(join(directory, "desktop-startup.log"), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
      fchmodSync(descriptor, 0o600);
      let text = `${JSON.stringify({
        formatVersion: 3, stage, platform: process.platform, arch: process.arch,
        osVersion: release(), electronVersion: process.versions.electron, nodeVersion: process.versions.node,
        timestamp: new Date().toISOString(), status, version: options.version,
        elapsedMs: Math.round(process.uptime() * 1000), packaged: options.packaged, ...(code ? { code } : {}),
      })}\n`;
      if (Buffer.byteLength(text) > 4096)
        text = `${JSON.stringify({ formatVersion: 3, stage, status, ...(code ? { code } : {}) })}\n`;
      if (fstatSync(descriptor).size + Buffer.byteLength(text) <= 4096) writeSync(descriptor, text);
    } catch {
      process.stderr.write("BOSAGENT_STARTUP_LOG_UNAVAILABLE\n");
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
  };
  const checkpoint: StartupCheckpoint = next => {
    if (!STARTUP_STAGES.includes(next)) return;
    observe(stage, "complete", "succeeded");
    stage = next;
    observe(stage, "enter");
    record("checkpoint");
  };
  observe(stage, "enter");
  record("starting");
  try {
    await start(checkpoint);
    observe(stage, "complete", "succeeded");
    stage = "ready";
    observe(stage, "complete", "succeeded");
    record("ready");
  } catch (error) {
    const code = failureCode(error);
    const safeCode = (code === "runtime-integrity" || code === "runtime-unsupported" || code === "runtime-resource-missing") ? code : "desktop-initialization";
    observe(stage, "failed", "failed", safeCode);
    record("failed", code);
    const remedy = options.packaged
      ? "请保留应用数据并将启动诊断记录提供给开发者。"
      : "请运行 node scripts/ensure-omp-runtime.mjs 准备运行时资源。";
    await options.onFailure(`BosAgent 启动失败（${code}，阶段：${stage}）。${remedy}新诊断目录为应用数据下的 host/diagnostics-v1；writer 未就绪时的安全启动摘要为 host/diagnostics-v1/boots/<bootId>/desktop-startup.log。`);
  }
}
