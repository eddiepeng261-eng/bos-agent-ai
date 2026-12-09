import { isAbsolute, relative, resolve } from "node:path";

const SUPPORTED_PLATFORMS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireString(value, field) {
  if (typeof value !== "string" || value.length === 0) throw new Error(`OMP manifest ${field} must be a non-empty string`);
  return value;
}

function requireIntegrity(value, field) {
  const integrity = requireString(value, field);
  const encoded = integrity.match(/^sha512-([A-Za-z0-9+/]+={0,2})$/)?.[1];
  if (!encoded || Buffer.from(encoded, "base64").byteLength !== 64) {
    throw new Error(`OMP manifest ${field} must be a SHA-512 npm integrity value`);
  }
  return integrity;
}

function parseArtifact(value, field) {
  if (!isRecord(value)) throw new Error(`OMP manifest ${field} must be an object`);
  const path = requireString(value.path, `${field}.path`);
  safeArtifactPath("/omp-runtime", path);
  const sha256 = requireString(value.sha256, `${field}.sha256`);
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error(`OMP manifest ${field}.sha256 must be a lowercase SHA-256 digest`);
  return { path, sha256 };
}

function parseRuntimePackage(value, field) {
  if (!isRecord(value)) throw new Error(`OMP manifest ${field} must be an object`);
  const path = requireString(value.path, `${field}.path`);
  safeArtifactPath("/omp-runtime", path);
  return {
    path,
    name: requireString(value.name, `${field}.name`),
    version: requireString(value.version, `${field}.version`),
    integrity: requireIntegrity(value.integrity, `${field}.integrity`),
  };
}

export function safeArtifactPath(root, artifactPath) {
  if (typeof artifactPath !== "string" || artifactPath.length === 0 || artifactPath.includes("\\") || isAbsolute(artifactPath)) {
    throw new Error("OMP manifest artifact path must be a relative POSIX path");
  }
  const segments = artifactPath.split("/");
  if (segments.some(segment => segment === "" || segment === "." || segment === "..")) {
    throw new Error("OMP manifest artifact path contains an unsafe segment");
  }
  const absolutePath = resolve(root, ...segments);
  const fromRoot = relative(resolve(root), absolutePath);
  if (!fromRoot || fromRoot.startsWith("..") || isAbsolute(fromRoot)) {
    throw new Error("OMP manifest artifact path escapes the runtime directory");
  }
  return absolutePath;
}

