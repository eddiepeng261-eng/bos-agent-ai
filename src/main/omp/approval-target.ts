import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, win32 } from "node:path";
import type { ToolCard } from "../../shared/agent";
import { ompMutationPaths } from "../../shared/omp-mutation-paths";
import { resolveUnderCwd } from "../../infrastructure/review-fs";
import { parseBash } from "./bash-syntax";
import { shellPathOperands } from "./shell-path-operands";

export function isCommandTool(name: string): boolean {
  return ["bash", "powershell", "run_scoped_command"].includes(name);
}

/** Reject display aliases and selectors; accept actual filesystem paths only. */
export function ordinaryMutationPath(path: unknown, cwd: string): string | null {
  if (typeof path !== "string" || !path || path !== path.trim() || /^[~@:]/u.test(path) ||
      /^\[.*#[a-f\d]{4}\]$/iu.test(path) ||
      /[\u0000-\u001f\u00a0\u2000-\u200a\u202f\u205f\u3000]/.test(path)) return null;
  if (process.platform !== "win32" && (path.includes("\\") || path.includes(":") ||
      (win32.isAbsolute(path) && !isAbsolute(path)))) return null;
  const value = isAbsolute(path) ? relative(cwd, path) : path;
  const normalized = process.platform === "win32" ? value.replaceAll("\\", "/") : value;
  if (normalized.includes(":")) return null;
  return resolveUnderCwd(cwd, normalized) ? normalized : null;
}

function under(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== ".." && !path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(path);
}

/** Main supplies the indexed project and its validated, owned execution root.
 * Canonical containment also checks the nearest existing parent of new files. */
export async function isWorkspaceApprovalTarget(
  tool: ToolCard,
  workspaceCwd: string,
  executionCwd: string,
  roots: readonly string[] = [workspaceCwd, executionCwd],
): Promise<boolean> {
  try {
    const args = JSON.parse(tool.args) as Record<string, unknown>;
    if (!args || typeof args !== "object" || Array.isArray(args)) return false;
    const inside = async (path: string, cwd: string): Promise<boolean> => {
      if (path.startsWith("~") || /[$`]/u.test(path)) return false;
      const target = resolve(cwd, path);
      if (!roots.some(root => under(root, target))) return false;
      let parent = target;
      while (true) {
        try {
          const canonical = await realpath(parent);
          return roots.some(root => under(root, canonical));
        } catch (error) {
          // Missing output files are expected; broken links and denied paths
          // must not be treated as verified parents.
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
          if (await lstat(parent).then(info => info.isSymbolicLink(), () => false)) return false;
          const next = dirname(parent);
          if (next === parent) return false;
          parent = next;
        }
      }
    };
    if (tool.name === "bash") {
      if (typeof args.command !== "string" || (args.cwd !== undefined && typeof args.cwd !== "string")) return false;
      const structure = parseBash(args.command);
      if (!structure || structure.uncertain) return false;
      let cwd = args.cwd === undefined ? executionCwd : resolve(executionCwd, args.cwd);
      if (!(await inside(cwd, executionCwd)) || !(await stat(cwd)).isDirectory()) return false;
      for (const words of structure.commands) {
        if (basename(words[0] ?? "") === "cd") {
          const path = words.filter(word => word !== "--")[1];
          if (!path || path.startsWith("-") || !(await inside(path, cwd))) return false;
          cwd = await realpath(resolve(cwd, path));
          if (!(await stat(cwd)).isDirectory()) return false;
        } else {
          const head = basename(words[0] ?? "");
          // Cleanup cannot remove the workspace itself or repository metadata.
          if (["rm", "rmdir"].includes(head)) for (const word of words.slice(1)) {
            const path = resolve(cwd, word);
            const canonical = await realpath(path).catch(() => null);
            if (roots.includes(path) || word.split(/[\\/]/).includes(".git") ||
                (canonical && (roots.includes(canonical) || canonical.split(/[\\/]/).includes(".git")))) return false;
          }
          for (const word of shellPathOperands(words)) {
            const path = word.startsWith("--") && word.includes("=") ? word.slice(word.indexOf("=") + 1) : word;
            if (/^(?:\/|\.|~)/u.test(path) && !(await inside(path, cwd))) return false;
          }
        }
      }
      for (const target of structure.redirects) if (!(await inside(target, cwd))) return false;
      return true;
    }
    const paths = ["read", "ls", "find", "grep"].includes(tool.name)
      ? [typeof args.path === "string" ? args.path : "."]
      : tool.mutationPaths ?? ompMutationPaths(tool.name, tool.args);
    return paths.length > 0 && (await Promise.all(paths.map(async path => {
      return roots.some(root => ordinaryMutationPath(path, root) !== null) &&
        await inside(path, executionCwd);
    }))).every(Boolean);
  } catch {
    return false;
  }
}

/** Trust is rechecked against Main's project membership and real directory identity. */
export async function isProjectApprovalTarget(
  tool: ToolCard, workspaceCwd: string, executionCwd: string,
  sources: readonly string[], trusted: (path: string) => Promise<boolean>,
  trustedOnly = false,
): Promise<boolean> {
  const roots: string[] = [];
  for (const source of sources) if (await trusted(source)) roots.push(source);
  if (!trustedOnly || await trusted(workspaceCwd)) roots.push(workspaceCwd, executionCwd);
  return isWorkspaceApprovalTarget(tool, workspaceCwd, executionCwd, roots);
}
