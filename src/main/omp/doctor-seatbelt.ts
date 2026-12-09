import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { MACOS_SANDBOX_EXEC } from "./macos-seatbelt.js";

export { MACOS_SANDBOX_EXEC };

export interface DoctorSeatbeltPaths {
  /** The isolated, private session directory (writable) */
  readonly sessionDirectory: string;
  /** The isolated, private temporary directory (writable) */
  readonly tempDirectory: string;
  /** The isolated, private home/config directory (writable) */
  readonly homeDirectory: string;
  /** The bundled runtime directory containing bun, omp, and extensions (read-only) */
  readonly bundledRuntimeDirectory: string;
  /** The approved snapshot evidence directory (read-only) */
  readonly evidenceDirectory: string;
  /** The local port of the model gateway; if null or undefined, outbound network is denied */
  readonly gatewayPort?: number | null;
  /** Additional read-only paths (e.g. package resources) */
  readonly additionalReadPaths?: readonly string[];
}

function sbplString(value: string): string {
  if (!isAbsolute(value) || value.includes("\0") || value.includes("\n")) {
    throw new Error("Seatbelt paths must be absolute and single-line");
  }
  return JSON.stringify(value);
}

function subpath(path: string): string {
  return `(subpath ${sbplString(path)})`;
}

/**
 * Builds the isolated Seatbelt SBPL profile for the Doctor Agent.
 *
 * Doctor agent runs with strict read-only access to approved evidence and bundled
 * runtimes. Writes are restricted exclusively to the task's private session,
 * temporary, and isolated home directory (never the user's home or shared runtime state).
 * Network is strictly constrained to the local model gateway port only,
 * without general outbound HTTP(S) or arbitrary loopback ports.
 */
export function buildDoctorSeatbeltProfile(paths: DoctorSeatbeltPaths): string {
  const readRoots = [
    "/System",
    "/usr",
    "/bin",
    "/sbin",
    "/Library/Apple",
    "/private/etc",
    paths.bundledRuntimeDirectory,
    paths.evidenceDirectory,
    paths.sessionDirectory,
    paths.tempDirectory,
    paths.homeDirectory,
    ...(paths.additionalReadPaths ?? []),
  ];

  const writableRoots = [
    paths.sessionDirectory,
    paths.tempDirectory,
    paths.homeDirectory,
  ];

  const renderedReadRoots = readRoots.map(subpath).join("\n       ");
  const renderedWritableRoots = writableRoots.map(subpath).join("\n       ");

  const networkRules = paths.gatewayPort && paths.gatewayPort > 0
    ? `(system-network)
(allow network-outbound
       (literal "/private/var/run/mDNSResponder")
       (remote tcp "localhost:${paths.gatewayPort}"))`
    : `;; No outbound network granted for offline or model-less diagnostic run
(deny network*)`;

  return `(version 1)
(deny default)

;; Apple system definitions
(import "system.sb")

(allow process-fork process-exec*)
(allow process-info* (target self))
(allow signal (target self))
(allow sysctl-read)
(allow file-read-metadata)

;; Bundled runtime and approved evidence are read-only
(allow file-read* file-map-executable
       ${renderedReadRoots})
(allow file-read* file-test-existence
       (literal "/private/var/run/resolv.conf")
       (literal "/private/var/db/dyld")
       (literal "/private/var/db/timezone")
       (literal "/private/etc/ssl/cert.pem"))

;; Seatbelt writes are strictly confined to private session, temp, and home directories
(allow file-write*
       ${renderedWritableRoots})

${networkRules}
`;
}

export async function writeDoctorSeatbeltProfile(
  paths: DoctorSeatbeltPaths,
): Promise<string> {
  await mkdir(paths.sessionDirectory, { recursive: true, mode: 0o700 });
  await mkdir(paths.tempDirectory, { recursive: true, mode: 0o700 });
  await mkdir(paths.homeDirectory, { recursive: true, mode: 0o700 });
  const profilePath = join(paths.sessionDirectory, "bosagent-doctor-seatbelt.sb");
  await writeFile(profilePath, buildDoctorSeatbeltProfile(paths), {
    encoding: "utf8",
    mode: 0o600,
  });
  return profilePath;
}
