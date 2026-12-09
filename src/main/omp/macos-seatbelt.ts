import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { preparePrivateDaemonForSandbox } from "./private-daemon";
import type { OmpRuntimePaths, OmpSessionOptions } from "./process-contract";

/** The system-provided Seatbelt launcher. Never resolve this through PATH. */
export const MACOS_SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** Remote TCP ports the sandboxed process may reach. 80/443 serve providers,
 * MCP and ordinary downloads; 22 serves git-over-SSH, scp and remote shells,
 * which is no wider an egress channel than the already-open 443. Everything
 * else stays denied: the profile is fixed at launch and an approval cannot
 * widen it, so callers must state this limit before asking for consent. */
export const MACOS_SEATBELT_OUTBOUND_PORTS = [22, 80, 443] as const;

const execFileAsync = promisify(execFile);

export type MacosSeatbeltPaths = {
  mode: "read-only" | "workspace-write";
  workspacePath: string;
  runtimeDirectory: string;
  /** Host-owned application runtime; Chat's runtimeDirectory is nested inside its session. */
  applicationRuntimeDirectory?: string;
  bundledRuntimeDirectory: string;
  sessionDirectory: string;
  tempDirectory: string;
  /** OS-resolved user temporary directory, distinct from the session TMPDIR. */
  nativeTemporaryDirectory?: string;
  /** Read grants are not enforced on macOS: every readable file is readable.
   *  Kept for the shared session contract and other platform backends. */
  additionalReadPaths?: string[];
  additionalWritePaths?: string[];
  userHomeDirectory?: string;
  /** Exact per-session OMP daemon Unix socket path (when resolved before launch). */
  daemonEndpoint?: string;
};

function sbplString(value: string): string {
  if (!isAbsolute(value) || value.includes("\0") || value.includes("\n"))
    throw new Error("Seatbelt paths must be absolute and single-line");
  return JSON.stringify(value);
}

function subpath(path: string): string {
  return `(subpath ${sbplString(path)})`;
}

/** Shared by the profile and the host capability overlap check. */
export function macosSeatbeltWritableRoots(paths: Pick<MacosSeatbeltPaths,
  "mode" | "workspacePath" | "runtimeDirectory" | "sessionDirectory" | "tempDirectory" | "additionalWritePaths">): string[] {
  const sharedData = ["config", "memory", "cache", "logs", "data", "state", "run", "puppeteer"].map(name => join(paths.runtimeDirectory, name));
  return [...sharedData, paths.sessionDirectory, paths.tempDirectory,
    ...(paths.mode === "workspace-write" ? [paths.workspacePath, ...(paths.additionalWritePaths ?? [])] : [])];
}

/**
 * Build the process profile used for an OMP child.
 *
 * Reads are unrestricted: ordinary files anywhere on the machine are readable
 * when the OS allows it, including other sessions' transcripts and the app's
 * own data. Path allowlists only hid the agent's own product state while every
 * other process running as the user could still read the same files. Writes
 * remain allow-only.
 * Network access is outbound TCP on HTTP(S) and SSH plus arbitrary loopback TCP
 * for local model/MCP brokers. The Python eval tool bridge may bind localhost
 * only (OMP Bun.serve binds 127.0.0.1); UDP and non-loopback listen are not
 * granted.
 */
