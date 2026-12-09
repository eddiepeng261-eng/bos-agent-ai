import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CuaDesktopSessionState, CuaPlatform } from "../../shared/cua-computer";
import { CuaDriverFault, CuaSessionEndedFault, parsePartialActivation, isEndedSessionRefusal, mapDriverFailure, missingScreenshotContext } from "./cua-driver-errors";
import { parseJson, readImage, readPid, spawnDetached, spawnOnce } from "./cua-driver-io";
import { supportsBatchObservation } from "./cua-batch-observation";
import { endDriverSessions, stopDriverDaemon, type DriverStopResult } from "./cua-driver-lifecycle";
import { staleDaemonRoots, stopStaleDaemons } from "./cua-daemon-cleanup";
import { startOwnedDaemon } from "./cua-daemon-start";
import { readCuaDriverPermissions } from "./cua-driver-permissions";
export { cuaSessionLabel, cuaSessionLabels } from "./cua-driver-lifecycle";
import {
  cuaDriverSearchOrder,
  cuaPermissionProbeSupported,
  detectCuaDesktopSession,
  isExecutableFile,
} from "./cua-platform";
export { CUA_ERROR_MESSAGES, CuaDriverFault, cuaErrorMessage, mapDriverFailure } from "./cua-driver-errors";

/**
 * Driver tools Main may call. The model never names a tool, and the allowlist is
 * never derived from the live `list-tools`, so a Driver upgrade cannot silently
 * widen what BosAgent exposes: `run_script`, the `browser_*`
 * family, clipboard, recording and `kill_app` all stay out.
 */
export const CUA_DRIVER_TOOLS = Object.freeze([
  "list_apps",
  "list_windows",
  "launch_app",
  "bring_to_front", // Main-only, exact-window recovery after approved foreground input fails.
  "get_window_state",
  "get_desktop_state",
  "get_screen_size",
  "click",
  "double_click",
  "type_text",
  "press_key",
  "hotkey",
  "scroll",
  "drag",
  "move_cursor",
  "run_steps",
  // Revoking authorization does not release a session: `sessions --json` still
  // lists it as active. Only `end_session` runs the Driver's lifecycle cleanup,
  // so it is called here despite being a Main-only lifecycle tool.
  "end_session",
  "start_session", // Main-only recovery of its own ended read session.
] as const);
export type CuaDriverTool = (typeof CUA_DRIVER_TOOLS)[number];

/** Tools whose reply may carry a screenshot for the model. */
const IMAGE_TOOLS: ReadonlySet<string> = new Set(["get_window_state", "get_desktop_state"]);

const INSPECT_TIMEOUT_MS = 5_000;
/** Proma uses 8 s; a large-window `get_window_state` needs more headroom. */
const DEFAULT_TIMEOUT_MS = 20_000;

/** The four states the settings page and the desktop path both read. */
export type CuaDriverInstallation = {
  status: "not_installed" | "installed" | "needs_attention" | "unsupported";
  platform: CuaPlatform;
  version?: string;
  /** Absolute path of the resolved executable; never sent to the model. */
  driverPath?: string;
  reasonCode?: string;
  /** What the Driver reports for its own bundle; null means "not checked". */
  systemPermissions?: { accessibility: boolean | null; screenRecording: boolean | null } | null;
  /** Fixed display-server limitation for this host; never OS output. */
  session?: CuaDesktopSessionState | null;
};

export type DriverReply = {
  /** Parsed JSON reply. Only typed callers read known fields. */
  data: Record<string, unknown>;
  text: string;
  image?: { base64: string; mimeType: "image/png" | "image/jpeg" };
  degraded: boolean;
};

