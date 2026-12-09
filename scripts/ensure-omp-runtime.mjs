#!/usr/bin/env node

// 确保用于本地开发或预览运行的 OMP 运行时资源（build/omp-runtime/）已就绪。
// 本地开发启动（yarn dev / yarn start / yarn smoke）依赖该目录下的 manifest 及依赖闭包。
// 若已就绪则快速通过（<50ms）；若缺失或损坏则自动触发 prepareOmpRuntime 进行资源准备与校验，
// 避免开发者在全新克隆仓库或执行 clean 后因缺失 build/omp-runtime 导致启动时报 runtime-resource-missing。

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ensureBun, platformKey } from "./ensure-omp-bun.mjs";
import { OMP_HELPER_RESOURCE_PATHS, prepareOmpRuntime } from "./prepare-omp-runtime.mjs";
import {
  parseOmpRuntimeManifest,
  safeArtifactPath,
} from "../src/shared/omp-runtime-manifest.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function sha256(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

/**
 * 检查指定输出目录中的 OMP 运行时资源是否完整且与当前定时任务实现一致。
 * 校验内容包括：manifest.json 存在且可解析、schema 版本为 3、目标平台配置存在、
 * 对应平台的 Bun 可执行文件、OMP CLI 入口文件、运行时包目录及定时任务 helper 哈希匹配。
 */
export async function isRuntimePrepared({
  projectRoot = repositoryRoot,
  outputDirectory = resolve(repositoryRoot, "build/omp-runtime"),
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const key = platformKey(platform, arch);
  const runtimeDir = resolve(outputDirectory);
  const manifestPath = join(runtimeDir, "manifest.json");

  // 1. 读取并解析 manifest.json 清单
  const manifestRaw = await readFile(manifestPath, "utf8").catch(() => null);
  if (!manifestRaw) return false;
  let manifest;
  try {
    manifest = parseOmpRuntimeManifest(JSON.parse(manifestRaw));
  } catch {
    // 清单格式不符合 schema 规范或版本不匹配，视为未就绪
    return false;
  }

  // CLI adaptations are part of the runtime capability contract. A new host
  // hook must invalidate an older, otherwise structurally complete build.
  const sourceManifestRaw = await readFile(join(projectRoot, "runtime/omp/manifest.json"), "utf8").catch(() => null);
  if (!sourceManifestRaw) return false;
  try {
    const sourceManifest = parseOmpRuntimeManifest(JSON.parse(sourceManifestRaw));
    if (sourceManifest.omp.lockfileSha256 !== manifest.omp.lockfileSha256) return false;
    if (JSON.stringify(sourceManifest.adaptations) !== JSON.stringify(manifest.adaptations)) return false;
  } catch { return false; }

  // 2. 检查当前平台对应的运行配置是否存在
  const target = manifest.platforms[key];
  if (!target) return false;
  // Rebuild older prepared trees that still include the external web backend.
  if (target.runtimePackages.some(pkg => pkg.name === "onnxruntime-web")) return false;

  // File-selection changes must also invalidate an otherwise complete tree.
  const [preparation, stamp] = await Promise.all([
    readFile(new URL("./prepare-omp-runtime.mjs", import.meta.url)),
    readFile(join(runtimeDir, "preparation.sha256"), "utf8").catch(() => null),
  ]);
  if (stamp !== sha256(preparation)) return false;

  // 3. 检查固定 Bun 二进制是否在该运行时目录下存在
  const bunPath = safeArtifactPath(runtimeDir, target.bun.path);
  const bunStat = await stat(bunPath).catch(() => null);
  if (!bunStat?.isFile()) return false;

  // 4. 检查 OMP CLI 入口文件是否存在
  const cliPath = safeArtifactPath(runtimeDir, manifest.omp.cliPath);
  const cliStat = await stat(cliPath).catch(() => null);
  if (!cliStat?.isFile()) return false;

  // 5. 检查 OMP 主包目录是否存在
  const ompPackageDir = safeArtifactPath(
    runtimeDir,
    manifest.omp.packageDirectory,
  );
  const pkgStat = await stat(ompPackageDir).catch(() => null);
  if (!pkgStat?.isDirectory()) return false;

  // A structurally complete runtime can still contain an old scheduled
  // extension after the source changes. Compare the active sources and their
  // prepared copies with the hashes recorded by the runtime manifest.
  const resourceHashes = new Map(
    target.resources.map((resource) => [resource.path, resource.sha256]),
  );
  for (const resourcePath of OMP_HELPER_RESOURCE_PATHS) {
    const expectedHash = resourceHashes.get(resourcePath);
    if (!expectedHash) return false;
    const sourcePath = safeArtifactPath(projectRoot, resourcePath);
    const preparedPath = safeArtifactPath(runtimeDir, resourcePath);
    const [source, prepared] = await Promise.all([
      readFile(sourcePath).catch(() => null),
      readFile(preparedPath).catch(() => null),
    ]);
    if (
      !source ||
      !prepared ||
      sha256(source) !== expectedHash ||
      sha256(prepared) !== expectedHash
    ) {
      return false;
    }
  }

  return true;
}

/**
 * 确保 OMP 运行时完整就绪：
 * 1. 确保目标平台的固定 Bun 二进制已下载就绪（runtime/omp/bin/）；
 * 2. 检查 build/omp-runtime 是否已完整就绪；
 * 3. 若已就绪直接返回 false；若未就绪或结构损坏，自动执行 prepareOmpRuntime 并返回 true。
 */
export async function ensureOmpRuntime({
  projectRoot = repositoryRoot,
  runtimeRoot = resolve(repositoryRoot, "runtime/omp"),
  outputDirectory = resolve(repositoryRoot, "build/omp-runtime"),
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const key = platformKey(platform, arch);

  // 首先确保平台特定的 Bun 二进制在本地已就绪
  await ensureBun({ platform, arch, key });

  // 检查运行时输出目录（默认为 build/omp-runtime）是否已就绪
  if (await isRuntimePrepared({
    projectRoot,
    outputDirectory,
    platform,
    arch,
  })) {
    console.log(`OMP runtime for ${key} already present: ${outputDirectory}`);
    return false;
  }

  // 目录缺失或损坏时，自动执行完整准备流程
  console.log(
    `OMP runtime missing or incomplete at ${outputDirectory}; preparing...`,
  );
  await prepareOmpRuntime({
    projectRoot,
    runtimeRoot,
    outputDirectory,
    platform,
    arch,
  });
  console.log(
    `OMP runtime prepared successfully for ${key}: ${outputDirectory}`,
  );
  return true;
}

/**
 * 解析命令行参数，支持指定平台、架构、项目根目录及输出路径。
 */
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
    if (!Object.hasOwn(names, flag))
      throw new Error(`unknown argument: ${flag}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error(`${flag} requires a value`);
    options[names[flag]] = value;
    index += 1;
  }
  return options;
}

// 直接运行 CLI 时的入口
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await ensureOmpRuntime(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`ensure:omp-runtime failed: ${error.message}`);
    process.exit(1);
  }
}
