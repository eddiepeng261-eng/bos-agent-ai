#!/usr/bin/env node

// Ensure the pinned OMP Bun executable exists at runtime/omp/bin/<platform-arch>/.
// Downloads the manifest-pinned release archive only when the target binary is
// missing or its SHA-256 does not match. Never falls back to a global or PATH
// Bun: the fixed binary ships with Bosagent, and a different Bun is not
// acceptable for the OMP runtime.

import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { EnvHttpProxyAgent } from "undici";
import { parseOmpRuntimeManifest } from "../src/shared/omp-runtime-manifest.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const SUPPORTED_PLATFORMS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
]);

// 生成并校验目标平台与架构标识（如 darwin-arm64）
export function platformKey(platform, arch) {
  const key = `${platform}-${arch}`;
  if (!SUPPORTED_PLATFORMS.has(key)) throw new Error(`unsupported OMP target platform: ${key}`);
  return key;
}
function parseArgs(argv) {
  let platform = process.platform;
  let arch = process.arch;
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === "--platform") {
      platform = argv[++index];
      if (!platform) throw new Error("--platform requires a value");
    } else if (flag === "--arch") {
      arch = argv[++index];
      if (!arch) throw new Error("--arch requires a value");
    } else {
      throw new Error(`unknown argument: ${flag}`);
    }
  }
  const key = `${platform}-${arch}`;
  if (!SUPPORTED_PLATFORMS.has(key)) throw new Error(`unsupported OMP target platform: ${key}`);
  return { platform, arch, key };
}

function hashFile(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", chunk => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolveHash(hash.digest("hex")));
  });
}

const TRANSIENT_DOWNLOAD_CODES = new Set([
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
  "ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "ERR_STREAM_PREMATURE_CLOSE",
]);
const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function downloadErrorChain(error) {
  const chain = [];
  for (let current = error; current && chain.length < 3; current = current.cause) chain.push(current);
  return chain;
}

function downloadErrorDetails(error) {
  // Error messages can include proxy credentials or signed redirect URLs.
  // Keep only names/codes and these known transport messages in CI output.
  const safeMessages = new Set(["fetch failed", "terminated", "other side closed"]);
  return downloadErrorChain(error).map(item => [
    /^[A-Za-z]+Error$/.test(item.name) ? item.name : "Error",
    /^[A-Z][A-Z0-9_]{0,63}$/.test(item.code) ? item.code : undefined,
    safeMessages.has(item.message) ? item.message : undefined,
  ].filter(Boolean).join(": ")).join("; cause: ");
}

/** Download the pinned archive with a deadline covering headers and body. */
export async function downloadFile(url, destination, { timeoutMs = 180_000, retryDelayMs = 1_000 } = {}) {
  const source = new URL(url);
  const safeSource = `${source.origin}${source.pathname}`;
  // Unlike bare Node fetch, this also honors Jenkins HTTP(S)_PROXY/NO_PROXY
  // without relying on a Node startup flag or the user's interactive shell.
  const dispatcher = new EnvHttpProxyAgent();
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new DOMException("Download deadline exceeded", "TimeoutError")), timeoutMs);
      let phase = "request";
      let httpStatus;
      let failure;
      try {
        const response = await fetch(url, { redirect: "follow", dispatcher, signal: controller.signal });
        if (!response.ok) {
          phase = "response headers";
          httpStatus = response.status;
          await response.body?.cancel();
          throw new Error(`HTTP ${httpStatus}`);
        }
        phase = "response body";
        // Each attempt truncates the previous partial archive. Integrity checks
        // remain in ensureBun, after the entire download has succeeded.
        await pipeline(response.body, createWriteStream(destination), { signal: controller.signal });
        return;
      } catch (error) {
        const timedOut = controller.signal.aborted;
        const retryable = httpStatus !== undefined
          ? TRANSIENT_HTTP_STATUSES.has(httpStatus)
          : timedOut || downloadErrorChain(error).some(item => TRANSIENT_DOWNLOAD_CODES.has(item.code));
        const reason = timedOut ? `TimeoutError after ${timeoutMs}ms` : downloadErrorDetails(error);
        failure = new Error(
          `OMP Bun download failed (attempt ${attempt}/3, phase: ${phase}${httpStatus === undefined ? "" : `, HTTP ${httpStatus}`}): ` +
          `${safeSource}; ${reason}`,
          { cause: error },
        );
        if (!retryable || attempt === 3) throw failure;
      } finally {
        clearTimeout(timer);
      }
      // Remove failed output before retrying; local I/O errors are not retried.
      await rm(destination, { force: true });
      const backoffMs = retryDelayMs * 2 ** (attempt - 1);
      console.error(`${failure.message}; retrying in ${backoffMs}ms.`);
      await delay(backoffMs);
    }
  } finally {
    await dispatcher.destroy();
  }
}

