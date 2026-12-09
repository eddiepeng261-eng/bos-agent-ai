import { z } from "zod";
import type { UpdatePreparationFailure } from "../../shared/updates";

const key = "bosagent.update-drafts.v1";
const snapshotSchema = z.object({
  version: z.literal(1),
  values: z.record(z.string(), z.unknown()),
});
const readers = new Map<string, () => unknown>();
const draftIssueReaders = new Set<() => UpdatePreparationFailure | null>();
let recovered: Record<string, unknown> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let pageHideHandlerInstalled = false;
function recovery() {
  if (!recovered) {
    try {
      const raw = localStorage.getItem(key);
      recovered = raw ? snapshotSchema.parse(JSON.parse(raw)).values : {};
    } catch {
      recovered = {};
    }
  }
  return recovered;
}
export function restoreUpdateDraft<T>(
  name: string,
  schema: z.ZodType<T>,
  fallback: T,
): T {
  const result = schema.safeParse(recovery()[name]);
  return result.success ? result.data : fallback;
}
export function registerUpdateDraft(name: string, read: () => unknown) {
  readers.set(name, read);
  return () => {
    if (readers.get(name) === read) readers.delete(name);
  };
}
export function registerUpdateDraftIssue(read: () => UpdatePreparationFailure | null) {
  draftIssueReaders.add(read);
  return () => {
    draftIssueReaders.delete(read);
  };
}
/** Forget one recovered UI draft before its owner remounts (for example, explicit guide replay). */
export function clearRestoredUpdateDraft(name: string) {
  delete recovery()[name];
  scheduleUpdateDraftSave();
}
export function clearRestoredUpdateDrafts() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = undefined;
  recovered = {};
  localStorage.removeItem(key);
}
/** One atomic storage write. No prompt is logged. */
function writeUpdateDraftSnapshot(): UpdatePreparationFailure | null {
  let values: Record<string, unknown>;
  let raw: string;
  try {
    values = {
      ...recovery(),
      ...Object.fromEntries([...readers].map(([name, read]) => [name, read()])),
    };
    raw = JSON.stringify({ version: 1, values });
  } catch {
    return { reason: "draft_snapshot_serialize_failed" };
  }
  if (raw.length > 2_000_000) return { reason: "draft_snapshot_too_large" };
  try {
    localStorage.setItem(key, raw);
  } catch (error) {
    if (error instanceof DOMException && error.name === "QuotaExceededError")
      return { reason: "draft_storage_quota_exceeded" };
    return { reason: "draft_storage_write_failed" };
  }
  try {
    if (localStorage.getItem(key) !== raw)
      return { reason: "draft_storage_readback_mismatch" };
  } catch {
    return { reason: "draft_storage_read_failed" };
  }
  recovered = values;
  return null;
}

/** Save text even when attachments or other transient composer state cannot be recovered. */
export async function saveUpdateDrafts(): Promise<{
  saved: boolean;
  failure: UpdatePreparationFailure | null;
}> {
  const storageFailure = writeUpdateDraftSnapshot();
  if (storageFailure) return { saved: false, failure: storageFailure };
  for (const read of draftIssueReaders) {
    const failure = read();
    if (failure) return { saved: true, failure };
  }
  return { saved: true, failure: null };
}

/** Autosave is best effort so storage failures do not interrupt editing or navigation. */
export function scheduleUpdateDraftSave() {
  if (!pageHideHandlerInstalled && typeof window !== "undefined") {
    pageHideHandlerInstalled = true;
    window.addEventListener("pagehide", () => {
      if (!saveTimer) return;
      clearTimeout(saveTimer);
      saveTimer = undefined;
      writeUpdateDraftSnapshot();
    });
  }
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    writeUpdateDraftSnapshot();
  }, 300);
}