export type CuaDriverClientOptions = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Test seams. */
  run?: (
    bin: string,
    args: string[],
    input: string | null,
    timeoutMs: number,
    signal?: AbortSignal,
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
  exists?: (path: string) => boolean;
  /** Test seam for the detached daemon spawn (env inheritance is load-bearing). */
  spawnDetached?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<boolean>;
  /** Test seam for the dead-parent check behind the leftover-daemon sweep. */
  processAlive?: (pid: number) => boolean;
  /** Application-owned socket, so BosAgent never shares another client's daemon. */
  socket?: string;
  pidFile?: string;
  tmpRoot?: string;
};

export function cuaPlatform(platform: NodeJS.Platform): CuaPlatform {
  return platform === "darwin"
    ? "macos"
    : platform === "win32"
      ? "windows"
      : platform === "linux"
        ? "linux"
        : "unsupported";
}

/**
 * Discovery order mirrors the documented install: recorded path, the
 * platform's default locations, then PATH. The official macOS/Linux installers
 * link `~/.local/bin/cua-driver` to the real bundle, so the check resolves
 * symlinks; only a regular file of the exact name wins, and a stray directory
 * can never be executed.
 */
export function resolveCuaDriver(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  isFile: (path: string) => boolean = isExecutableFile,
): string | null {
  return cuaDriverSearchOrder(platform, env).find((path) => isFile(path)) ?? null;
}

/**
 * Drives the user's installed CuaDriver over its own CLI, exactly as the
 * reference integration does: `cua-driver call <tool> '<json>'` against an
 * application-owned socket. The daemon owns the macOS TCC grants and the agent
 * cursor; BosAgent only knows the path, the socket and the pid it started.
 *
 * The private socket keeps this application off any other client's default
 * daemon, and `stop --expected-pid` guarantees cleanup only touches the service
 * BosAgent started.
 */
export class CuaDriverClient {
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly run: NonNullable<CuaDriverClientOptions["run"]>;
  private readonly isFile: (path: string) => boolean;
  private readonly socket: string;
  private readonly pidFile: string;
  private readonly tmpRoot: string;
  private readonly spawnDetached: NonNullable<CuaDriverClientOptions["spawnDetached"]>;
  private readonly processAlive: ((pid: number) => boolean) | undefined;
  private binary: string | null = null;
  private servicePid: number | null = null;
  private ready = false;
  private batchRead = false;

  supportsBatchRead(): boolean { return this.batchRead; }
  private starting: Promise<void> | null = null;
  private disposed = false;
  private stopping: Promise<DriverStopResult> | null = null;
  private stopRequired = false;
  private callId = 0;

  constructor(options: CuaDriverClientOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.run =
      options.run ??
      ((bin, args, input, timeoutMs, signal) => spawnOnce(bin, args, input, timeoutMs, signal));
    this.isFile = options.exists ?? isExecutableFile;
    this.spawnDetached = options.spawnDetached ?? spawnDetached;
    this.processAlive = options.processAlive;
    // `os.tmpdir()` honours TMPDIR/TEMP/TMP per platform; a hard-coded "/tmp"
    // would resolve to a drive-relative path on Windows and fail to create the
    // socket and frame directory there.
    const root = options.tmpRoot ?? join(tmpdir(), `bosagent-cua-${process.pid}`);
    this.socket =
      options.socket ??
      (this.platform === "win32"
        ? `\\\\.\\pipe\\bosagent-cua-${process.pid}`
        : join(root, "driver.sock"));
    this.pidFile = options.pidFile ?? join(root, "driver.pid");
    this.tmpRoot = root;
    // The Driver writes screenshots here and the socket lives alongside, so the
    // directory must exist before the first call; otherwise capture fails late.
    try {
      mkdirSync(root, { recursive: true, mode: 0o700 });
    } catch {
      // A read-only root surfaces as a normal capture failure at call time.
    }
  }

  platformKind(): CuaPlatform {
    return cuaPlatform(this.platform);
  }

  /** Absolute path of the last resolved executable; Main-only diagnostics. */
  driverPath(): string | null {
    return this.binary;
  }