export function parseOmpRuntimeManifest(value) {
  if (!isRecord(value) || value.schemaVersion !== 3) throw new Error("unsupported OMP manifest schema version; run yarn prepare:omp");
  if (!isRecord(value.omp)) throw new Error("OMP manifest omp metadata is required");
  const omp = {
    packageName: requireString(value.omp.packageName, "omp.packageName"),
    version: requireString(value.omp.version, "omp.version"),
    packageIntegrity: requireIntegrity(value.omp.packageIntegrity, "omp.packageIntegrity"),
    sourceTag: requireString(value.omp.sourceTag, "omp.sourceTag"),
    sourceCommit: requireString(value.omp.sourceCommit, "omp.sourceCommit"),
    lockfile: requireString(value.omp.lockfile, "omp.lockfile"),
    lockfileSha256: requireString(value.omp.lockfileSha256, "omp.lockfileSha256"),
    packageDirectory: requireString(value.omp.packageDirectory, "omp.packageDirectory"),
    cliPath: requireString(value.omp.cliPath, "omp.cliPath"),
    minimumBunVersion: requireString(value.omp.minimumBunVersion, "omp.minimumBunVersion"),
    bunVersion: requireString(value.omp.bunVersion, "omp.bunVersion"),
    rpcProtocolVersion: value.omp.rpcProtocolVersion,
  };
  safeArtifactPath("/omp-runtime", omp.lockfile);
  safeArtifactPath("/omp-runtime", omp.packageDirectory);
  safeArtifactPath("/omp-runtime", omp.cliPath);
  if (!omp.cliPath.startsWith(`${omp.packageDirectory}/`)) throw new Error("OMP manifest cliPath must be inside packageDirectory");
  if (!/^[a-f0-9]{40}$/.test(omp.sourceCommit)) throw new Error("OMP manifest sourceCommit must be a 40-character commit hash");
  if (!/^[a-f0-9]{64}$/.test(omp.lockfileSha256)) throw new Error("OMP manifest lockfileSha256 must be a lowercase SHA-256 digest");
  if (!/^\d+\.\d+\.\d+$/.test(omp.minimumBunVersion) || !/^\d+\.\d+\.\d+$/.test(omp.bunVersion)) {
    throw new Error("OMP manifest Bun versions must be exact versions");
  }
  if (omp.rpcProtocolVersion !== 2) throw new Error("OMP manifest must pin RPC protocol version 2");
  if (!isRecord(value.platforms) || Object.keys(value.platforms).length === 0) {
    throw new Error("OMP manifest platforms must not be empty");
  }

  const platforms = {};
  for (const [platform, platformValue] of Object.entries(value.platforms)) {
    if (!SUPPORTED_PLATFORMS.has(platform)) throw new Error(`unsupported OMP manifest platform: ${platform}`);
    if (!isRecord(platformValue) || !Array.isArray(platformValue.resources)) {
      throw new Error(`OMP manifest platform ${platform} must include a Bun executable and resources array`);
    }
    const bun = parseArtifact(platformValue.bun, `${platform}.bun`);
    if (!isRecord(platformValue.bunArchive)) throw new Error(`OMP manifest platform ${platform}.bunArchive must be an object`);
    const archiveUrl = requireString(platformValue.bunArchive.url, `${platform}.bunArchive.url`);
    let archiveUrlParsed;
    try { archiveUrlParsed = new URL(archiveUrl); } catch { throw new Error(`OMP manifest platform ${platform}.bunArchive.url must be an absolute URL`); }
    if (archiveUrlParsed.protocol !== "https:") throw new Error(`OMP manifest platform ${platform}.bunArchive.url must use https`);
    const bunArchive = {
      url: archiveUrl,
      sha256: requireString(platformValue.bunArchive.sha256, `${platform}.bunArchive.sha256`),
      binaryPathInArchive: requireString(platformValue.bunArchive.binaryPathInArchive, `${platform}.bunArchive.binaryPathInArchive`),
    };
    if (!/^[a-f0-9]{64}$/.test(bunArchive.sha256)) throw new Error(`OMP manifest platform ${platform}.bunArchive.sha256 must be a lowercase SHA-256 digest`);
    if (bunArchive.binaryPathInArchive.includes("\\") || bunArchive.binaryPathInArchive.split("/").some(segment => segment === "" || segment === "." || segment === "..")) {
      throw new Error(`OMP manifest platform ${platform}.bunArchive.binaryPathInArchive must be a relative POSIX path`);
    }
    const resources = platformValue.resources.map((resource, index) => parseArtifact(resource, `${platform}.resources[${index}]`));
    const runtimePackages = platformValue.runtimePackages === undefined
      ? []
      : Array.isArray(platformValue.runtimePackages)
        ? platformValue.runtimePackages.map((item, index) => parseRuntimePackage(item, `${platform}.runtimePackages[${index}]`))
        : (() => { throw new Error(`OMP manifest platform ${platform}.runtimePackages must be an array`); })();
    const paths = [bun.path, ...resources.map(resource => resource.path), ...runtimePackages.map(pkg => pkg.path)];
    if (new Set(paths).size !== paths.length) throw new Error(`OMP manifest platform ${platform} contains duplicate artifact paths`);
    const packagePaths = runtimePackages.map(pkg => pkg.path);
    if (new Set(packagePaths).size !== packagePaths.length) throw new Error(`OMP manifest platform ${platform} contains duplicate runtime packages`);
    const packageOverrides = {};
    if (platformValue.packageOverrides !== undefined) {
      if (!isRecord(platformValue.packageOverrides)) throw new Error("OMP packageOverrides must be an object");
      for (const [name, override] of Object.entries(platformValue.packageOverrides)) {
        if (!/^(@[^/]+\/)?[^/]+$/.test(name) || !isRecord(override)) throw new Error("invalid OMP package override");
        const lockfile = requireString(override.lockfile, "packageOverride.lockfile");
        safeArtifactPath("/omp-runtime", lockfile);
        const lockfileSha256 = requireString(override.lockfileSha256, "packageOverride.lockfileSha256");
        if (!/^[a-f0-9]{64}$/.test(lockfileSha256)) throw new Error("OMP override lockfile must pin a lowercase SHA-256 digest");
        packageOverrides[name] = { lockfile, lockfileSha256, selector: requireString(override.selector, "packageOverride.selector") };
      }
    }
    platforms[platform] = { bun, bunArchive, resources, runtimePackages, packageOverrides };
  }
  if (!Array.isArray(value.adaptations)) throw new Error("OMP manifest adaptations are required; run yarn prepare:omp");
  const adaptations = value.adaptations.map((item, index) => {
    if (!isRecord(item)) throw new Error("OMP adaptation must be an object");
    const artifact = parseArtifact({ path: item.path, sha256: item.sourceSha256 }, `adaptations[${index}]`);
    const result = parseArtifact({ path: item.path, sha256: item.resultSha256 }, `adaptations[${index}].result`);
    if (!artifact.path.startsWith("node_modules/")) throw new Error("OMP adaptation must target a runtime package");
    return { id: requireString(item.id, "adaptation.id"), path: artifact.path,
      sourceSha256: artifact.sha256, resultSha256: result.sha256,
      before: requireString(item.before, "adaptation.before"), after: requireString(item.after, "adaptation.after") };
  });
  if (new Set(adaptations.map(item => item.id)).size !== adaptations.length) throw new Error("OMP duplicate adaptation ids");
  const adaptationHashes = new Map();
  for (const item of adaptations) {
    const previous = adaptationHashes.get(item.path);
    if (previous && previous !== item.sourceSha256) throw new Error("OMP adaptation hash chain is inconsistent");
    adaptationHashes.set(item.path, item.resultSha256);
  }
  return { schemaVersion: 3, omp, platforms, adaptations };
}
