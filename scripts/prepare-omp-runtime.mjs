#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream, lstatSync } from "node:fs";
import { cp, chmod, lstat, mkdir, readFile, rename, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseOmpRuntimeManifest, safeArtifactPath } from "../src/shared/omp-runtime-manifest.mjs";
import { ensureBun } from "./ensure-omp-bun.mjs";
import { prepareLockedNativePackage } from "./prepare-omp-native-package.mjs";

import { OMP_HELPER_RESOURCE_PATHS } from './omp-helper-resources.mjs';
export { OMP_HELPER_RESOURCE_PATHS };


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

function platformKey(platform, arch) {
  const key = `${platform}-${arch}`;
  if (!SUPPORTED_PLATFORMS.has(key)) throw new Error(`unsupported OMP target platform: ${key}`);
  return key;
}

// Platform tokenizers use Rust target suffixes; Bun Linux resources use glibc.
function isTargetNativePackage(name, platform, arch) {
  const suffix = `-${platform}-${arch}`;
  return name.endsWith(suffix) || (platform === "darwin" && name.endsWith("-darwin-universal")) ||
    (platform === "win32" && name.endsWith(`${suffix}-msvc`)) ||
    (platform === "linux" && name.endsWith(`${suffix}-gnu`));
}

function includeRuntimePackageFile(packageName, packageRelativePath, platform, arch) {
  const path = packageRelativePath.split(sep).join("/");
  // Keep runtime TypeScript, assets and licenses. Discard declarations and
  // JS/TS debug maps, not arbitrary .map files used as runtime data.
  if (/\.d\.[cm]?ts$/.test(path)) return false;
  if (/\.(?:[cm]?js|jsx|[cm]?ts|tsx)\.map$/.test(path)) return false;
  if (packageName === "onnxruntime-node") {
    // This universal npm package carries binaries for several OS/CPU pairs.
    // Its binding.js loads only bin/napi-v6/${process.platform}/${process.arch}.
    const native = path.match(/^bin\/napi-v\d+\/([^/]+)(?:\/([^/]+))?(?:\/|$)/);
    if (native && (native[1] !== platform || (native[2] && native[2] !== arch))) return false;
  }
  return !path.split("/").includes("node_modules");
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

async function deduplicateOnnxDylib(packageDirectory, version, platform, arch, napiDirectory) {
  if (platform !== "darwin" || !/^1\.\d+\.\d+$/.test(version)) return;
  // cp preserves directory links. Never follow one back into the installed
  // dependency (or any other directory) when replacing the staged alias.
  let directory = packageDirectory;
  for (const segment of ["", "bin", napiDirectory, platform, arch]) {
    if (segment) directory = join(directory, segment);
    const info = await lstat(directory).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!info?.isDirectory() || info.isSymbolicLink()) return;
  }
  const nativeDirectory = join(packageDirectory, "bin", napiDirectory, platform, arch);
  const versionedName = `libonnxruntime.${version}.dylib`;
  const versionedPath = join(nativeDirectory, versionedName);
  const aliasPath = join(nativeDirectory, "libonnxruntime.1.dylib");
  const files = await Promise.all([versionedPath, aliasPath].map(path => lstat(path).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  })));
  // Only merge two regular, byte-identical files in the staged package. Unknown
  // layouts, existing links and different library contents stay unchanged.
  if (!files.every(info => info?.isFile())) return;
  if (await hashFile(versionedPath) !== await hashFile(aliasPath)) return;
  await rm(aliasPath);
  await symlink(versionedName, aliasPath);
}

async function verifyFile(root, artifact) {
  const sourcePath = safeArtifactPath(root, artifact.path);
  const info = await lstat(sourcePath).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink()) {
    throw new Error(`OMP runtime artifact is missing or not a regular file: ${artifact.path}`);
  }
  const actualHash = await hashFile(sourcePath);
  if (actualHash !== artifact.sha256) throw new Error(`OMP runtime artifact SHA-256 mismatch: ${artifact.path}`);
  return { sourcePath, mode: info.mode & 0o777 };
}

