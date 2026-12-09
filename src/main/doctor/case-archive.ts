import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { DOCTOR_LIMITS, DoctorOperationError, type DoctorCase } from '../../shared/doctor.js';
import { loadDoctorCases, persistDoctorCases, type PersistedDoctorFile } from './case-storage.js';

const filePattern = /^\d{16}_[a-f0-9-]{36}\.json$/;
const filename = (item: DoctorCase) => `${String(item.createdAt).padStart(16, '0')}_${item.id}.json`;
const archiveRoot = (root: string) => join(root, 'archive');

async function* entries(root: string) {
  let directory;
  try { directory = await opendir(archiveRoot(root)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw new DoctorOperationError('unavailable', undefined, { cause: error }); }
  for await (const item of directory) {
    if (!filePattern.test(item.name)) continue;
    if (!item.isFile()) throw new DoctorOperationError('unavailable');
    yield item.name;
  }
}
async function readArchived(root: string, name: string): Promise<DoctorCase> {
  const result = await loadDoctorCases(join(archiveRoot(root), name));
  const item = result.snapshot?.cases[0];
  if (result.issue || result.snapshot?.cases.length !== 1 || !item || filename(item) !== name)
    throw new DoctorOperationError('unavailable');
  return item;
}
export async function archivedDoctorCase(root: string, id: string): Promise<DoctorCase | null> {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new DoctorOperationError('invalid');
  for await (const name of entries(root)) if (name.endsWith(`_${id}.json`)) return readArchived(root, name);
  return null;
}

/** Archive before replacing the active snapshot: interruption can duplicate, never lose a record. */
export async function persistRotatingDoctorCases(root: string, casesFile: string, next: PersistedDoctorFile): Promise<PersistedDoctorFile> {
  const cases = [...next.cases];
  while (cases.length > DOCTOR_LIMITS.cases || Buffer.byteLength(JSON.stringify({ ...next, cases }, null, 2)) > DOCTOR_LIMITS.stateBytes) {
    let index = cases.length - 1;
    while (index >= 0 && cases[index]!.id === next.currentCaseId) index--;
    if (index < 0) throw new DoctorOperationError('storage_capacity');
    const item = cases[index]!;
    await persistDoctorCases(archiveRoot(root), join(archiveRoot(root), filename(item)), {
      version: 1, revision: next.revision, currentCaseId: item.id, cases: [item],
    });
    cases.splice(index, 1);
  }
  const active = { ...next, cases };
  await persistDoctorCases(root, casesFile, active);
  return active;
}

/** Bounded page memory; archived entries use timestamp/ID ordering without a second index. */
export async function doctorArchivePage(root: string, active: readonly DoctorCase[], before?: string) {
  const activeNames = new Set(active.map(filename));
  const names: string[] = [];
  for await (const name of entries(root)) {
    if (activeNames.has(name) || (before && name >= before)) continue;
    names.push(name); names.sort().reverse();
    if (names.length > DOCTOR_LIMITS.cases + 1) names.pop();
  }
  const more = names.length > DOCTOR_LIMITS.cases;
  const selected = names.slice(0, DOCTOR_LIMITS.cases);
  const cases: DoctorCase[] = [];
  for (const name of selected) cases.push(await readArchived(root, name));
  return { cases, ...(more ? { nextCursor: selected.at(-1)! } : {}) };
}
