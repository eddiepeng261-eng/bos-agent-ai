import { join } from "node:path";
import { app } from "electron";
import { existsSync, mkdirSync, realpathSync } from "node:fs";

// macOS APFS is case-insensitive: the userData directory on disk may spell its
// name differently than Electron's computed path. OMP compares session workspaces
// with strict string equality, so every path derived here must use the exact
// on-disk spelling. Resolve once, lazily, and reuse everywhere.
let canonicalUserData: string | undefined;
export function userDataDirectory(): string {
  if (canonicalUserData) return canonicalUserData;
  const computed = app.getPath("userData");
  try {
    // The directory may not exist yet at first use; fall back to creating the
    // chain first, then resolving, so the on-disk case wins from the start.
    canonicalUserData = existsSync(computed)
      ? realpathSync(computed)
      : (mkdirSync(computed, { recursive: true, mode: 0o700 }),
        realpathSync(computed));
  } catch {
    canonicalUserData = computed;
  }
  return canonicalUserData;
}

// Set the unpackaged path before Electron acquires the instance lock.
export function configureDevUserData(): void {
  app.setPath("userData", join(app.getPath("appData"), "BosAgent-Local-dev"));
}
