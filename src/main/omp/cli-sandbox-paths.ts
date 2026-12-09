import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return (
    path === "" ||
    (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path))
  );
}

/**
 * Return read-only roots needed by commands installed through the host PATH.
 * PATH directories expose executable entry points; recognized package-manager
 * roots expose the code and libraries behind their shims without granting
 * writes to those installations.
 */
export function cliSandboxReadPaths(
  pathValue: string | undefined,
  homeDirectory: string | undefined,
  nvmDirectory?: string,
): string[] {
  if (!pathValue) return [];

  const home =
    homeDirectory && isAbsolute(homeDirectory)
      ? resolve(homeDirectory)
      : undefined;
  const nvmRoot =
    nvmDirectory && isAbsolute(nvmDirectory)
      ? resolve(nvmDirectory)
      : home && join(home, ".nvm");
  const paths = new Set<string>();

  for (const entry of pathValue.split(delimiter)) {
    if (!entry || !isAbsolute(entry)) continue;
    const path = resolve(entry);
    // A PATH entry is not a reason to expose the whole home or filesystem root.
    if (path === sep || (home && (path === home || isWithin(path, home))))
      continue;
    paths.add(path);

    if (nvmRoot) {
      const withinNvm = relative(join(nvmRoot, "versions", "node"), path);
      const nodeSegments = withinNvm.split(sep);
      if (
        nodeSegments.length === 2 &&
        nodeSegments[0] &&
        nodeSegments[0] !== ".." &&
        nodeSegments[1] === "bin"
      ) {
        // npm global CLIs and their dependencies live beside the active Node
        // executable, not in the PATH's bin directory.
        paths.add(join(nvmRoot, "versions", "node", nodeSegments[0]));
      }
    }

    // Apple Silicon Homebrew places globally installed CLI packages outside
    // the system /usr tree. Their shims, packages, and linked libraries share
    // this prefix, which remains read-only under Seatbelt.
    if (isWithin("/opt/homebrew", path)) paths.add("/opt/homebrew");

    if (home) {
      const voltaBin = join(home, ".volta", "bin");
      const miseShims = join(home, ".local", "share", "mise", "shims");
      const asdfShims = join(home, ".asdf", "shims");
      if (isWithin(voltaBin, path)) paths.add(join(home, ".volta", "tools"));
      if (isWithin(miseShims, path))
        paths.add(join(home, ".local", "share", "mise", "installs"));
      if (isWithin(asdfShims, path)) paths.add(join(home, ".asdf", "installs"));
    }
  }

  return [...paths];
}