function extractArchive(archivePath, destinationDirectory, platform) {
  // System unzip is available on all three target platforms (Windows 10+ ships
  // tar which reads zip, but PowerShell Expand-Archive is the supported tool).
  const command = platform === "win32" ? "powershell" : "unzip";
  const args = platform === "win32"
    ? ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${destinationDirectory}' -Force`]
    : ["-q", archivePath, "-d", destinationDirectory];
  return execFileAsync(command, args, { timeout: 120_000, windowsHide: true });
}

/**
 * 确保清单锁定的固定版本 Bun 二进制存在于 runtime/omp/bin/<platform-arch>/ 下。
 * 若文件存在且 SHA-256 匹配则直接返回 false；若不存在或哈希不匹配则从官方归档下载并原子解压替换。
 */
export async function ensureBun(options = {}) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const key = options.key ?? platformKey(platform, arch);
  const runtimeRoot = options.runtimeRoot ?? join(repositoryRoot, "runtime", "omp");
  const manifestPath = join(runtimeRoot, "manifest.json");
  const binRoot = join(runtimeRoot, "bin");
  const manifest = parseOmpRuntimeManifest(JSON.parse(await readFile(manifestPath, "utf8")));
  const target = manifest.platforms[key];
  if (!target) throw new Error(`OMP manifest has no entry for ${key}; run yarn prepare:omp`);
  const binaryName = platform === "win32" ? "bun.exe" : "bun";
  const binaryPath = join(binRoot, key, binaryName);
  const expectedSha256 = target.bun.sha256;

  const existing = await stat(binaryPath).catch(() => null);
  if (existing?.isFile()) {
    const actualSha256 = await hashFile(binaryPath);
    if (actualSha256 === expectedSha256) {
      console.log(`OMP Bun ${manifest.omp.bunVersion} for ${key} already present: ${binaryPath}`);
      return false;
    }
    console.error(`OMP Bun at ${binaryPath} does not match the manifest SHA-256; re-downloading.`);
  } else {
    console.log(`OMP Bun missing at ${binaryPath}; downloading.`);
  }

  const stagingRoot = join(binRoot, `.ensure-staging-${randomUUID()}`);
  await mkdir(stagingRoot, { recursive: true });
  try {
    const archivePath = join(stagingRoot, "bun-archive.zip");
    await downloadFile(target.bunArchive.url, archivePath);
    const archiveSha256 = await hashFile(archivePath);
    if (archiveSha256 !== target.bunArchive.sha256) {
      throw new Error(
        `OMP Bun archive SHA-256 mismatch for ${key}: expected ${target.bunArchive.sha256}, got ${archiveSha256}. ` +
        "The download is corrupt or the release changed; delete runtime/omp/bin and retry on a trusted network.",
      );
    }
    const extractDirectory = join(stagingRoot, "extracted");
    await mkdir(extractDirectory, { recursive: true });
    try {
      await extractArchive(archivePath, extractDirectory, process.platform);
    } catch (error) {
      throw new Error(`OMP Bun archive extraction failed for ${key}: ${error.message}`);
    }
    const extractedBinaryPath = join(extractDirectory, ...target.bunArchive.binaryPathInArchive.split("/"));
    const extracted = await stat(extractedBinaryPath).catch(() => null);
    if (!extracted?.isFile()) {
      throw new Error(
        `OMP Bun archive for ${key} does not contain ${target.bunArchive.binaryPathInArchive}; the manifest may be stale.`,
      );
    }
    const extractedSha256 = await hashFile(extractedBinaryPath);
    if (extractedSha256 !== expectedSha256) {
      throw new Error(
        `OMP Bun binary SHA-256 mismatch for ${key}: expected ${expectedSha256}, got ${extractedSha256}. ` +
        "Refusing to install a Bun that does not match the pinned manifest.",
      );
    }
    // Write to a sibling temp file first, then rename for an atomic in-place
    // replacement; consumers never observe a partial binary.
    const tempBinaryPath = `${binaryPath}.tmp-${randomUUID()}`;
    await mkdir(dirname(binaryPath), { recursive: true });
    await rename(extractedBinaryPath, tempBinaryPath);
    if (platform !== "win32") await chmod(tempBinaryPath, 0o755);
    await rename(tempBinaryPath, binaryPath);
    console.log(`OMP Bun ${manifest.omp.bunVersion} installed for ${key}: ${binaryPath}`);
    return true;
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await ensureBun(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`ensure:omp-bun failed: ${error.message}`);
    console.error("Bosagent requires the manifest-pinned Bun; it will not use a global or PATH Bun.");
    process.exit(1);
  }
}
