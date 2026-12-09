import { CuaDriverFault } from "./cua-driver-errors";
import { cuaDaemonLaunch } from "./cua-platform";

const START_TIMEOUT_MS = 20_000;
const POLL_MS = 200;

export type OwnedDaemonOptions = {
  platform: NodeJS.Platform;
  bin: string;
  socket: string;
  pidFile: string;
  env: NodeJS.ProcessEnv;
  spawnDetached: (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<boolean>;
  /** The caller's own `status` probe; only its text decides, never the exit code. */
  running: (signal: AbortSignal | undefined, timeoutMs: number) => Promise<boolean>;
  signal?: AbortSignal;
};

/**
 * Start this application's own private Driver daemon and wait until it answers.
 *
 * `--no-permissions-gate` is deliberate: the gate opens System Settings and asks
 * macOS for Accessibility/Screen Recording on first launch, before the Driver is
 * even listed as a capture app. BosAgent never raises that UI on its own;
 * granting stays an explicit user action (`permissions grant`, which runs inside
 * CuaDriver.app so the prompt is attributed correctly).
 *
 * On macOS the daemon must go through LaunchServices so its TCC grants are
 * attributed to CuaDriver.app; a bare binary would run under BosAgent's identity
 * and its grants would never apply. Other platforms launch the binary directly
 * so the daemon stays in this process's interactive session and never elevates.
 */
export async function startOwnedDaemon(options: OwnedDaemonOptions): Promise<void> {
  const serveArgs = ["serve", "--socket", options.socket, "--pid-file", options.pidFile, "--no-permissions-gate"];
  const launch = cuaDaemonLaunch(options.platform, options.bin, serveArgs);
  if (launch.incompatibility) throw new CuaDriverFault("DRIVER_INCOMPATIBLE");
  options.signal?.throwIfAborted();
  const served = await options.spawnDetached(launch.bin, launch.args, options.env);
  if (!served) throw new CuaDriverFault("DRIVER_INCOMPATIBLE");
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    options.signal?.throwIfAborted();
    const running = await options.running(options.signal, 1_500);
    options.signal?.throwIfAborted();
    if (running) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new CuaDriverFault("DRIVER_DISCONNECTED");
}