export function buildMacosSeatbeltProfile(paths: MacosSeatbeltPaths): string {
  const writableRoots = macosSeatbeltWritableRoots(paths);
  const renderedWritableRoots = writableRoots.map(subpath).join("\n       ");
  // OMP 18.12.5 uses this fixed per-euid inode, ignoring TMPDIR. It must be
  // shared by all hosts: a per-session replacement would defeat mutual exclusion.
  // Only input-capable sessions may create/open it; never grant unlink/rename.
  const desktopUid = process.geteuid?.();
  const desktopOwnership = paths.mode === "workspace-write" && desktopUid !== undefined
    ? `(allow file-read* file-write-data file-write-create
       (literal "/private/tmp/pi-desktop-input-${desktopUid}.lock"))
;; LaunchServices checks lsopen for reopen/activation as well as cold launch.
;; Its quarantine resolver is needed even for healthy already-running apps.
(allow lsopen)
(allow mach-lookup (global-name "com.apple.lsd.mapdb"
                               "com.apple.lsd.modifydb"
                               "com.apple.coreservices.quarantine-resolver"))`
    : "";
  // OMP 18.12.5 embeds a ScreenCaptureKit helper in its private TMPDIR.
  // Escape the path as a regex before serializing it as an SBPL string.
  const captureHelperPattern = `^${paths.tempDirectory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/omp-capture-[^/]+/omp-capture-helper$`;
  // Cocoa's atomic-save APIs stage in the OS user TemporaryItems directory,
  // ignoring the child TMPDIR. Allow only the two fixed native converters here;
  // the final destination still needs the existing workspace write grant.
  const documentStaging = paths.mode === 'workspace-write' && paths.nativeTemporaryDirectory
    ? `(with-filter (require-any (process-path "/usr/bin/textutil")
                            (process-path "/usr/bin/osascript"))
  (allow file-write* ${subpath(join(paths.nativeTemporaryDirectory, 'TemporaryItems'))}))`
    : '';
  // OMP 19.3 uses a per-session private daemon; when OMP_DAEMON_DIR exceeds the
  // Unix sun_path limit, pi-natives maps its socket into /private/tmp/omp-<uid>/.
  // Grant only this session's exact socket and bind-lock literals, never the
  // parent directory subtree or any sibling session's socket.
  const daemonSocketRules = paths.daemonEndpoint
    ? (() => {
        if (!paths.daemonEndpoint.endsWith(".sock"))
          throw new Error("Seatbelt daemon endpoint must be a .sock path");
        const socket = sbplString(paths.daemonEndpoint);
        const lock = sbplString(`${paths.daemonEndpoint}.bind.lock`);
        const parent = sbplString(dirname(paths.daemonEndpoint));
        return `(allow file-write*
       (literal ${parent})
       (literal ${socket})
       (literal ${lock}))
(allow network-bind (literal ${socket}))
(allow network-outbound (literal ${socket}))
(allow network-inbound (literal ${socket}))`;
      })()
    : "";

  return `(version 1)
(deny default)

;; Apple supplies the loader, dyld, trustd and basic process IPC rules here.
(import "system.sb")

(allow process-fork process-exec*)
(allow process-info* (target self))
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow file-read-metadata)

;; Ordinary reads are independent of workspace write authorization and are not
;; narrowed by path: the OS decides, not an application allowlist.
(allow file-read* file-map-executable)
(allow file-read* file-test-existence
       (literal "/private/var/run/resolv.conf")
       (literal "/private/var/db/dyld")
       (literal "/private/var/db/timezone")
       (literal "/private/etc/ssl/cert.pem"))

;; Computer Use calls Screen Recording, Accessibility, and input APIs from its
;; dedicated locked worker. The OS APIs resolve through these services; without
;; the exact lookups, macOS can report the worker as unready even when TCC
;; grants Screen Recording and Accessibility to BosAgent. Do not replace this
;; list with an unrestricted mach-lookup rule.
(allow mach-lookup
       (global-name "com.apple.tccd"
                    "com.apple.tccd.system"
                    "com.apple.axserver"
                    "com.apple.windowserver.active"
                    "com.apple.windowserver.session"
                    "com.apple.coreservices.launchservicesd"))
(allow mach-lookup (local-name-prefix "com.apple.axserver"))

;; Capture services belong only to Apple's capture utility and this session's
;; native ScreenCaptureKit helper, never arbitrary executables or other sessions.
;; This does not grant pasteboard or Biome access.
(with-filter (require-any
                (process-path "/usr/sbin/screencapture")
                (process-path-regex ${JSON.stringify(captureHelperPattern)}))
  (allow mach-lookup
         (global-name "com.apple.CoreServices.coreservicesd"
                      "com.apple.CARenderServer"
                      "com.apple.replayd")))
;; ScreenCaptureKit's XPC reply contains an IOSurface Mach port. Service lookup
;; alone is insufficient: without the surface user client, ReplayKit decodes a
;; null surface and crashes in CFRelease. Keep this below the exact helper path;
;; do not grant system-graphics (GPU, display control, etc.) to the OMP process.
(with-filter (process-path-regex ${JSON.stringify(captureHelperPattern)})
  (allow iokit-open-service (iokit-registry-entry-class "IOSurfaceRoot"))
  (allow iokit-open-user-client
         (iokit-user-client-class "IOSurfaceRootUserClient" "IOSurfaceSendRight")))
(with-filter (process-path "/usr/sbin/screencapture")
  (allow mach-lookup (global-name "com.apple.securityd")))

;; Seatbelt writes are allow-only. The OMP process cannot write the desktop
;; user's home, application bundle, or arbitrary temporary files.
(allow file-write*
       ${renderedWritableRoots})

;; Native desktop ownership only; unrelated /tmp files remain unwritable.
${desktopOwnership}

;; Native document staging is separate from arbitrary user temporary files.
${documentStaging}

;; Per-session OMP private daemon IPC socket (exact literal only).
${daemonSocketRules}

;; No UDP or arbitrary remote ports. HTTP(S) is needed for providers and MCP;
;; SSH is needed for git over SSH, scp and remote shells. Loopback is needed for
;; local model/MCP brokers.
(system-network)
(allow network-outbound
       (literal "/private/var/run/mDNSResponder")
       (remote tcp ${MACOS_SEATBELT_OUTBOUND_PORTS.map(port => `"*:${port}"`).join(" ")} "localhost:*"))
;; The Python eval tool bridge serves http://127.0.0.1:<ephemeral> from this
;; process so kernel helpers can call back (OMP Bun.serve binds 127.0.0.1).
;; Darwin listen requires inbound as well as bind, using its localhost filter;
;; UDP stays denied. Darwin may permit wildcard bind; this rule must not be
;; described as an exact bind-address restriction. The bridge binds 127.0.0.1.
(allow network-bind
       (local tcp "localhost:*"))
(allow network-inbound
       (local tcp "localhost:*"))
`;
}

