import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, rename, rm } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import { AttachmentStore } from "../attachment-store";
import type { OmpDataPaths } from "./data-paths";
import type { OmpProcessManager } from "./process-manager";
import type { OmpSessionIndexStore, OmpSessionRecord } from "./session-index";
import { requireSavedSessionModel } from "./session-credentials";

/** Native OMP writes only inside its own sandbox; Main publishes the closed copy. */
export async function forkOwnedSession(input: {
  paths: OmpDataPaths;
  manager: Pick<OmpProcessManager, "request">;
  index: Pick<OmpSessionIndexStore, "create">;
  record: OmpSessionRecord;
  sessionId: string;
  entryId: string;
  position: "before" | "at";
  stop(): Promise<unknown>;
}) {
  const { paths, sessionId, record } = input;
  const modelSelection = record.modelSelection && requireSavedSessionModel(record.modelSelection);
  const newId = randomUUID();
  const directory = join(paths.sessionRoot, newId);
  const staging = join(paths.sessionRoot, sessionId, "tmp", `fork-${newId}`);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    const result = z.object({ sessionFile: z.string().min(1).max(4096) }).strict().parse(
      await input.manager.request(sessionId, {
        type: "bosagent_fork", entryId: input.entryId, position: input.position,
        sessionDirectory: staging,
      }),
    );
    const stagingInfo = await lstat(staging);
    const canonicalStaging = await realpath(staging);
    const owned = await realpath(join(paths.sessionRoot, sessionId));
    if (!stagingInfo.isDirectory() || stagingInfo.isSymbolicLink() ||
        relative(owned, canonicalStaging) !== join("tmp", `fork-${newId}`))
      throw new Error("Native fork returned a foreign staging directory");
    const info = await lstat(result.sessionFile);
    const child = relative(canonicalStaging, await realpath(result.sessionFile));
    if (!info.isFile() || info.isSymbolicLink() || !result.sessionFile.endsWith(".jsonl") ||
        !child || child.startsWith("..") || isAbsolute(child))
      throw new Error("Native fork returned a foreign session file");
    // Staging is still writable by the source. After the atomic move to Main's
    // sibling directory, verify the moved objects before cloning or indexing.
    await rename(staging, directory);
    const published = await lstat(directory);
    if (!published.isDirectory() || published.isSymbolicLink() ||
        published.dev !== stagingInfo.dev || published.ino !== stagingInfo.ino)
      throw new Error("Native fork staging directory changed during publication");
    const publishedFile = join(directory, child);
    const publishedInfo = await lstat(publishedFile);
    if (!publishedInfo.isFile() || publishedInfo.isSymbolicLink() ||
        publishedInfo.dev !== info.dev || publishedInfo.ino !== info.ino ||
        await realpath(publishedFile) !== join(await realpath(directory), child))
      throw new Error("Native fork session file changed during publication");
    await new AttachmentStore(paths.hostAttachmentDirectory).cloneSession(sessionId, newId);
    const suffix = " · 分支";
    await input.index.create({ sessionId: newId, cwd: record.cwd,
      title: `${record.title.slice(0, 120 - suffix.length)}${suffix}`,
      permissionProfile: record.permissionProfile, modelSelection });
    return { sessionId: newId };
  } catch (error) {
    // A timed-out command may still write: stop that writer before cleanup.
    await input.stop();
    await Promise.all([rm(staging, { recursive: true, force: true }),
      rm(directory, { recursive: true, force: true }),
      rm(join(paths.hostAttachmentDirectory, newId), { recursive: true, force: true })]);
    throw error;
  }
}
