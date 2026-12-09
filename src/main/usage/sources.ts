import {
  closeSync,
  constants,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
} from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { basename, dirname, join, resolve } from "node:path";
import type { UsageSession } from "../../shared/usage";

type Header = { id?: string; parent?: string };
export type UsageSource = {
  path: string;
  agent: string;
  session: UsageSession;
  header: Header;
};

/** Read only the native title/header prefix, never model content for ordering. */
function header(path: string): Header {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const chunk = Buffer.allocUnsafe(4096);
    let prefix = "";
    const decoder = new StringDecoder("utf8");
    for (let offset = 0; offset < 1024 * 1024; ) {
      const bytes = readSync(fd, chunk, 0, chunk.length, offset);
      if (!bytes) break;
      offset += bytes;
      prefix += decoder.write(chunk.subarray(0, bytes));
      const lines = prefix.split("\n", 3);
      for (const line of lines.slice(0, -1)) {
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (record?.type === "session" && typeof record.id === "string")
          return {
            id: record.id,
            parent:
              typeof record.parentSession === "string"
                ? record.parentSession
                : undefined,
          };
        if (record?.type !== "title") return {};
      }
      // Headerless legacy journals start directly with a message. Do not read its body.
      if (
        lines.length > 2 ||
        (lines.length === 1 &&
          !/^\s*\{\s*"type"\s*:\s*"(?:session|title)"/.test(prefix))
      )
        return {};
    }
    return {};
  } finally {
    closeSync(fd);
  }
}

export function* transcripts(
  directory: string,
): Generator<{ path: string; agent: string }> {
  const pending = [{ directory, main: true }];
  while (pending.length) {
    const current = pending.pop()!;
    try {
      if (!lstatSync(current.directory).isDirectory()) continue;
      const entries = readdirSync(current.directory, { withFileTypes: true });
      const names = new Set(
        entries
          .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
          .map((entry) => entry.name.slice(0, -6)),
      );
      // Parents precede nested artifact directories even for headerless old journals.
      for (const entry of entries) {
        if (
          entry.isFile() &&
          entry.name.endsWith(".jsonl") &&
          entry.name !== "__advisor.jsonl"
        )
          yield {
            path: join(current.directory, entry.name),
            agent: current.main ? "main" : basename(entry.name, ".jsonl"),
          };
      }
      for (const entry of entries.reverse())
        if (entry.isDirectory() && names.has(entry.name))
          pending.push({
            directory: join(current.directory, entry.name),
            main: false,
          });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

/** Parent links, not filesystem order or agent names, decide who owns copied history. */
export function usageSources(
  root: string,
  sessions: readonly UsageSession[],
): readonly UsageSource[] {
  const sources: UsageSource[] = [];
  for (const session of sessions)
    for (const file of transcripts(join(root, session.sessionId))) {
      try {
        sources.push({ ...file, session, header: header(file.path) });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  const paths = new Map(sources.map((file) => [resolve(file.path), file]));
  const layoutParent = (file: UsageSource) => {
    const stem = basename(file.path, ".jsonl");
    const dot = stem.lastIndexOf(".");
    return (
      (dot < 0
        ? undefined
        : paths.get(join(dirname(file.path), stem.slice(0, dot) + ".jsonl"))) ??
      paths.get(dirname(file.path) + ".jsonl")
    );
  };
  const ids = new Map<string, UsageSource>();
  for (const file of sources)
    if (file.header.id) {
      const previous = ids.get(file.header.id);
      const parent = layoutParent(file);
      // Artifact replicas keep the original header/parent; prefer the file beside that parent.
      const local =
        parent &&
        (file.header.parent === parent.path ||
          file.header.parent === parent.header.id);
      if (!previous || local) ids.set(file.header.id, file);
    }
  const groups = new Map<string, UsageSource[]>();
  for (const file of sources)
    if (file.header.id) {
      const group = groups.get(file.header.id) ?? [];
      group.push(file);
      groups.set(file.header.id, group);
    }
  const parentOf = (file: UsageSource) =>
    file.header.parent
      ? (paths.get(resolve(file.header.parent)) ?? ids.get(file.header.parent))
      : undefined;
  const rootOf = (file: UsageSource): UsageSource => {
    let current = file;
    for (
      let parent = layoutParent(current);
      parent;
      parent = layoutParent(current)
    )
      current = parent;
    return current;
  };
  const generation = (
    file: UsageSource,
    visited = new Set<UsageSource>(),
  ): number => {
    const root = rootOf(file);
    if (visited.has(root)) return 0;
    visited.add(root);
    const parent = parentOf(root);
    return parent && rootOf(parent) !== root
      ? 1 + generation(parent, visited)
      : 0;
  };
  // Resolve duplicate copied headers from their physical parent and fork generation.
  // Parent choices may themselves be replicas, so repeat until the lineage stabilizes.
  for (let round = 0; round < groups.size; round++) {
    let changed = false;
    for (const [id, group] of groups)
      if (group.length > 1) {
        const ordered = [...group].sort((a, b) => {
          const localA =
            parentOf(a) !== undefined && parentOf(a) === layoutParent(a);
          const localB =
            parentOf(b) !== undefined && parentOf(b) === layoutParent(b);
          return (
            Number(localB) - Number(localA) || generation(a) - generation(b)
          );
        });
        if (ids.get(id) !== ordered[0]) {
          ids.set(id, ordered[0]);
          changed = true;
        }
      }
    if (!changed) break;
  }
  const ordered: UsageSource[] = [],
    active = new Set<UsageSource>(),
    done = new Set<UsageSource>();
  const visit = (file: UsageSource) => {
    if (done.has(file)) return;
    if (active.has(file)) throw new Error("Invalid usage source ancestry");
    active.add(file);
    const parent = file.header.parent
      ? (paths.get(resolve(file.header.parent)) ?? ids.get(file.header.parent))
      : undefined;
    const canonical = file.header.id ? ids.get(file.header.id) : undefined;
    for (const dependency of [parent, layoutParent(file), canonical])
      if (dependency && dependency !== file) visit(dependency);
    active.delete(file);
    done.add(file);
    ordered.push(file);
  };
  for (const file of sources) visit(file);
  return ordered;
}
