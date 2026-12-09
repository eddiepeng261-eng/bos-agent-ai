import { observeCaughtApplicationFailure } from '../diagnostics/application-errors.js';
import { constants } from "node:fs";
import { open, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { renameReplacingFile } from "../../infrastructure/atomic-file.js";
import { DOCTOR_LIMITS, DoctorOperationError, doctorSnapshotSchema, type DoctorCase, type DoctorSnapshot, type DoctorIssue } from "../../shared/doctor.js";
export interface PersistedDoctorFile { version: 1; revision: number; currentCaseId: string | null; cases: readonly DoctorCase[] }
export async function loadDoctorCases(casesFile: string): Promise<{ snapshot?: DoctorSnapshot; issue?: DoctorIssue }> {
    let raw: string;
    let handle;
    try {
      handle = await open(casesFile, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > DOCTOR_LIMITS.stateBytes) {
        return { issue: "corrupt" };
      }
      const buffer = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) { return { issue: "corrupt" }; }
      raw = buffer.toString("utf8", 0, offset);
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) {
        observeCaughtApplicationFailure(error);
        return { issue: "unavailable" };
      }
      return {};
    } finally {
      await handle?.close();
    }
    let record: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== "object" || Array.isArray(value)) { return { issue: "corrupt" }; }
      record = value as Record<string, unknown>;
    } catch (error) { observeCaughtApplicationFailure(error); return { issue: "corrupt" }; }
    if (record.version !== 1) { return { issue: "unsupported" }; }
    if (Object.keys(record).length !== 4) { return { issue: "corrupt" }; }
    const result = doctorSnapshotSchema.safeParse({
      revision: record.revision, currentCaseId: record.currentCaseId, cases: record.cases, capturing: false,
    });
    if (!result.success) { observeCaughtApplicationFailure(result.error); return { issue: "corrupt" }; }
    const next = result.data, ids = new Set<string>(), evidenceIds = new Set<string>();
    for (const item of next.cases) {
      if (ids.has(item.id) || evidenceIds.has(item.evidenceId) || item.revision > next.revision ||
          (item.target.kind === "application" && item.evidence.sessionRef !== null) ||
          (item.target.kind === "session" && item.evidence.sessionRef === null && !item.evidence.issues.includes("missing"))) {
        return { issue: "corrupt" };
      }
      ids.add(item.id); evidenceIds.add(item.evidenceId);
    }
    if (next.currentCaseId !== null && !ids.has(next.currentCaseId)) { return { issue: "corrupt" }; }
    return { snapshot: next };
  }

export async function persistDoctorCases(root: string, casesFile: string, nextState: PersistedDoctorFile): Promise<void> {
    const encoded = Buffer.from(JSON.stringify(nextState, null, 2), "utf8");
    if (encoded.byteLength > DOCTOR_LIMITS.stateBytes) {
      throw new DoctorOperationError("storage_capacity");
    }
    // Fixed private temp file guarantees at most one <=1MiB temp file even after SIGKILL,
    // bounding one active/archive snapshot replacement to <=2MiB headroom.
    const tempPath = join(root, ".doctor-cases-v1.tmp");

    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      await rm(tempPath, { force: true });
      const handle = await open(tempPath, "wx", 0o600);
      try {
        await handle.writeFile(encoded);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await renameReplacingFile(tempPath, casesFile);
      if (process.platform !== 'win32') {
        const directory = await open(root, 'r');
        try { await directory.sync(); } finally { await directory.close(); }
      }
    } catch (error) {
      if (error instanceof DoctorOperationError) throw error;
      throw new DoctorOperationError(["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? "") ? "storage_capacity" : "unavailable", undefined, { cause: error });
    } finally {
      await rm(tempPath, { force: true }).catch(() => {});
    }
  }
