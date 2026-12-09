import { mkdir } from "node:fs/promises";
import { readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

// Three call sites derive child paths from this root; all must share the
// on-disk spelling or OMP's exact-string cwd comparison rejects the session.
function canonicalCase(userDataDirectory: string): string {
  const resolved = resolve(userDataDirectory);
  try {
    const onDisk = realpathSync(resolved);
    const parent = dirname(onDisk);
    const actual = readdirSync(parent).find(name => name.toLowerCase() === basename(onDisk).toLowerCase());
    return actual ? join(parent, actual) : onDisk;
  } catch {
    return resolved;
  }
}

export interface OmpDataPaths {
  userDataRoot: string;
  ompRoot: string;
  ompConfigDirectory: string;
  ompModelsConfigPath: string;
  sessionRoot: string;
  ompPluginDirectory: string;
  ompMemoryDirectory: string;
  ompCacheDirectory: string;
  ompLogDirectory: string;
  hostRoot: string;
  customOpenAiCompatibleConnectionsPath: string;
  hostExpertDirectory: string;
  hostMarketDirectory: string;
  hostAttachmentDirectory: string;
  hostCheckpointDirectory: string;
  hostWorktreeDirectory: string;
  hostScheduledDirectory: string;
}

export function resolveOmpDataPaths(userDataDirectory: string): OmpDataPaths {
  if (!isAbsolute(userDataDirectory)) throw new Error("Electron userData directory must be absolute");
  // macOS APFS is case-insensitive: Electron derives userData from productName
  // in packaged mode ("BosAgent") and from package.json name in dev mode
  // ("bosagent"), but the on-disk directory keeps the case of its first
  // creation. OMP compares session cwds as exact strings, so every derived
  // path — worktrees, session headers, the OMP child's cwd — must use the
  // on-disk spelling, resolved once here. realpath preserves the input case,
  // so the final component is matched against the parent listing. A
  // not-yet-created root (fresh install, test fixtures) keeps the given
  // spelling; creation below uses it.
  const userDataRoot = canonicalCase(userDataDirectory);
  const ompRoot = join(userDataRoot, "runtime");
  const hostRoot = join(userDataRoot, "host");
  return {
    userDataRoot,
    ompRoot,
    ompConfigDirectory: join(ompRoot, "config"),
    ompModelsConfigPath: join(ompRoot, "config", "models.yml"),
    sessionRoot: join(ompRoot, "sessions"),
    ompPluginDirectory: join(ompRoot, "plugins"),
    ompMemoryDirectory: join(ompRoot, "memory"),
    ompCacheDirectory: join(ompRoot, "cache"),
    ompLogDirectory: join(ompRoot, "logs"),
    hostRoot,
    customOpenAiCompatibleConnectionsPath: join(hostRoot, "custom-openai-compatible-connections.json"),
    hostExpertDirectory: join(hostRoot, "experts"),
    hostMarketDirectory: join(hostRoot, "market"),
    hostAttachmentDirectory: join(hostRoot, "attachments"),
    hostCheckpointDirectory: join(hostRoot, "checkpoints"),
    hostWorktreeDirectory: join(hostRoot, "worktrees"),
    hostScheduledDirectory: join(hostRoot, "scheduled"),
  };
}

export async function createOmpDataPaths(userDataDirectory: string): Promise<OmpDataPaths> {
  const paths = resolveOmpDataPaths(userDataDirectory);
  await Promise.all([
    mkdir(paths.ompConfigDirectory, { recursive: true, mode: 0o700 }),
    mkdir(paths.sessionRoot, { recursive: true, mode: 0o700 }),
    mkdir(paths.ompPluginDirectory, { recursive: true, mode: 0o700 }),
    mkdir(paths.ompMemoryDirectory, { recursive: true, mode: 0o700 }),
    mkdir(paths.ompCacheDirectory, { recursive: true, mode: 0o700 }),
    mkdir(paths.ompLogDirectory, { recursive: true, mode: 0o700 }),
    mkdir(join(paths.ompRoot, "puppeteer"), { recursive: true, mode: 0o700 }),
    mkdir(paths.hostRoot, { recursive: true, mode: 0o700 }),
    mkdir(paths.hostExpertDirectory, { recursive: true, mode: 0o700 }),
    mkdir(paths.hostMarketDirectory, { recursive: true, mode: 0o700 }),
    mkdir(paths.hostAttachmentDirectory, { recursive: true, mode: 0o700 }),
    mkdir(paths.hostCheckpointDirectory, { recursive: true, mode: 0o700 }),
    mkdir(paths.hostWorktreeDirectory, { recursive: true, mode: 0o700 }),
    mkdir(paths.hostScheduledDirectory, { recursive: true, mode: 0o700 }),
  ]);
  return paths;
}
