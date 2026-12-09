import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { parseNativeSkill, readSkillFile } from "./files";

/** Match the locked OMP project roots; inspect direct Skill children, never the disk. */
export async function nativeProjectSkills(cwd: string | null) {
  const result: { root: string; name: string; enabled: boolean }[] = [];
  const seen = new Set<string>();
  let visited = 0;
  for (let current = cwd, depth = 0; current && depth < 64; depth++) {
    const roots =
      current === homedir()
        ? []
        : [
            ".bosagent/skills",
            ".claude/skills",
            ".agent/skills",
            ".agents/skills",
            ...(depth === 0
              ? [".codex/skills", ".opencode/skills", ".github/skills"]
              : []),
          ];
    for (const path of roots) {
      let directory;
      try {
        directory = await opendir(join(current, path));
      } catch (error) {
        if (
          ["ENOENT", "ENOTDIR"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          continue;
        throw new Error("Cannot inspect project Skill sources.");
      }
      for await (const child of directory) {
        if (++visited > 4096)
          throw new Error("Project Skill source count exceeds its limit.");
        if (
          child.name.startsWith(".") ||
          (!child.isDirectory() && !child.isSymbolicLink())
        )
          continue;
        try {
          const root = await realpath(join(current, path, child.name));
          if (seen.has(root)) continue;
          seen.add(root);
          const data = parseNativeSkill(
            (await readSkillFile(join(root, "SKILL.md"))).toString("utf8"),
            basename(root),
          );
          if (
            [".bosagent/skills", ".github/skills"].includes(path) &&
            !data.description
          )
            continue;
          result.push({
            root,
            name: data.name,
            enabled: data.frontmatter.enabled !== false,
          });
        } catch {
          // Unreadable or malformed instructions cannot be safely projected.
          // Full resources are validated before copying a conflicting source.
        }
      }
    }
    if (
      await lstat(join(current, ".git")).then(
        () => true,
        () => false,
      )
    )
      break;
    const parent = dirname(current);
    if (parent === current) break;
    if (depth === 63)
      throw new Error("Project Skill ancestor depth exceeds its limit.");
    current = parent;
  }
  return result.sort((a, b) => a.root.localeCompare(b.root));
}
