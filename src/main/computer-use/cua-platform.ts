import { existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, posix, win32 } from "node:path";

/**
 * Platform facts the Driver client must not guess: where the executable
 * actually lives, whether this process can reach an interactive desktop, and
 * how to start a daemon that stays inside that desktop session.
 *
 * Every list here is fixed. A missing fact is reported as a limit instead of
 * being filled in by a fallback that could address another user's desktop.
 */

/** Real file after resolving symlinks; the official installer links ~/.local/bin. */
export function isExecutableFile(path: string): boolean {
  try {
    const resolved = realpathSync(path);
    return existsSync(resolved) && lstatSync(resolved).isFile();
  } catch {
    return false;
  }
}

/**
 * Path rules belong to the platform being described, not to the host running
 * this code: a Windows candidate list must not be joined with POSIX rules just
 * because it is being checked on macOS.
 */
function pathRules(platform: NodeJS.Platform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

/** The executable name each platform really ships. */
export function cuaDriverBinaryName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "cua-driver.exe" : "cua-driver";
}

function homeOf(env: NodeJS.ProcessEnv): string {
  return env.HOME ?? env.USERPROFILE ?? homedir();
}

/**
 * Default install locations in the order the official installers create them.
 * The macOS app bundle comes first because only its LaunchServices identity
 * carries the TCC grants the user actually approved.
 */
export function cuaDriverCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const { join } = pathRules(platform);
  const home = homeOf(env);
  const name = cuaDriverBinaryName(platform);
  if (platform === "darwin") {
    return [
      "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
      join(home, "Applications", "CuaDriver.app", "Contents", "MacOS", "cua-driver"),
      join(home, ".local", "bin", "cua-driver"),
    ];
  }
  if (platform === "win32") {
    // install.ps1 exposes a junction at %LOCALAPPDATA%\Programs\Cua\cua-driver\bin
    // whose target lives under %USERPROFILE%\.cua-driver\packages.
    const local = env.LOCALAPPDATA;
    const candidates: string[] = [];
    if (local) {
      candidates.push(
        join(local, "Programs", "Cua", "cua-driver", "bin", name),
        // Pre-0.2.14 layout, still migrated by the installer.
        join(local, "Programs", "trycua", "cua-driver-rs", "bin", name),
      );
    }
    const profile = env.USERPROFILE ?? env.HOME;
    if (profile) candidates.push(join(profile, ".cua-driver", "packages", "current", name));
    return candidates;
  }
  // Linux links ~/.local/bin to ~/.cua-driver/packages/current.
  return [
    join(home, ".local", "bin", name),
    join(home, ".cua-driver", "packages", "current", name),
    "/usr/local/bin/cua-driver",
    "/usr/bin/cua-driver",
  ];
}

/** PATH entries, still restricted to an absolute directory of the exact name. */
function pathCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const { isAbsolute, join } = pathRules(platform);
  const name = cuaDriverBinaryName(platform);
  const found: string[] = [];
  for (const directory of (env.PATH ?? "").split(platform === "win32" ? ";" : ":")) {
    const trimmed = directory.trim();
    if (!trimmed || !isAbsolute(trimmed)) continue;
    found.push(join(trimmed, name));
  }
  return found;
}

/** Recorded path, platform defaults, then PATH; de-duplicated and name-checked. */
export function cuaDriverSearchOrder(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const { isAbsolute } = pathRules(platform);
  const recorded = env.BOSAGENT_CUA_DRIVER_PATH?.trim();
  const name = cuaDriverBinaryName(platform);
  const all = [
    ...(recorded ? [recorded] : []),
    ...cuaDriverCandidates(platform, env),
    ...pathCandidates(platform, env),
  ];
  return [...new Set(all)].filter(
    (path) => isAbsolute(path) && path.split(/[\\/]/).at(-1) === name,
  );
}

