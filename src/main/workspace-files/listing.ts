import { opendir } from "node:fs/promises";
import { posix } from "node:path";
import ignore, { type Ignore } from "ignore";
import { isDeniedReviewPath } from "../../shared/review.js";
import type { FileEntry } from "../../shared/workspace-files.js";
import { checkedPath, readBounded } from "./paths.js";

type Rule = { base: string; matcher: Ignore };
async function rulesAt(
  root: string,
  directory: string,
  inherited: Rule[],
): Promise<Rule[]> {
  const result = [...inherited];
  for (const name of [".gitignore", ".ignore"]) {
    try {
      const { bytes } = await readBounded(
        root,
        posix.join(directory, name),
        128 * 1024,
      );
      result.push({
        base: directory,
        matcher: ignore().add(bytes.toString("utf8")),
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return result;
}
function excluded(path: string, directory: boolean, rules: Rule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    const local = rule.base ? path.slice(rule.base.length + 1) : path;
    const match = rule.matcher.test(`${local}${directory ? "/" : ""}`);
    if (match.ignored) ignored = true;
    else if (match.unignored) ignored = false;
  }
  return ignored;
}
async function entriesAt(
  root: string,
  path: string,
  rules: Rule[],
  showIgnored: boolean,
): Promise<{ entries: FileEntry[]; truncated: boolean }> {
  const directory = await opendir(await checkedPath(root, path));
  const entries: FileEntry[] = [];
  let count = 0;
  let truncated = false;
  for await (const entry of directory) {
    if (++count > 20_000) {
      truncated = true;
      break;
    }
    const child = posix.join(path, entry.name);
    if (
      entry.isSymbolicLink() ||
      (!entry.isDirectory() && !entry.isFile()) ||
      isDeniedReviewPath(child)
    )
      continue;
    if (!showIgnored && excluded(child, entry.isDirectory(), rules)) continue;
    entries.push({
      path: child,
      kind: entry.isDirectory() ? "directory" : "file",
    });
  }
  entries.sort((a, b) =>
    a.kind !== b.kind
      ? a.kind === "directory"
        ? -1
        : 1
      : a.path.localeCompare(b.path),
  );
  return { entries, truncated };
}
export async function listFiles(
  root: string,
  path: string,
  showIgnored: boolean,
  offset: number,
) {
  let rules: Rule[] = [];
  if (!showIgnored) {
    rules = await rulesAt(root, "", rules);
    let parent = "";
    for (const part of path.split("/").filter(Boolean)) {
      parent = posix.join(parent, part);
      rules = await rulesAt(root, parent, rules);
    }
  }
  const result = await entriesAt(root, path, rules, showIgnored);
  return {
    entries: result.entries.slice(offset, offset + 250),
    nextOffset: offset + 250 < result.entries.length ? offset + 250 : null,
    truncated: result.truncated,
  };
}
export async function searchFiles(
  root: string,
  query: string,
  showIgnored: boolean,
  offset: number,
) {
  const queue: { path: string; rules: Rule[] }[] = [{ path: "", rules: [] }];
  const matches: FileEntry[] = [];
  const deadline = Date.now() + 2000;
  let scanned = 0;
  let truncated = false;
  while (queue.length && matches.length <= offset + 100) {
    if (Date.now() > deadline || scanned > 30_000) {
      truncated = true;
      break;
    }
    const current = queue.shift()!;
    const rules = showIgnored
      ? []
      : await rulesAt(root, current.path, current.rules);
    const listing = await entriesAt(root, current.path, rules, showIgnored);
    truncated ||= listing.truncated;
    for (const entry of listing.entries) {
      scanned++;
      if (
        posix
          .basename(entry.path)
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase())
      )
        matches.push(entry);
      if (entry.kind === "directory") {
        if (entry.path.split("/").length < 32)
          queue.push({ path: entry.path, rules });
        else truncated = true;
      }
      if (scanned > 30_000) {
        truncated = true;
        break;
      }
      if (matches.length > offset + 100) break;
    }
  }
  return {
    entries: matches.slice(offset, offset + 100),
    nextOffset: matches.length > offset + 100 ? offset + 100 : null,
    truncated,
  };
}
