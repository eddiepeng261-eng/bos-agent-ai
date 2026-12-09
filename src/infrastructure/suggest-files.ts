import { readdir, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  SUGGEST_FILE_LIMIT,
  isDeniedReviewPath,
  type FileSuggestion,
} from "../shared/review";
import { gitLsFiles, isGitWorkTree } from "./git-exec";
import { resolveUnderCwd } from "./review-fs";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "release",
  "out",
  ".next",
  "coverage",
  "build",
  "vendor",
]);

function normalizeQuery(query: string): string {
  return query.trim().replaceAll("\\", "/").toLowerCase();
}

function matchesQuery(path: string, query: string): boolean {
  if (!query) return true;
  return path.toLowerCase().includes(query);
}

function parentDirs(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  const dirs: string[] = [];
  for (let index = 1; index < parts.length; index++)
    dirs.push(parts.slice(0, index).join("/"));
  return dirs;
}

async function walkFiles(
  cwd: string,
  relative: string,
  query: string,
  files: string[],
  depth: number,
): Promise<void> {
  if (files.length >= 400) return;
  const absolute = relative ? resolveUnderCwd(cwd, relative) : cwd;
  if (!absolute) return;
  let entries;
  try {
    entries = await readdir(absolute, { withFileTypes: true });
  } catch (error) {
    if (!relative) throw error;
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") && entry.name !== ".gitignore") continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const next = relative ? `${relative}/${entry.name}` : entry.name;
    if (isDeniedReviewPath(next)) continue;
    if (entry.isDirectory()) {
      if (depth >= 4) continue;
      await walkFiles(cwd, next, query, files, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;
    if (matchesQuery(next, query)) files.push(next);
  }
}

export async function suggestWorkspaceFiles(
  cwd: string,
  query = "",
): Promise<FileSuggestion[]> {
  const needle = normalizeQuery(query);
  let files: string[] = [];
  if (await isGitWorkTree(cwd)) {
    files = await gitLsFiles(cwd, needle);
    files = files.filter(
      (path) => !isDeniedReviewPath(path) && matchesQuery(path, needle),
    );
  } else {
    await walkFiles(cwd, "", needle, files, 0);
  }
  const seen = new Set<string>();
  const suggestions: FileSuggestion[] = [];
  for (const path of files) {
    if (!resolveUnderCwd(cwd, path)) continue;
    for (const dir of parentDirs(path)) {
      if (seen.has(`dir:${dir}`)) continue;
      if (needle && !matchesQuery(dir, needle) && !path.toLowerCase().startsWith(needle))
        continue;
      if (needle && !matchesQuery(dir, needle)) continue;
      seen.add(`dir:${dir}`);
      suggestions.push({ path: dir, kind: "dir" });
      if (suggestions.length >= SUGGEST_FILE_LIMIT) return suggestions;
    }
    if (seen.has(`file:${path}`)) continue;
    seen.add(`file:${path}`);
    suggestions.push({ path, kind: "file" });
    if (suggestions.length >= SUGGEST_FILE_LIMIT) return suggestions;
  }
  if (needle) {
    const exactDir = resolveUnderCwd(cwd, needle.replace(/\/+$/, ""));
    if (exactDir) {
      try {
        const info = await stat(join(cwd, needle.replace(/\/+$/, "")));
        if (info.isDirectory() && !seen.has(`dir:${needle.replace(/\/+$/, "")}`))
          suggestions.unshift({
            path: needle.replace(/\/+$/, ""),
            kind: "dir",
          });
      } catch {
        /* missing is fine */
      }
    }
  }
  return suggestions.slice(0, SUGGEST_FILE_LIMIT);
}

/** List only the immediate, readable children of a workspace directory. */
export async function listWorkspaceDirectory(
  cwd: string,
  relativeDirectory = "",
): Promise<FileSuggestion[]> {
  const absolute = relativeDirectory
    ? resolveUnderCwd(cwd, relativeDirectory)
    : cwd;
  if (!absolute || (relativeDirectory !== "" && isDeniedReviewPath(relativeDirectory)))
    throw new Error("目录路径无效或不允许读取。");
  const root = await realpath(cwd);
  const canonical = await realpath(absolute).catch(() => null);
  if (!canonical) throw new Error("目录不存在或无法读取。");
  const canonicalRelative = relative(root, canonical);
  if (
    canonicalRelative === ".." ||
    canonicalRelative.startsWith(`..${sep}`) ||
    (canonicalRelative !== "" && isDeniedReviewPath(canonicalRelative))
  )
    throw new Error("目录路径无效或不允许读取。");
  if (!(await stat(canonical).catch(() => null))?.isDirectory())
    throw new Error("该路径不是目录。");

  const entries = await readdir(canonical, { withFileTypes: true });
  return entries
    .filter((entry) => !entry.isSymbolicLink())
    .filter((entry) => {
      const path = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      return !isDeniedReviewPath(path);
    })
    .filter((entry) => entry.isDirectory() || entry.isFile())
    .sort((a, b) => {
      const kindOrder = Number(a.isFile()) - Number(b.isFile());
      return kindOrder || a.name.localeCompare(b.name);
    })
    .slice(0, 500)
    .map((entry) => ({
      path: relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name,
      kind: entry.isDirectory() ? "dir" as const : "file" as const,
    }));
}

export async function listDirectoryNames(
  cwd: string,
  relative: string,
  limit: number,
): Promise<string[] | null> {
  const absolute = resolveUnderCwd(cwd, relative);
  if (!absolute) return null;
  try {
    const info = await stat(absolute);
    if (!info.isDirectory()) return null;
    const entries = await readdir(absolute, { withFileTypes: true });
    return entries
      .filter((entry) => !SKIP_DIRS.has(entry.name) && !isDeniedReviewPath(`${relative}/${entry.name}`))
      .slice(0, limit)
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
  } catch {
    return null;
  }
}