  /**
   * Read-only installation probe. `--version` proves both existence and
   * runnability, so a file that cannot execute is `needs_attention`, never
   * `installed`. It never installs, launches or grants.
   */
  async inspect(signal?: AbortSignal): Promise<CuaDriverInstallation> {
    const platform = this.platformKind();
    if (platform === "unsupported") return { status: "unsupported", platform };
    // The session is a fact about this host, reported beside detection so the
    // settings page can explain a limit the Driver cannot fix by itself.
    const session = this.sessionState();
    const bin = resolveCuaDriver(this.platform, this.env, this.isFile);
    if (!bin) return { status: "not_installed", platform, session };
    this.binary = bin;
    try {
      const reply = await this.run(bin, ["--version"], null, INSPECT_TIMEOUT_MS, signal);
      const version = reply.stdout.trim();
      if (
        reply.code !== 0 ||
        !/^cua-driver\s+\d+\.\d+\.\d+\S*/i.test(version) ||
        version.length > 120
      ) {
        return {
          status: "needs_attention",
          platform,
          driverPath: bin,
          reasonCode: "version_unverified",
          session,
        };
      }
      return {
        status: "installed",
        platform,
        version: version.replace(/^cua-driver\s+/i, ""),
        driverPath: bin,
        // Only macOS attributes TCC grants to the Driver's own bundle; on other
        // platforms the answer would describe another identity, so it is null.
        systemPermissions: cuaPermissionProbeSupported(this.platform)
          ? await readCuaDriverPermissions(this.run, bin, signal)
          : null,
        session,
      };
    } catch {
      return {
        status: "needs_attention",
        platform,
        driverPath: bin,
        reasonCode: "version_unverified",
        session,
      };
    }
  }

  /** Fixed display-session facts; no OS output reaches a caller. */
  sessionState(): CuaDesktopSessionState {
    const session = detectCuaDesktopSession(this.platform, this.env);
    return {
      interactive: session.interactive,
      ...(session.display ? { display: session.display } : {}),
      ...(session.reasonCode ? { reasonCode: session.reasonCode } : {}),
    };
  }

  /** Only an explicit settings command may launch the official grant flow. */
  async requestPermissions(signal?: AbortSignal): Promise<void> {
    if (this.platform !== "darwin") throw new CuaDriverFault("UNSUPPORTED_OPERATION");
    const report = await this.inspect(signal);
    if (report.status !== "installed" || !report.driverPath)
      throw new CuaDriverFault(report.status === "not_installed" ? "DRIVER_NOT_FOUND" : "DRIVER_INCOMPATIBLE");
    if (report.systemPermissions?.accessibility === true && report.systemPermissions.screenRecording === true) return;
    // The official grant command launches the installed .app via LaunchServices.
    // Do not run the request in BosAgent's Bun helper or substitute a shell.
    const result = await this.run(report.driverPath, ["permissions", "grant"], null, 300_000, signal);
    if (result.code !== 0) throw new CuaDriverFault("PERMISSION_DENIED");
  }

