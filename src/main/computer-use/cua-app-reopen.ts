import { posix } from "node:path";
import type { CuaDriverClient } from "./cua-driver";
import { CuaDriverFault } from "./cua-driver-errors";
import { parseApps, parseWindows, type WindowEntry } from "./cua-catalog";
import { spawnOnce } from "./cua-driver-io";
import { CUA_LIMITS } from "../../shared/cua-computer";
import type { CuaDiagnostics } from "./cua-diagnostics";

/** Main-only LaunchServices reopen. Native verification still belongs to the Driver. */
export async function requestCuaAppReopen(args: {
  driver: CuaDriverClient; target: WindowEntry; session: string; signal: AbortSignal;
  stillOwner: () => boolean; platform?: NodeJS.Platform; run?: typeof spawnOnce; trace?: CuaDiagnostics;
}): Promise<void> {
  if ((args.platform ?? process.platform) !== "darwin") throw new CuaDriverFault("UNSUPPORTED_OPERATION");
  const check = () => {
    if (args.signal.aborted) throw new CuaDriverFault("CANCELLED");
    if (!args.stillOwner()) throw new CuaDriverFault("STALE_EPOCH");
  };
  check();
  const windows = await args.driver.invoke("list_windows", { session: args.session, pid: args.target.pid, on_screen_only: false }, args.signal);
  check();
  if (!parseWindows(windows.data, CUA_LIMITS.catalogItems).items.some(window => window.pid === args.target.pid && window.windowId === args.target.windowId))
    throw new CuaDriverFault("TARGET_CLOSED");
  const reply = await args.driver.invoke("list_apps", { session: args.session }, args.signal);
  check();
  const apps = parseApps(reply.data, CUA_LIMITS.catalogItems).items.filter(app => app.pid === args.target.pid && app.running);
  const path = apps.length === 1 ? apps[0]!.launchPath : undefined;
  if (!path || !posix.isAbsolute(path) || !/\.app\/?$/i.test(path) || path.includes("\0"))
    throw new CuaDriverFault("ACTIVATION_BLOCKED", "unknown");
  args.trace?.event("foreground_app_reopen", "started");
  try {
    // Fixed binary/argv; the model supplies neither a command nor a bundle path.
    // No shell, scripts, new instance, files, URLs or business input are allowed.
    const result = await (args.run ?? spawnOnce)("/usr/bin/open", ["-a", path], null, 5_000, args.signal);
    check();
    if (result.code !== 0) throw new CuaDriverFault("ACTIVATION_BLOCKED", "unknown");
    args.trace?.event("foreground_app_reopen", "requested");
  } catch (error) {
    args.trace?.event("foreground_app_reopen", "unconfirmed");
    throw error;
  }
}
