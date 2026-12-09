import { randomUUID } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { SkillScanView, SkillCandidateView } from "../../shared/skills";
import { parseSkill, readSkillFile } from "./files";

export async function scanSkillDirectories(
  roots: readonly { path: string; source: string }[],
): Promise<SkillScanView> {
  const seen = new Set<string>(),
    candidates: SkillCandidateView[] = [],
    warnings: string[] = [];
  let visited = 0;
  const scan = async (
    path: string,
    source: string,
    depth: number,
  ): Promise<void> => {
    if (depth > 4 || ++visited > 512 || candidates.length >= 256) {
      warnings.push("Skill scan limit reached; choose a more specific folder.");
      return;
    }
    let root: string;
    try {
      root = await realpath(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        warnings.push(`Cannot read ${source}.`);
      return;
    }
    if (seen.has(root)) return;
    seen.add(root);
    if (!(await lstat(root)).isDirectory()) return;
    try {
      const bytes = await readSkillFile(join(root, "SKILL.md"));
      const data = parseSkill(bytes.toString("utf8"), basename(root));
      candidates.push({
        id: randomUUID(),
        name: data.name,
        description: data.description,
        path: root,
        source,
      });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        warnings.push(`Invalid or unreadable Skill: ${root}`);
        return;
      }
    }
    try {
      for (const entry of (await readdir(root, { withFileTypes: true })).sort(
        (a, b) => a.name.localeCompare(b.name),
      )) {
        if ([".git", "node_modules"].includes(entry.name)) continue;
        if (entry.isDirectory() || entry.isSymbolicLink())
          await scan(join(root, entry.name), source, depth + 1);
        if (visited >= 512 || candidates.length >= 256) break;
      }
    } catch {
      warnings.push(`Cannot scan ${source}.`);
    }
  };
  for (const root of roots) await scan(root.path, root.source, 0);
  return { candidates, warnings: [...new Set(warnings)] };
}
export function knownSkillRoots(project: string | null, home = homedir()) {
  const paths = [
    ".agents/skills",
    ".claude/skills",
    ".codex/skills",
    ".bosagent/skills",
    ".omp/skills",
    ".omp/agent/skills",
    ".pi/agent/skills",
  ];
  return [
    ...paths.map((path) => ({
      path: join(home, path),
      source: `User · ${path}`,
    })),
    ...(project
      ? paths.map((path) => ({
          path: join(project, path),
          source: `Project · ${path}`,
        }))
      : []),
  ];
}
