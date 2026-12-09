import type { ToolCardView } from "../../shared/agent";
import { PROJECT_FILE_REFERENCE_LIMIT } from "../../shared/review";

/** Hints from this turn only; the file query must still validate every target. */
export function deliveredFilePaths(tools: readonly ToolCardView[]): string[] {
  const paths = new Set<string>();
  for (const tool of tools) {
    if (tool.name !== "deliver_resources" || tool.status !== "done") continue;
    try {
      const output = JSON.parse(tool.output);
      const delivery = output?.bosagent_resource_delivery;
      if (delivery?.version !== 1 || !Array.isArray(delivery.files)) continue;
      for (const file of delivery.files) {
        if (typeof file?.path === "string" && file.path.length <= 4096) paths.add(file.path);
      }
    } catch {
      // Truncated or malformed historical output is not a path declaration.
    }
  }
  return [...paths];
}

export function fileReferencePlan(
  references: readonly string[],
  deliveredPaths: readonly string[],
  normalize: (value: string) => string | null,
) {
  const directories = new Set<string>();
  for (const reference of references) {
    const directory = reference.trim().replaceAll("\\", "/");
    if (!directory.endsWith("/")) continue;
    const probe = normalize(`${directory}__file_reference__.txt`);
    if (probe) directories.add(probe.slice(0, -"__file_reference__.txt".length));
  }
  const delivered = [...new Set(deliveredPaths.map(normalize).filter((path): path is string => !!path))];
  const targets = new Map<string, readonly string[]>();
  const candidates = new Set<string>();
  for (const reference of references) {
    const path = normalize(reference);
    if (!path || targets.has(path)) continue;
    // Only a bare filename is eligible for association. Explicit paths stay exact.
    const bare = reference.trim() === path && !path.includes("/");
    const declared = bare ? delivered.filter((target) => target.split("/").at(-1) === path) : [];
    const choices = [...new Set(declared.length ? declared : bare
      ? [path, ...[...directories].map((directory) => directory + path)] : [path])];
    const additional = choices.filter((choice) => !candidates.has(choice));
    // Never resolve from a partially validated ambiguity set when the budget is full.
    if (candidates.size + additional.length > PROJECT_FILE_REFERENCE_LIMIT) continue;
    targets.set(path, choices);
    for (const choice of choices) candidates.add(choice);
  }
  return {
    candidates: [...candidates].sort(),
    resolve(value: string, available: ReadonlySet<string>): string | null {
      const path = normalize(value);
      if (!path) return null;
      const matches = (targets.get(path) ?? []).filter((target) => available.has(target));
      return matches.length === 1 ? matches[0]! : null;
    },
  };
}
