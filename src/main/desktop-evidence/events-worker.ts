import { workerData, parentPort } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { constants, openSync, writeSync, closeSync, fsyncSync, lstatSync } from 'node:fs';
import { validateEvent } from '../../shared/diagnostics.js';
import { assertDirectory } from './files.js';
import { dirname } from 'node:path';

/** A read transaction includes WAL rows; never copy the live database files. */
export function freezeEvents(database: string, boot: string, to: number, target: string, previous: boolean) {
  assertDirectory(dirname(database));
  if (!lstatSync(database).isFile() || lstatSync(database).isSymbolicLink()) throw new Error('unsafe_database');
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2000; BEGIN;');
    const latest = db.prepare('SELECT MAX(observed_at) AS at FROM events WHERE boot=? AND observed_at<=?').get(boot, to);
    const end = previous && typeof latest?.at === 'number' ? latest.at : to;
    const rows = db.prepare('SELECT encoded FROM events WHERE boot=? AND observed_at>=? AND observed_at<=? ORDER BY seq DESC LIMIT 8192').iterate(boot, Math.max(0, end - 900_000), end);
    const lines: string[] = []; let bytes = 0, limited = false;
    for (const row of rows) {
      if (typeof row.encoded !== 'string' || Buffer.byteLength(row.encoded) > 16_384) throw new Error('invalid_event');
      const event: unknown = JSON.parse(row.encoded); validateEvent(event);
      if (event.appBootId !== boot) throw new Error('invalid_event');
      const line = `${row.encoded}\n`;
      if (bytes + Buffer.byteLength(line) > 4 * 1024 * 1024) { limited = true; break; }
      lines.push(line); bytes += Buffer.byteLength(line);
    }
    db.exec('COMMIT');
    assertDirectory(dirname(target));
    const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try { for (const line of lines.reverse()) writeSync(fd, line); fsyncSync(fd); } finally { closeSync(fd); }
    return { from: Math.max(0, end - 900_000), to: end, limited: limited || lines.length === 8192, empty: !lines.length };
  } finally { db.close(); }
}
if (parentPort && workerData) {
  try { parentPort.postMessage({ ok: true, ...freezeEvents(workerData.database, workerData.boot, workerData.to, workerData.target, workerData.previous) }); }
  catch { parentPort.postMessage({ ok: false }); }
  finally { parentPort.close(); }
}