function resolveInstalledPackage(projectRoot, fromPackagePath, dependencyName) {
  let current = fromPackagePath;
  while (current && current !== ".") {
    const candidate = posix.basename(current) === "node_modules"
      ? posix.join(current, dependencyName)
      : posix.join(current, "node_modules", dependencyName);
    if (requirePackageDirectory(projectRoot, candidate)) return candidate;
    if (current === "node_modules") break;
    current = posix.dirname(current);
  }
  const rootCandidate = posix.join("node_modules", dependencyName);
  return requirePackageDirectory(projectRoot, rootCandidate) ? rootCandidate : null;
}

function requirePackageDirectory(projectRoot, packagePath) {
  try { const info = lstatSync(safeArtifactPath(projectRoot, packagePath)); return info.isDirectory() && !info.isSymbolicLink(); }
  catch { return false; }
}

export function parseYarnLock(contents) {
  const lines = contents.split(/\r?\n/);
  const marker = "# yarn lockfile v1";
  const autogenerated = "# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.";
  const markerIndex = lines[0] === autogenerated ? 1 : 0;
  if (lines[markerIndex] !== marker) throw new Error("OMP dependency lock must be a Yarn v1 lockfile");
  const entries = new Map();
  let selectors = [];
  let current = {};
  const flush = () => { for (const selector of selectors) entries.set(selector, current); };
  for (const line of lines) {
    if (line && !line.startsWith(" ") && !line.startsWith("#") && line.endsWith(":")) {
      flush();
      selectors = [
        ...line.slice(0, -1).matchAll(/(?:^|,\s*)(?:"([^"]+)"|([^,]+))/g),
      ].map(match => (match[1] ?? match[2]).trim());
      current = {};
    } else if (selectors.length) {
      const field = line.match(/^  (version|integrity|resolved) (.+)$/);
      if (field) current[field[1]] = field[2].startsWith('"') ? JSON.parse(field[2]) : field[2];
    }
  }
  flush();
  return entries;
}

function resolvePeerDependencySelector(lockPackages, dependencyName, installedVersion) {
  const prefix = `${dependencyName}@`;
  for (const [selector, entry] of lockPackages) {
    if (selector.startsWith(prefix) && entry.version === installedVersion) return selector;
  }
  return null;
}

function matchesTarget(values, target) {
  if (!Array.isArray(values) || values.length === 0) return true;
  if (values.includes(`!${target}`)) return false;
  const positive = values.filter(value => !value.startsWith("!"));
  return positive.length === 0 || positive.includes(target);
}

