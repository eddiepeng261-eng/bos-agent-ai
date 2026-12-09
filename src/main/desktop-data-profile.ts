import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { app } from "electron";
import { renameReplacingFileSync } from "../infrastructure/atomic-file.js";
import { desktopPackageIdentity, type DesktopIdentity } from "../../scripts/desktop-identity.mjs";

export type DesktopProfileErrorCode =
  | "invalid_package_identity"
  | "invalid_data_path"
  | "edition_marker_mismatch"
  | "marker_write_failed";

/** Categorized startup profile error with no filesystem paths in its code. */
export class DesktopProfileError extends Error {
  constructor(readonly code: DesktopProfileErrorCode, message: string) {
    super(message);
    this.name = "DesktopProfileError";
  }
}

function ensureDirectory(path: string): string {
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    if (!lstatSync(path).isDirectory()) {
      throw new DesktopProfileError("invalid_data_path", "Desktop data path must be a directory");
    }
    return realpathSync(path);
  } catch (error) {
    if (error instanceof DesktopProfileError) throw error;
    throw new DesktopProfileError("invalid_data_path", "Could not prepare desktop data directory");
  }
}

function verifyMarker(file: string, identity: DesktopIdentity): boolean {
  let marker: unknown;
  try {
    if (!lstatSync(file).isFile()) {
      throw new DesktopProfileError("edition_marker_mismatch", "Invalid desktop data identity marker");
    }
    marker = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error instanceof DesktopProfileError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new DesktopProfileError("edition_marker_mismatch", "Invalid desktop data identity marker");
  }
  if (!marker || typeof marker !== "object" ||
      !("schemaVersion" in marker) || marker.schemaVersion !== 1 ||
      !("region" in marker) || marker.region !== identity.region ||
      !("environment" in marker) || marker.environment !== identity.environment) {
    throw new DesktopProfileError("edition_marker_mismatch", "Desktop data directory belongs to a different edition");
  }
  return true;
}

export function readPackagedDesktopIdentity(): DesktopIdentity {
  try {
    const metadata: unknown = JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8"));
    return desktopPackageIdentity(metadata);
  } catch {
    throw new DesktopProfileError("invalid_package_identity", "Invalid packaged desktop edition metadata");
  }
}

/** Select both paths before Chromium takes its per-userData instance lock. */
export function configurePackagedDataProfile(identity: DesktopIdentity): () => void {
  const root = ensureDirectory(join(app.getPath("appData"), identity.dataDirectoryName));
  const marker = join(root, "desktop-identity.json");
  verifyMarker(marker, identity);
  app.setPath("userData", root);
  app.setPath("sessionData", ensureDirectory(join(root, "chromium")));
  if (process.platform === "win32") app.setAppUserModelId(identity.windowsAppId);

  return () => {
    if (verifyMarker(marker, identity)) return;
    const temporary = join(root, `.desktop-identity-${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, JSON.stringify({
        schemaVersion: 1, region: identity.region, environment: identity.environment,
      }), { flag: "wx", mode: 0o600 });
      renameReplacingFileSync(temporary, marker);
    } catch {
      throw new DesktopProfileError("marker_write_failed", "Could not write desktop identity marker");
    } finally {
      try { rmSync(temporary, { force: true }); } catch { /* Best-effort cleanup */ }
    }
  };
}
