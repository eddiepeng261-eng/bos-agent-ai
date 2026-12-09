/** Snapshot targets for the locked OMP write/edit schemas; never executes a patch.
 * Hashline section headers and MV match OMP's hashline-compact.md. Patch/replace
 * variants additionally expose path/edits.rename or apply_patch file headers. */
export function ompMutationPaths(name: string, raw: unknown): string[] {
  if (name !== "write" && name !== "edit") return [];
  let value = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { value = { input: raw }; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const args = value as Record<string, unknown>;
  const paths = new Set<string>();
  const add = (path: unknown) => {
    if (typeof path === "string" && path.length > 0 && path.length <= 4096 && !/[\r\n\0]/.test(path)) paths.add(path);
  };
  add(args.path);
  if (Array.isArray(args.edits)) for (const edit of args.edits) {
    if (edit && typeof edit === "object" && "rename" in edit) add(edit.rename);
  }
  if (typeof args.input === "string") for (const line of args.input.split(/\r?\n/)) {
    const header = /^\[(.+)#[a-fA-F0-9]{4}\]$/.exec(line);
    const move = /^MV (.+)$/.exec(line);
    const patch = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/.exec(line);
    add(header?.[1] ?? move?.[1] ?? patch?.[1]);
  }
  return [...paths];
}

/** Locked OMP edit variants can delete a file without a Shell command. */
export function ompMutationDeletes(name: string, raw: string): boolean {
  if (name !== "edit") return false;
  try {
    const args = JSON.parse(raw) as Record<string, unknown>;
    return Boolean(
      Array.isArray(args.edits) && args.edits.some(edit => edit?.op === "delete") ||
      typeof args.input === "string" && /^(?:\*\*\* Delete File: |REM(?:\s|$))/mu.test(args.input),
    );
  } catch {
    return false;
  }
}
