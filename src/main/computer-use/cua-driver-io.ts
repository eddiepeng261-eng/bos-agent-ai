import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { CuaDriverFault } from "./cua-driver-errors";

// Batch observations may contain an 8 MiB screenshot encoded as base64.
const MAX_BUFFER = 12 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
type RunResult = { code: number; stdout: string; stderr: string };

export function readPid(path: string): number | null {
  try {
    const value = Number.parseInt(readFileSync(path, "utf8").trim(), 10);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function readImage(path: string): { base64: string; mimeType: "image/png" | "image/jpeg" } | null {
  try {
    const bytes = readFileSync(path);
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;
    if (bytes.subarray(0, 4).toString("hex") === "89504e47")
      return { base64: bytes.toString("base64"), mimeType: "image/png" };
    if (bytes[0] === 255 && bytes[1] === 216)
      return { base64: bytes.toString("base64"), mimeType: "image/jpeg" };
    return null;
  } catch {
    return null;
  }
}

/** Tolerant parse: the Driver may prefix telemetry notices before the JSON. */
export function parseJson(stdout: string): Record<string, unknown> | null {
  const text = stdout.trim();
  if (!text) return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function spawnDetached(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, args, {
        stdio: "ignore",
        detached: true,
        shell: false,
        windowsHide: true,
        // LaunchServices controls the app environment on macOS; direct
        // non-macOS children inherit this environment.
        env,
      });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

export function spawnOnce(
  bin: string,
  args: string[],
  input: string | null,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CuaDriverFault("CANCELLED"));
      return;
    }
    execFile(
      bin,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        shell: false,
        ...(signal ? { signal } : {}),
      },
      (error, stdout, stderr) => {
        // Exit 1 can be a complete run_steps report with a failed expectation.
        // Preserve ordinary exits; killed, aborted and spawn failures still throw.
        if (error && (typeof error.code !== "number" || error.killed || signal?.aborted)) {
          Object.assign(error, { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
          reject(error);
          return;
        }
        resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    ).stdin?.end(input ?? undefined);
  });
}