async function collectRuntimePackages(projectRoot, runtimeRoot, manifest, lockPackages, platform, arch, nativeDirectory, cacheDirectory, fetchArchive) {
  // Project helper schemas run outside the Main bundle and need their own locked dependency.
  const pending = [{ path: manifest.omp.packageDirectory, selector: `${manifest.omp.packageName}@${manifest.omp.version}` }, {path:"node_modules/zod",selector:"zod@4.6.5"}];
  const visited = new Set();
  const packages = [];
  const sources = new Map();
  const overrides = manifest.platforms[`${platform}-${arch}`].packageOverrides;
  const overrideLocks = new Map();

  while (pending.length > 0) {
    const { path: packagePath, selector, source: explicitSource, downloadLocks, overrideRoot } = pending.pop();
    if (visited.has(packagePath)) continue;
    visited.add(packagePath);
    const lockEntry = (downloadLocks ?? lockPackages).get(selector);
    if (!lockEntry || typeof lockEntry.version !== "string") {
      throw new Error(`Yarn lock is missing a pinned registry package: ${selector}`);
    }
    if (typeof lockEntry.integrity !== "string") throw new Error(`OMP package lock has no integrity for ${packagePath}`);

    // Build-only overrides and their entire closure stay in private staging.
    // They never depend on Yarn hoisting or mutate the developer's node_modules.
    const sourcePath = downloadLocks
      ? await prepareLockedNativePackage({ name: selector.slice(0, selector.lastIndexOf("@")), lock: lockEntry,
        directory: safeArtifactPath(nativeDirectory, packagePath), cacheDirectory, fetchArchive })
      : explicitSource ?? safeArtifactPath(projectRoot, packagePath);
    const sourceRelative = relative(projectRoot, sourcePath).split(sep).join("/");
    const installedParent = sourceRelative.startsWith("node_modules/") ? sourceRelative : packagePath;
    const info = await lstat(sourcePath).catch(() => null);
    if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error(`locked OMP dependency is not installed: ${packagePath}`);
    const packageJson = JSON.parse(await readFile(join(sourcePath, "package.json"), "utf8"));
    if (!matchesTarget(packageJson.os, platform) || !matchesTarget(packageJson.cpu, arch)) continue;
    if (packageJson.name !== packagePath.slice("node_modules/".length) && packagePath === manifest.omp.packageDirectory) {
      throw new Error(`installed OMP package name does not match the manifest: ${packageJson.name}`);
    }
    if (packageJson.version !== lockEntry.version) throw new Error(`installed OMP dependency version does not match the lock: ${packagePath}`);
    if (packagePath === manifest.omp.packageDirectory && lockEntry.integrity !== manifest.omp.packageIntegrity) {
      throw new Error("OMP package integrity does not match yarn.lock");
    }
    packages.push({ path: packagePath, name: packageJson.name, version: packageJson.version, integrity: lockEntry.integrity });
    sources.set(packagePath, sourcePath);

    const ordinary = packageJson.dependencies ?? {};
    const optional = packageJson.optionalDependencies ?? {};
    const peer = packageJson.peerDependencies ?? {};
    const optionalPeer = packageJson.peerDependenciesMeta ?? {};
    for (const [dependencyName, versionRange] of Object.entries({ ...ordinary, ...optional, ...peer })) {
      // OMP workers resolve Transformers' Node entry; its native backend does
      // not need the external browser/WASM package or its exclusive closure.
      if (packageJson.name === "@huggingface/transformers" && dependencyName === "onnxruntime-web") continue;
      if (typeof versionRange !== "string") throw new Error(`invalid dependency declaration in ${packagePath}: ${dependencyName}`);
      const optionalDependency = Object.hasOwn(optional, dependencyName) || optionalPeer[dependencyName]?.optional === true;
      const peerDependency = Object.hasOwn(peer, dependencyName);
      if (downloadLocks) {
        const dependencySelector = `${dependencyName}@${versionRange}`;
        if (!downloadLocks.has(dependencySelector)) throw new Error(`OMP override lock is missing dependency: ${dependencySelector}`);
        const path = dependencyName === "onnxruntime-common" && packageJson.name === "onnxruntime-node"
          ? `node_modules/${dependencyName}` : `${overrideRoot}/node_modules/${dependencyName}`;
        pending.push({ path, selector: dependencySelector, downloadLocks, overrideRoot });
        continue;
      }
      const override = overrides[dependencyName];
      if (override) {
        let pinned = overrideLocks.get(override.lockfile);
        if (!pinned) {
          const bytes = await readFile(safeArtifactPath(runtimeRoot, override.lockfile));
          if (createHash("sha256").update(bytes).digest("hex") !== override.lockfileSha256) throw new Error(`OMP override lock SHA-256 mismatch: ${override.lockfile}`);
          pinned = parseYarnLock(bytes.toString("utf8"));
          overrideLocks.set(override.lockfile, pinned);
        }
        if (!pinned.has(override.selector)) throw new Error(`OMP package override is missing from its lock: ${override.selector}`);
        const path = `node_modules/${dependencyName}`;
        pending.push({ path, selector: override.selector, downloadLocks: pinned, overrideRoot: path });
        continue;
      }
      let dependencySelector = `${dependencyName}@${versionRange}`;
      let dependencyLock = lockPackages.get(dependencySelector);
      let resolvedPath = null;

      // Yarn v1 does not necessarily retain a peer's declared range as a
      // selector. Resolve a missing peer through the version of its installed
      // package, then still require a matching pinned lock entry.
      if (!dependencyLock && peerDependency) {
        resolvedPath = resolveInstalledPackage(projectRoot, installedParent, dependencyName);
        if (resolvedPath) {
          const installedPackage = JSON.parse(await readFile(join(safeArtifactPath(projectRoot, resolvedPath), "package.json"), "utf8"));
          const installedVersion = installedPackage?.version;
          if (typeof installedVersion === "string") {
            const peerSelector = resolvePeerDependencySelector(lockPackages, dependencyName, installedVersion);
            if (peerSelector) {
              dependencySelector = peerSelector;
              dependencyLock = lockPackages.get(peerSelector);
            }
          }
        }
      }
      if (!dependencyLock) {
        if (optionalDependency && !isTargetNativePackage(dependencyName, platform, arch)) continue;
        throw new Error(`OMP dependency is missing from yarn.lock: ${dependencyName} (from ${packagePath})`);
      }
      resolvedPath ??= resolveInstalledPackage(projectRoot, installedParent, dependencyName);
      if (!resolvedPath) {
        if (optionalDependency && !isTargetNativePackage(dependencyName, platform, arch)) continue;
        if (optionalDependency && dependencyLock.resolved) {
          const path = `node_modules/${dependencyName}`;
          const source = await prepareLockedNativePackage({ name: dependencyName, lock: dependencyLock,
            directory: safeArtifactPath(nativeDirectory, path), cacheDirectory, fetchArchive });
          pending.push({ path, selector: dependencySelector, source });
          continue;
        }
        throw new Error(`locked OMP dependency is not installed: node_modules/${dependencyName}`);
      }
      const installedPath = safeArtifactPath(projectRoot, resolvedPath);
      const installed = await lstat(installedPath).catch(() => null);
      if (!installed) {
        throw new Error(`locked OMP dependency is not installed: ${resolvedPath}`);
      }
      let outputPath = installedParent !== packagePath && resolvedPath.startsWith(`${installedParent}/`)
        ? packagePath + resolvedPath.slice(installedParent.length) : resolvedPath;
      // Transformers imports common directly although it is supplied by its
      // native backend. Yarn may nest this version in the developer install;
      // expose the selected backend's exact common version at the runtime root.
      if (packageJson.name === "onnxruntime-node" && dependencyName === "onnxruntime-common") {
        outputPath = "node_modules/onnxruntime-common";
      }
      pending.push({ path: outputPath, selector: dependencySelector, source: installedPath });
    }
  }

  return { packages: packages.sort((left, right) => left.path.localeCompare(right.path)), sources };
}

