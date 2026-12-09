import { randomUUID } from "node:crypto";
import type { DesktopLogSink } from "../desktop-log";

export type CuaPermissionTarget = "driver" | "bosagent";

/** Explicit UI requests only. Reads never prompt; concurrent clicks share work. */
export class CuaPermissionRequests {
  private pending: { target: CuaPermissionTarget; promise: Promise<"alreadyGranted" | "requestSent"> } | null = null;
  constructor(private readonly options: {
    platform: NodeJS.Platform;
    granted(target: CuaPermissionTarget): Promise<boolean>;
    request(target: CuaPermissionTarget): Promise<void>;
    begin(): void;
    end(): void;
    log?: Pick<DesktopLogSink, "record">;
  }) {}

  request(target: CuaPermissionTarget): Promise<"alreadyGranted" | "requestSent"> {
    if (this.options.platform !== "darwin") return Promise.reject(new Error("当前系统不需要 macOS 权限设置。"));
    if (this.pending) return this.pending.target === target ? this.pending.promise
      : Promise.reject(new Error("请先完成当前系统权限请求。"));
    const operationId = randomUUID();
    const record = (outcome: string) => {
      try { this.options.log?.record("computer.cua.permission", { operationId, target, outcome }); }
      catch { /* Diagnostics cannot change permission behavior. */ }
    };
    const promise = Promise.resolve().then(async () => {
      if (await this.options.granted(target)) { record("already_granted"); return "alreadyGranted" as const; }
      this.options.begin();
      try {
        record("requested");
        await this.options.request(target);
        record("request_returned");
        return "requestSent" as const;
      } catch (error) { record("failed"); throw error; }
      finally { this.options.end(); }
    }).finally(() => { if (this.pending?.promise === promise) this.pending = null; });
    this.pending = { target, promise };
    return promise;
  }
}

/** A request registers the application; opening Settings alone cannot do so. */
export async function requestScreenPermission(options: {
  granted(): boolean;
  request(): Promise<void>;
  openSettings(): Promise<void>;
}): Promise<void> {
  if (options.granted()) return;
  await options.request();
  if (!options.granted()) await options.openSettings();
}