export type CuaDesktopSession = {
  /** False when this process has no interactive desktop to drive. */
  interactive: boolean;
  /** Fixed code for a refusal; never free-form Driver or OS output. */
  reasonCode?: "headless" | "session_unavailable";
  /** Display family, for user-facing copy only. */
  display?: "quartz" | "x11" | "wayland" | "win32";
};

/**
 * A graphical session is a precondition, not a guess. A Linux service unit or
 * a Windows session-0 process has no desktop of its own, so the request is
 * refused with a stated limit instead of starting against an invisible screen.
 *
 * macOS keeps its long-standing behaviour: there is always a window server for
 * the logged-in user, and the Driver reports an unusable desktop itself.
 */
export function detectCuaDesktopSession(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  seams: { exists?: (path: string) => boolean } = {},
): CuaDesktopSession {
  if (platform === "darwin") return { interactive: true, display: "quartz" };
  if (platform === "win32") {
    // Windows names the non-interactive service session "Services"; ordinary
    // logons report "Console" or "RDP-Tcp#N".
    if (/^Services$/i.test(env.SESSIONNAME ?? ""))
      return { interactive: false, reasonCode: "headless", display: "win32" };
    return { interactive: true, display: "win32" };
  }
  if (platform === "linux") {
    const wayland = Boolean(env.WAYLAND_DISPLAY);
    const x11 = Boolean(env.DISPLAY);
    if (!wayland && !x11) return { interactive: false, reasonCode: "headless", display: "x11" };
    if (wayland && !x11) return { interactive: true, display: "wayland" };
    // Without Wayland, a stale DISPLAY (ssh, sudo) points at no live socket.
    const socket = /^[^:]*:(\d+)/.exec(env.DISPLAY ?? "")?.[1];
    if (!wayland && socket) {
      const exists = seams.exists ?? existsSync;
      if (!exists(`/tmp/.X11-unix/X${socket}`))
        return { interactive: false, reasonCode: "session_unavailable", display: "x11" };
    }
    return { interactive: true, display: x11 ? "x11" : "wayland" };
  }
  return { interactive: false, reasonCode: "session_unavailable" };
}

export type CuaDaemonLaunch = {
  /** Launcher process; on macOS this is LaunchServices, never the bundle binary. */
  bin: string;
  args: string[];
  /** The platform cannot attribute the daemon to the Driver's own app identity. */
  incompatibility?: "macos_bundle_required";
};

/**
 * Fixed launcher argument list; the caller supplies the socket and pid file.
 * macOS must go through LaunchServices so the daemon inherits the CuaDriver
 * app identity the user authorized; Windows and Linux run the daemon directly
 * so it stays in this process's interactive session and never elevates.
 */
export function cuaDaemonLaunch(
  platform: NodeJS.Platform,
  bin: string,
  serveArgs: string[],
): CuaDaemonLaunch {
  if (platform !== "darwin") return { bin, args: serveArgs };
  let executable = bin;
  try {
    executable = realpathSync(bin);
  } catch {
    /* injectable test path */
  }
  const suffix = "/CuaDriver.app/Contents/MacOS/cua-driver";
  if (!executable.endsWith(suffix)) return { bin, args: serveArgs, incompatibility: "macos_bundle_required" };
  return {
    bin: "/usr/bin/open",
    args: [
      "-n",
      "-g",
      "-a",
      dirname(dirname(dirname(executable))),
      "--args",
      ...serveArgs,
      // The agent-cursor overlay is a macOS daemon feature; tune it so real
      // actions are visible and the cursor hides while the model thinks. These
      // flags stay out of the shared list so no other platform is asked to
      // interpret them.
      "--glide-ms",
      "400",
      "--dwell-ms",
      "100",
      "--idle-hide-ms",
      "2500",
    ],
  };
}

/** Only macOS holds TCC grants for the Driver's own bundle. */
export function cuaPermissionProbeSupported(platform: NodeJS.Platform): boolean {
  return platform === "darwin";
}
