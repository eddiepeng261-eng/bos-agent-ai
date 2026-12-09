import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { DiagnosticsFields } from "../../shared/diagnostics.js";
import {
  parseOmpRuntimeManifest,
  safeArtifactPath,
  type OmpRuntimeManifest,
} from "../../shared/omp-runtime-manifest.mjs";

export interface ResolvedOmpRuntimeResources {
  runtimeDirectory: string;
  bunPath: string;
  ompCliPath: string;
  runtimePackagePaths: string[];
  resourcePaths: string[];
  manifest: OmpRuntimeManifest;
}

class RuntimeResourceError extends Error {
  constructor(readonly reason: DiagnosticsFields["host.resolver"]["reasonCode"], message: string) {
    super(message);
    this.name = "RuntimeResourceError";
  }
}

function isWithin(parent: string, candidate: string): boolean {
  const pathFromParent = relative(parent, candidate);
  return pathFromParent === "" || (!pathFromParent.startsWith(`..${sep}`) && pathFromParent !== "..");
}

async function hashFile(path: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", chunk => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolveHash(hash.digest("hex")));
  });
}

async function verifyBundledFile(runtimeDirectory: string, artifactPath: string, expectedSha256?: string): Promise<string> {
  const expectedRoot = await realpath(runtimeDirectory);
  const bundledPath = safeArtifactPath(runtimeDirectory, artifactPath);
  const resolvedPath = await realpath(bundledPath).catch(() => null);
  if (!resolvedPath) throw new RuntimeResourceError("missing", `OMP packaged resource is missing or not a regular file: ${artifactPath}`);
  if (!isWithin(expectedRoot, resolvedPath)) throw new RuntimeResourceError("escape", `OMP resource escapes the packaged runtime directory: ${artifactPath}`);
  const info = await lstat(bundledPath);
  if (!info.isFile() || info.isSymbolicLink()) throw new RuntimeResourceError("not_regular_file", `OMP packaged resource is not a regular file: ${artifactPath}`);
  if (expectedSha256 && await hashFile(resolvedPath) !== expectedSha256) {
    throw new RuntimeResourceError("hash_mismatch", `OMP packaged resource SHA-256 mismatch: ${artifactPath}`);
  }
  return resolvedPath;
}

async function verifyBundledPackage(runtimeDirectory: string, packagePath: string, expectedName: string, expectedVersion: string): Promise<string> {
  const expectedRoot = await realpath(runtimeDirectory);
  const bundledPath = safeArtifactPath(runtimeDirectory, packagePath);
  const resolvedPath = await realpath(bundledPath).catch(() => null);
  if (!resolvedPath) throw new RuntimeResourceError("missing", `OMP runtime package is missing: ${packagePath}`);
  if (!isWithin(expectedRoot, resolvedPath)) throw new RuntimeResourceError("escape", `OMP runtime package escapes the packaged directory: ${packagePath}`);
  const info = await lstat(bundledPath);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new RuntimeResourceError("not_regular_file", `OMP runtime package is not a regular directory: ${packagePath}`);
  const packageJson = JSON.parse(await readFile(join(resolvedPath, "package.json"), "utf8"));
  if (packageJson.name !== expectedName || packageJson.version !== expectedVersion) {
    throw new RuntimeResourceError("integrity_mismatch", `OMP runtime package identity mismatch: ${packagePath}`);
  }
  return resolvedPath;
}

type ResolverFields = DiagnosticsFields["host.resolver"];
export interface ResolverDiagnosticsObserver {
  (observation: ResolverFields): void;
}

export async function resolveOmpRuntimeResources(
  resourcesPath: string,
  platform = process.platform,
  arch = process.arch,
  diagnostics?: { operationId?: string; observer?: ResolverDiagnosticsObserver },
): Promise<ResolvedOmpRuntimeResources> {
  const opId = diagnostics?.operationId ?? `resolver-${Date.now()}`;
  const report = (role: ResolverFields["role"], check: ResolverFields["check"], outcome: ResolverFields["outcome"], reasonCode?: ResolverFields["reasonCode"]) => {
    try { diagnostics?.observer?.({ operationId: opId, role, check, outcome, ...(reasonCode ? { reasonCode } : {}) }); }
    catch { /* diagnostic isolation */ }
  };
  const runtimeDirectory = await realpath(resolve(resourcesPath, "omp-runtime"));
  const manifestValue = JSON.parse(await readFile(join(runtimeDirectory, "manifest.json"), "utf8"));
  const manifest = parseOmpRuntimeManifest(manifestValue);
  const platformKey = `${platform}-${arch}`;
  const target = manifest.platforms[platformKey];
  if (!target) {
    report('resource', 'bounds', 'failed', 'unsupported_platform');
    throw new Error(`unsupported packaged OMP runtime target: ${platformKey}`);
  }

  let bunPath: string;
  try {
    bunPath = await verifyBundledFile(runtimeDirectory, target.bun.path, target.bun.sha256);
    report('bun', 'hash', 'succeeded');
  } catch (error) {
    report('bun', 'hash', 'failed', error instanceof RuntimeResourceError ? error.reason : undefined);
    throw error;
  }
  const runtimePackagePaths = await Promise.all(
    target.runtimePackages.map(async pkg => {
      try {
        const p = await verifyBundledPackage(runtimeDirectory, pkg.path, pkg.name, pkg.version);
        report('package', 'identity', 'succeeded');
        return p;
      } catch (err) {
        report('package', 'identity', 'failed', err instanceof RuntimeResourceError ? err.reason : undefined);
        throw err;
      }
    }),
  );
  const ompPackage = target.runtimePackages.find(pkg => pkg.path === manifest.omp.packageDirectory);
  if (
    !ompPackage ||
    ompPackage.name !== manifest.omp.packageName ||
    ompPackage.version !== manifest.omp.version ||
    ompPackage.integrity !== manifest.omp.packageIntegrity
  ) {
    report('package', 'identity', 'failed', 'integrity_mismatch');
    throw new Error("OMP manifest package integrity does not match the coding-agent CLI package identity");
  }
  let ompCliPath: string;
  try {
    ompCliPath = await verifyBundledFile(runtimeDirectory, manifest.omp.cliPath);
    report('cli', 'type', 'succeeded');
  } catch (error) {
    report('cli', 'type', 'failed', error instanceof RuntimeResourceError ? error.reason : undefined);
    throw error;
  }
  const finalAdaptations = new Map(manifest.adaptations.map(item => [item.path, item.resultSha256]));
  await Promise.all([...finalAdaptations].map(async ([path, hash]) => {
    try {
      const res = await verifyBundledFile(runtimeDirectory, path, hash);
      report('adaptation', 'hash', 'succeeded');
      return res;
    } catch (err) {
      report('adaptation', 'hash', 'failed', err instanceof RuntimeResourceError ? err.reason : undefined);
      throw err;
    }
  }));
  const resourcePaths = await Promise.all(
    target.resources.map(async resource => {
      try {
        const res = await verifyBundledFile(runtimeDirectory, resource.path, resource.sha256);
        report('resource', 'hash', 'succeeded');
        return res;
      } catch (err) {
        report('resource', 'hash', 'failed', err instanceof RuntimeResourceError ? err.reason : undefined);
        throw err;
      }
    }),
  );
  return { runtimeDirectory, bunPath, ompCliPath, runtimePackagePaths, resourcePaths, manifest };
}