async function verifyBunVersion(bunPath, expectedVersion, platform, arch) {
  if (platform !== process.platform || arch !== process.arch) return;
  const result = await execFileAsync(bunPath, ["--version"], { timeout: 10_000, windowsHide: true });
  if (result.stdout.trim() !== expectedVersion) {
    throw new Error(`fixed Bun version mismatch: expected ${expectedVersion}, got ${result.stdout.trim() || "no version output"}`);
  }
}

export async function prepareOmpRuntime({
  projectRoot = repositoryRoot,
  runtimeRoot = resolve(repositoryRoot, "runtime/omp"),
  outputDirectory = resolve(repositoryRoot, "build/omp-runtime"),
  platform = process.platform,
  arch = process.arch,
  fetchArchive = fetch,
} = {}) {
  const key = platformKey(platform, arch);
  const project = resolve(projectRoot);
  const sourceRoot = resolve(runtimeRoot);
  const sourceManifest = parseOmpRuntimeManifest(JSON.parse(await readFile(join(sourceRoot, "manifest.json"), "utf8")));
  const target = sourceManifest.platforms[key];
  if (!target) throw new Error(`OMP manifest has no resources for target ${key}`);

  const lockPath = safeArtifactPath(project, sourceManifest.omp.lockfile);
  const lockBytes = await readFile(lockPath);
  const lockHash = createHash("sha256").update(lockBytes).digest("hex");
  if (lockHash !== sourceManifest.omp.lockfileSha256) throw new Error("yarn.lock SHA-256 does not match the OMP manifest");
  const lockPackages = parseYarnLock(lockBytes.toString("utf8"));
  const ompLockEntry = lockPackages.get(`${sourceManifest.omp.packageName}@${sourceManifest.omp.version}`);
  if (ompLockEntry?.integrity !== sourceManifest.omp.packageIntegrity) throw new Error("OMP package integrity does not match yarn.lock");

  const bun = await verifyFile(sourceRoot, target.bun);
  await verifyBunVersion(bun.sourcePath, sourceManifest.omp.bunVersion, platform, arch);
  const resources = await Promise.all(target.resources.map(resource => verifyFile(sourceRoot, resource)));
  const helperResources = await Promise.all(OMP_HELPER_RESOURCE_PATHS.map(async path => {
    const source = safeArtifactPath(project, path);
    const info = await lstat(source);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("OMP helper must be a regular project resource");
    return { source, artifact: { path, sha256: await hashFile(source) } };
  }));
  const destination = resolve(outputDirectory);
  const stagingDirectory = join(dirname(destination), `.omp-runtime-staging-${randomUUID()}`);
  const packagedBunPath = platform === "win32" ? "bin/bun.exe" : "bin/bun";
  await mkdir(stagingDirectory, { recursive: true });

  let runtimePackages;
  try {
    const nativeDirectory = join(stagingDirectory, ".native-sources");
    const collected = await collectRuntimePackages(project, sourceRoot, sourceManifest, lockPackages, platform, arch,
      nativeDirectory, join(sourceRoot, "bin", ".npm-cache"), fetchArchive);
    runtimePackages = collected.packages;
    for (const { source, artifact } of helperResources) {
      const outputHelper = safeArtifactPath(stagingDirectory, artifact.path);
      await mkdir(dirname(outputHelper), { recursive: true });
      await cp(source, outputHelper);
      if (await hashFile(outputHelper) !== artifact.sha256) throw new Error("OMP helper changed during runtime preparation");
    }
    const outputBun = safeArtifactPath(stagingDirectory, packagedBunPath);
    await mkdir(dirname(outputBun), { recursive: true });
    await cp(bun.sourcePath, outputBun);
    if (process.platform !== "win32") await chmod(outputBun, bun.mode);

    for (const pkg of runtimePackages) {
      const sourcePath = collected.sources.get(pkg.path);
      const outputPath = safeArtifactPath(stagingDirectory, pkg.path);
      await mkdir(dirname(outputPath), { recursive: true });
      // Yarn may place hoisted package links under a package's node_modules.
      // Every locked dependency is copied in its own pass; skip nested install artifacts.
      await cp(sourcePath, outputPath, {
        recursive: true,
        filter: source => includeRuntimePackageFile(pkg.name, relative(sourcePath, source), platform, arch),
      });
      if (pkg.name === "onnxruntime-node") {
        const napi = (await readdir(join(outputPath, "bin"))).find(name => /^napi-v\d+$/.test(name) &&
          lstatSync(join(outputPath, "bin", name, platform, arch, "onnxruntime_binding.node"), { throwIfNoEntry: false })?.isFile());
        if (!napi) {
          throw new Error(`onnxruntime-node@${pkg.version} has no native binding for ${key}; a locked compatible package is required`);
        }
        await deduplicateOnnxDylib(outputPath, pkg.version, platform, arch, napi);
      }
    }
    await rm(nativeDirectory, { recursive: true, force: true });
    for (let index = 0; index < resources.length; index += 1) {
      const item = resources[index];
      const artifact = target.resources[index];
      const outputPath = safeArtifactPath(stagingDirectory, artifact.path);
      await mkdir(dirname(outputPath), { recursive: true });
      await cp(item.sourcePath, outputPath);
      if (process.platform !== "win32") await chmod(outputPath, item.mode);
    }

    // Adapt only the staged copy of the pinned upstream files. Any upstream
    // change requires an explicit audit and new source/result hashes.
    const adaptedResourcesByPath = new Map();
    for (const adaptation of sourceManifest.adaptations) {
      if (!runtimePackages.some(pkg => adaptation.path.startsWith(`${pkg.path}/`))) throw new Error("OMP adaptation is outside the locked runtime closure");
      const path = safeArtifactPath(stagingDirectory, adaptation.path);
      const source = await readFile(path, "utf8");
      if (await hashFile(path) !== adaptation.sourceSha256) throw new Error(`OMP adaptation source SHA-256 mismatch: ${adaptation.id}`);
      if (source.split(adaptation.before).length !== 2) throw new Error(`OMP adaptation must match exactly once: ${adaptation.id}`);
      const result = source.replace(adaptation.before, adaptation.after);
      if (createHash("sha256").update(result).digest("hex") !== adaptation.resultSha256) throw new Error(`OMP adaptation result SHA-256 mismatch: ${adaptation.id}`);
      await writeFile(path, result);
      adaptedResourcesByPath.set(adaptation.path, { path: adaptation.path, sha256: adaptation.resultSha256 });
    }
    const adaptedResources = [...adaptedResourcesByPath.values()];

    const packagedManifest = {
      schemaVersion: 3,
      omp: sourceManifest.omp,
      adaptations: sourceManifest.adaptations,
      platforms: {
        [key]: {
          bun: { path: packagedBunPath, sha256: target.bun.sha256 },
          bunArchive: target.bunArchive,
          packageOverrides: target.packageOverrides,
          resources: [...target.resources.filter(item => !adaptedResources.some(adapted => adapted.path === item.path)), ...adaptedResources, ...helperResources.map(item => item.artifact)],
          runtimePackages,
        },
      },
    };
    await writeFile(join(stagingDirectory, "manifest.json"), `${JSON.stringify(packagedManifest, null, 2)}\n`, { mode: 0o600 });
    await writeFile(join(stagingDirectory, "preparation.sha256"), await hashFile(fileURLToPath(import.meta.url)), { mode: 0o600 });
    await mkdir(dirname(destination), { recursive: true });
    await rm(destination, { recursive: true, force: true });
    await rename(stagingDirectory, destination);
  } catch (error) {
    await rm(stagingDirectory, { recursive: true, force: true });
    throw error;
  }

  return {
    target: key,
    outputDirectory: destination,
    runtimePackageCount: runtimePackages.length,
    copiedPaths: [packagedBunPath, ...runtimePackages.map(pkg => pkg.path), ...target.resources.map(resource => resource.path), ...helperResources.map(item => item.artifact.path), "manifest.json", "preparation.sha256"],
  };
}

function parseArgs(argv) {
  const options = {};
  const names = {
    "--project-root": "projectRoot",
    "--runtime-root": "runtimeRoot",
    "--output-directory": "outputDirectory",
    "--platform": "platform",
    "--arch": "arch",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!Object.hasOwn(names, flag)) throw new Error(`unknown argument: ${flag}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
    options[names[flag]] = value;
    index += 1;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  // One parsed target goes to both download and preparation. Yarn appends CLI
  // arguments only to the last command in a chained package script.
  await ensureBun({ platform: options.platform, arch: options.arch, runtimeRoot: options.runtimeRoot });
  const result = await prepareOmpRuntime(options);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