async function canonicalizeNonexistentPath(target: string): Promise<string> {
  const trailing: string[] = [];
  let current = target;
  while (true) {
    try {
      const resolved = await realpath(current);
      return trailing.length ? join(resolved, ...trailing.reverse()) : resolved;
    } catch {
      const parent = dirname(current);
      if (parent === current) return target;
      trailing.push(basename(current));
      current = parent;
    }
  }
}

export async function writeMacosSeatbeltProfile(
  paths: MacosSeatbeltPaths,
): Promise<string> {
  await mkdir(paths.sessionDirectory, { recursive: true, mode: 0o700 });
  await mkdir(paths.tempDirectory, { recursive: true, mode: 0o700 });
  let nativeTemporaryDirectory: string | undefined;
  if (process.platform === 'darwin' && paths.mode === 'workspace-write') {
    // Query the OS, not caller-supplied TMPDIR or a guessed /var/folders path.
    const result = await execFileAsync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { timeout: 5000, maxBuffer: 4096 });
    nativeTemporaryDirectory = await realpath(result.stdout.trim());
  }
  const daemonEndpoint = paths.daemonEndpoint
    ? await canonicalizeNonexistentPath(paths.daemonEndpoint)
    : undefined;
  const profilePath = join(paths.sessionDirectory, "bosagent-seatbelt.sb");
  await writeFile(profilePath, buildMacosSeatbeltProfile({ ...paths, nativeTemporaryDirectory, daemonEndpoint }), {
    encoding: "utf8",
    mode: 0o600,
  });
  return profilePath;
}

export async function prepareMacosSeatbeltSandbox(
  sessionOptions: OmpSessionOptions,
  runtime: OmpRuntimePaths,
  projectMemory?: { root: string; folderId: string },
): Promise<OmpSessionOptions> {
  if (sessionOptions.executionSandbox?.kind !== "macos-seatbelt")
    return sessionOptions;
  if (process.platform !== "darwin")
    throw new Error("macOS Seatbelt is unavailable on this platform");
  const runtimeDirectory = dirname(sessionOptions.ompConfigDirectory);
  const tempDirectory = join(sessionOptions.sessionDirectory, "tmp");
  const daemon = await preparePrivateDaemonForSandbox(
    runtime.bunPath,
    sessionOptions.sessionDirectory,
  );
  const profilePath = await writeMacosSeatbeltProfile({
    mode:
      sessionOptions.sandboxMode === "read-only"
        ? "read-only"
        : "workspace-write",
    workspacePath: sessionOptions.cwd,
    runtimeDirectory,
    applicationRuntimeDirectory: sessionOptions.applicationRuntimeDirectory,
    bundledRuntimeDirectory:
      sessionOptions.bundledRuntimeDirectory ??
      runtime.runtimeDirectory ??
      dirname(runtime.bunPath),
    sessionDirectory: sessionOptions.sessionDirectory,
    tempDirectory,
    daemonEndpoint: daemon.endpoint,
    additionalReadPaths: sessionOptions.executionSandbox.additionalReadPaths,
    additionalWritePaths: projectMemory
      ? [...(sessionOptions.executionSandbox.additionalWritePaths ?? []), projectMemory.root]
      : sessionOptions.executionSandbox.additionalWritePaths,
  });
  return {
    ...sessionOptions,
    executionSandbox: {
      ...sessionOptions.executionSandbox,
      profilePath,
      tempDirectory,
      privateDaemonDirectory: daemon.directory,
    },
    bundledRuntimeDirectory:
      sessionOptions.bundledRuntimeDirectory ?? runtime.runtimeDirectory,
  };
}