  /** Start (or reuse) the application-owned daemon. */
  async connect(signal?: AbortSignal, reconnect = false): Promise<void> {
    if ((this.stopping || this.stopRequired) && !(await this.stopOwnedService()).confirmed) throw new CuaDriverFault("DRIVER_ERROR");
    if (this.disposed) throw new CuaDriverFault("DRIVER_DISCONNECTED");
    if (this.ready && !reconnect) return;
    // A service with no interactive desktop would start against an invisible
    // screen and every later capture or input would be unverifiable. Refuse
    // with the stated limit instead of connecting and hoping.
    if (!detectCuaDesktopSession(this.platform, this.env).interactive)
      throw new CuaDriverFault("DESKTOP_UNAVAILABLE");
    if (this.starting) return this.starting;
    this.ready = false;
    this.starting = this.startService(signal, reconnect).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async startService(signal: AbortSignal | undefined, reconnect: boolean): Promise<void> {
    const bin = this.binary ?? resolveCuaDriver(this.platform, this.env, this.isFile);
    if (!bin) throw new CuaDriverFault("DRIVER_NOT_FOUND");
    this.binary = bin;
    this.batchRead = await supportsBatchObservation(this.run, bin, INSPECT_TIMEOUT_MS, signal);
    // A daemon whose BosAgent parent died keeps answering on its socket and
    // keeps a full-screen agent-cursor overlay on the desktop. Stop those by
    // their recorded pid before owning this run's own daemon.
    if (!reconnect) await stopStaleDaemons(bin, staleDaemonRoots(this.tmpRoot, this.processAlive), this.run);
    signal?.throwIfAborted();
    // `status` exits non-zero when no daemon is running and prints the reason on
    // stderr; that is an ordinary "start it" case, not a failure to connect.
    const alive = await this.daemonRunning(bin, signal);
    signal?.throwIfAborted();
    if (alive) {
      this.servicePid = readPid(this.pidFile);
      this.ready = true;
      return;
    }
    await startOwnedDaemon({
      platform: this.platform, bin, socket: this.socket, pidFile: this.pidFile, env: this.env,
      spawnDetached: this.spawnDetached, signal,
      running: (sig, timeoutMs) => this.daemonRunning(bin, sig, timeoutMs),
    });
    this.servicePid = readPid(this.pidFile);
    this.ready = true;
  }

  /**
   * `status` reports a stopped daemon with a non-zero exit code, so only the
   * text decides. A missing pid file is not fatal either: the daemon may have
   * been started by a previous BosAgent run on the same socket.
   */
  private async daemonRunning(
    bin: string,
    signal: AbortSignal | undefined,
    timeoutMs = INSPECT_TIMEOUT_MS,
  ): Promise<boolean> {
    try {
      const reply = await this.run(bin, ["status", "--socket", this.socket], null, timeoutMs, signal);
      return /daemon is running/i.test(`${reply.stdout}${reply.stderr}`);
    } catch (error) {
      // A non-zero exit surfaces as a thrown execFile error carrying its output.
      const text = `${(error as { stdout?: string }).stdout ?? ""}${(error as { stderr?: string }).stderr ?? ""}${(error as Error)?.message ?? ""}`;
      return /daemon is running/i.test(text);
    }
  }

  /** One allowlisted Driver tool. Throws `CuaDriverFault` on every failure path. */
  async invoke(
    tool: CuaDriverTool,
    args: Record<string, unknown>,
    signal: AbortSignal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<DriverReply> {
    if (!(CUA_DRIVER_TOOLS as readonly string[]).includes(tool))
      throw new CuaDriverFault("UNSUPPORTED_OPERATION");
    const bin = this.binary;
    if (!bin || !this.ready) throw new CuaDriverFault("DRIVER_DISCONNECTED");
    if (signal.aborted) throw new CuaDriverFault("CANCELLED");
    const id = ++this.callId;
    // The output-file flag forces capture. Omit it for tree-only reads.
    const imagePath = IMAGE_TOOLS.has(tool) && args.include_screenshot !== false ? join(this.tmpRoot, `frame-${id}.png`) : null;
    const command = ["call", tool, "--socket", this.socket];
    if (imagePath) command.push("--screenshot-out-file", imagePath);
    try {
      const result = await this.run(bin, command, JSON.stringify(args), timeoutMs, signal);
      if (signal.aborted) throw new CuaDriverFault("CANCELLED");
      const data = parseJson(result.stdout);
      if (isEndedSessionRefusal(tool, result.code === 1 ? result.stderr : "", data)) throw new CuaSessionEndedFault();
      if (tool === "run_steps" && data && [0, 1].includes(result.code) && data.isError !== true)
        return { data, text: "", degraded: false };
      // A zero exit code is not proof of success: the Driver also reports
      // errors inside JSON, and `landed_on_target:false` means the input missed.
      const failed =
        result.code !== 0 ||
        data === null ||
        data.isError === true ||
        data.success === false ||
        // A shaped refusal (`status:"refused"` + `refusal.code`) exits 0.
        data.status === "refused" ||
        data.status === "error" ||
        (typeof data.error === "object" && data.error !== null) ||
        (typeof data.refusal === "object" && data.refusal !== null) ||
        data.landed_on_target === false;
      if (missingScreenshotContext(data)) throw new CuaDriverFault("STALE_OBSERVATION", "not_executed");
      if (tool === "bring_to_front" && [0, 1].includes(result.code)) {
        const partial = parsePartialActivation(data, args, this.platform);
        if (partial) throw partial;
      }
      if (failed)
        throw new CuaDriverFault(mapDriverFailure(`${result.stderr}\n${result.stdout}`), "unknown");
      // Read before the frame is removed: the finally block below owns cleanup.
      const image = imagePath ? readImage(imagePath) : null;
      return {
        data,
        text: typeof data.text === "string" ? data.text : "",
        degraded: data.degraded === true,
        ...(image ? { image } : {}),
      };
    } catch (error) {
      if (error instanceof CuaDriverFault) throw error;
      const killed = (error as { killed?: boolean })?.killed === true;
      throw new CuaDriverFault(
        signal.aborted ? "CANCELLED" : killed ? "TIMEOUT" : mapDriverFailure(String((error as Error)?.message ?? error)),
        "unknown",
      );
    } finally {
      // The frame must not outlive this call, whatever happened.
      if (imagePath) {
        try {
          rmSync(imagePath, { force: true });
        } catch {
          /* best effort: a leaked temp frame is not a security boundary */
        }
      }
    }
  }

  /**
   * End every Driver session this run may own; the daemon keeps serving.
   *
   * Two steps are required and neither alone is enough: `end_session` runs the
   * session's lifecycle cleanup (cursor, recording, configuration) and is the
   * only thing that removes it from `sessions --json`, while `revoke` drops the
   * authorization scope. Revoking without ending leaves a live session behind,
   * and ending without revoking can leave a resumable scope, so both run per
   * label. Each label is independent so one unexpected "not found" cannot keep
   * the others alive.
   */
  async endOwnedSession(
    label: string | readonly string[],
  ): Promise<{ confirmed: boolean; reason?: string }> {
    const bin = this.binary;
    const wanted = (typeof label === "string" ? [label] : [...label]).filter(Boolean);
    if (!bin || !this.ready || !wanted.length) return { confirmed: false, reason: "not_connected" };
    const labels = [...new Set(wanted)];
    return endDriverSessions(bin, this.socket, labels, this.run);
  }

  /**
   * Stop only the daemon this application started, identified by exact socket
   * and pid. `--expected-pid` means a recycled pid can never be killed by us.
   */
  async disposeOwnedService(): Promise<{ confirmed: boolean; reason?: string }> {
    this.disposed = true;
    return this.stopOwnedService();
  }

  /** Interrupt native batches by stopping only our daemon; later work may reconnect. */
  async stopOwnedService(): Promise<DriverStopResult> {
    if (this.stopping) return this.stopping;
    this.ready = false;
    const bin = this.binary;
    const pid = this.servicePid;
    if (!bin || !pid) return { confirmed: true };
    this.stopRequired = true;
    const pending = stopDriverDaemon(bin, this.socket, pid, this.run);
    this.stopping = pending;
    try {
      const result = await pending;
      // Keep the owned identity after an unconfirmed stop, so a second stop
      // cannot incorrectly report success while the old batch is still live.
      if (result.confirmed && this.servicePid === pid) { this.servicePid = null; this.stopRequired = false; }
      return result;
    } finally { if (this.stopping === pending) this.stopping = null; }
  }
}
