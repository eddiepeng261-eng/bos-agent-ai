import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DIAGNOSTICS_LIMITS as L, DIAGNOSTICS_STORAGE_VERSION, DiagnosticsError, encodeEvent, isDiagnosticsId, validateEvent, type DiagnosticsEvent } from '../../shared/diagnostics';
import { assertStoredBoot, assertUuidRow } from './persistence';

export const DIAGNOSTICS_DATABASE = 'diagnostics-v1.sqlite';
const PAGE_BYTES = 4096;
const DATABASE_PAGES = 24 * 1024; // 96 MiB; WAL, SHM and maintenance share remaining 32 MiB.
const WAL_PRESSURE_BYTES = 4 * 1024 * 1024;

export interface WriterOptions { readonly root: string; readonly appBootId: string; readonly now?: () => number }
export class DiagnosticsWriter {
  readonly db: DatabaseSync;
  private readonly now: () => number;
  private closed = false;
  private readonly statements = new Map<string, StatementSync>();
  constructor(private readonly options: WriterOptions) {
    if (!isDiagnosticsId(options.appBootId)) throw new DiagnosticsError('invalid');
    this.now = options.now ?? Date.now;
    mkdirSync(options.root, { recursive: true, mode: 0o700 });
    if (lstatSync(options.root).isSymbolicLink()) throw new DiagnosticsError('invalid');
    const path = join(options.root, DIAGNOSTICS_DATABASE);
    const databaseFiles = [DIAGNOSTICS_DATABASE, `${DIAGNOSTICS_DATABASE}-wal`, `${DIAGNOSTICS_DATABASE}-shm`, `${DIAGNOSTICS_DATABASE}-journal`];
    const directories = ['boots', 'incidents', 'crashes', 'staging'];
    let initialBytes = 0;
    for (const name of readdirSync(options.root)) {
      const stat = lstatSync(join(options.root, name));
      if (stat.isSymbolicLink()) throw new DiagnosticsError('invalid');
      if (directories.includes(name) && stat.isDirectory()) continue;
      if (!databaseFiles.includes(name)) throw new DiagnosticsError('capacity', 'unexpected diagnostics entry');
      if (!stat.isFile()) throw new DiagnosticsError('invalid');
      initialBytes += Math.max(stat.size, stat.blocks * 512);
    }
    if (initialBytes > L.diskBytes) throw new DiagnosticsError('capacity');
    this.db = new DatabaseSync(path);
    try {
      // The service-owned worker alone owns this connection; readers use separate read-only connections.
      this.db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;');
      const version = Number(this.statement('PRAGMA user_version').get()!.user_version);
      if (version !== 0 && version !== DIAGNOSTICS_STORAGE_VERSION) throw new DiagnosticsError('unsupported');
      if (version === 0) {
        const tables = this.statement("SELECT name FROM sqlite_master WHERE type='table'").all();
        if (tables.length) throw new DiagnosticsError('unsupported');
        this.db.exec(`PRAGMA page_size=${PAGE_BYTES}; PRAGMA auto_vacuum=INCREMENTAL;`);
      } else {
        const tables = this.statement("SELECT name FROM sqlite_master WHERE type='table'").all();
        if (tables.length !== 4 || tables.some((row) => typeof row.name !== 'string' || !['meta', 'boots', 'events', 'coverage'].includes(row.name))) throw new DiagnosticsError('corrupt');
      }
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=256;
        PRAGMA journal_size_limit=${WAL_PRESSURE_BYTES}; PRAGMA max_page_count=${DATABASE_PAGES}; PRAGMA temp_store=MEMORY;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS boots (
          id TEXT PRIMARY KEY, opened_at INTEGER NOT NULL, sealed INTEGER NOT NULL DEFAULT 0,
          watermark INTEGER NOT NULL DEFAULT 0, purged_through INTEGER NOT NULL DEFAULT 0,
          revision INTEGER NOT NULL DEFAULT 0, cleared INTEGER NOT NULL DEFAULT 0
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS events (
          boot TEXT NOT NULL REFERENCES boots(id), seq INTEGER NOT NULL, event_id TEXT NOT NULL UNIQUE,
          observed_at INTEGER NOT NULL, session TEXT, name TEXT NOT NULL, encoded TEXT NOT NULL,
          bytes INTEGER NOT NULL, PRIMARY KEY(boot,seq)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS coverage (
          boot TEXT PRIMARY KEY REFERENCES boots(id) ON DELETE CASCADE,
          first_missing_seq INTEGER NOT NULL CHECK(first_missing_seq>0)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS events_expiry ON events(observed_at);
        PRAGMA user_version=${DIAGNOSTICS_STORAGE_VERSION};`);
      const check = this.statement('PRAGMA quick_check').all();
      if (check.length !== 1 || check[0]!.quick_check !== 'ok') throw new DiagnosticsError('corrupt');
      if (version === 0) {
        this.statement('INSERT INTO meta VALUES (?,?)').run('identity', randomUUID());
        this.statement('INSERT INTO meta VALUES (?,?)').run('cursor_secret', randomUUID());
        this.statement('INSERT INTO meta VALUES (?,?)').run('barrier', randomUUID());
      }
      for (const key of ['identity', 'cursor_secret', 'barrier']) {
        const row = this.statement('SELECT value FROM meta WHERE key=?').get(key);
        assertUuidRow(row);
      }
      const boots = this.statement('SELECT * FROM boots').all();
      if (boots.length > 256) throw new DiagnosticsError('capacity');
      for (const boot of boots) assertStoredBoot(boot);
      this.db.exec('COMMIT');
      this.maintain();
      const old = this.statement('SELECT * FROM boots WHERE id=?').get(options.appBootId);
      if (old) {
        assertStoredBoot(old);
        if (old.sealed !== 0) throw new DiagnosticsError('conflict', 'sealed boot cannot reopen');
      }
      if (!old && Number(this.statement('SELECT count(*) AS n FROM boots').get()!.n) >= 256) throw new DiagnosticsError('capacity');
      this.statement('INSERT OR IGNORE INTO boots(id,opened_at) VALUES (?,?)').run(options.appBootId, this.now());
      this.checkPhysicalCapacity();
    } catch (error) { this.db.close(); throw error; }
  }
  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      // All SQL is static and private to this class; do not let future dynamic queries grow this cache.
      if (this.statements.size >= 32) throw new DiagnosticsError('capacity');
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }
  physicalBytes(): number {
    let bytes = 0;
    for (const name of readdirSync(this.options.root)) {
      const stat = lstatSync(join(this.options.root, name));
      if (['boots', 'incidents', 'crashes', 'staging'].includes(name) && stat.isDirectory() && !stat.isSymbolicLink()) continue;
      if (!stat.isFile() || stat.isSymbolicLink()) throw new DiagnosticsError('capacity');
      bytes += Math.max(stat.size, stat.blocks * 512);
    }
    return bytes;
  }
  private checkPhysicalCapacity(): void {
    // Case files (2 MiB), task state (2 MiB), 16 reports + one temp (4.25 MiB),
    // and bounded checkpoint/metadata headroom all fit the shared 128 MiB ceiling.
    if (this.physicalBytes() > L.diskBytes - 12 * 1024 * 1024) throw new DiagnosticsError('capacity');
  }
  private checkpoint(): void {
    const status = this.statement('PRAGMA wal_checkpoint(TRUNCATE)').get()!;
    if (Number(status.busy) !== 0) {
      const wal = readdirSync(this.options.root).find((name) => name === `${DIAGNOSTICS_DATABASE}-wal`);
      if (wal && lstatSync(join(this.options.root, wal)).size >= WAL_PRESSURE_BYTES) throw new DiagnosticsError('busy');
    }
  }
  private deletePrefix(boot: string, through: number): void {
    while (true) {
      const rows = this.statement('SELECT seq FROM events WHERE boot=? AND seq<=? ORDER BY seq LIMIT 128').all(boot, through);
      if (!rows.length) return;
      const boundary = Number(rows[rows.length - 1]!.seq);
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.statement('DELETE FROM events WHERE boot=? AND seq<=?').run(boot, boundary);
        // Retention invalidates only cursors whose unread prefix disappeared.
        // Explicit scope clears still change revision and revoke every old page.
        this.statement('UPDATE boots SET purged_through=max(purged_through,?) WHERE id=?').run(boundary, boot);
        this.db.exec('COMMIT');
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch { /* SQLite can auto-rollback after I/O failure. */ }
        throw error;
      }
      this.checkpoint();
    }
  }
  /** Maintenance never creates a second database or VACUUM copy. Incremental vacuum is bounded. */
  maintain(): void {
    this.checkpoint();
    const cutoff = this.now() - L.retentionMs;
    // Prefix deletion makes retention explicit even when wall clocks move backwards.
    const expired = this.statement('SELECT boot,max(seq) AS seq FROM events WHERE observed_at<? GROUP BY boot').all(cutoff);
    for (const row of expired) this.deletePrefix(String(row.boot), Number(row.seq));
    this.statement('DELETE FROM boots WHERE opened_at<? AND id<>? AND NOT EXISTS(SELECT 1 FROM events WHERE boot=boots.id)').run(cutoff, this.options.appBootId);
    // Start capacity reclamation before main database reaches its hard 96 MiB page cap.
    let rounds = 0;
    while (Number(this.statement('PRAGMA page_count').get()!.page_count) - Number(this.statement('PRAGMA freelist_count').get()!.freelist_count) > 20 * 1024) {
      if (++rounds > 64) throw new DiagnosticsError('capacity');
      const oldest = this.statement('SELECT boot,seq FROM events ORDER BY observed_at LIMIT 512').all();
      if (!oldest.length) throw new DiagnosticsError('capacity');
      const prefixes = new Map<string, number>();
      for (const row of oldest) prefixes.set(String(row.boot), Math.max(prefixes.get(String(row.boot)) ?? 0, Number(row.seq)));
      for (const [boot, seq] of prefixes) this.deletePrefix(boot, seq);
    }
    this.db.exec('PRAGMA incremental_vacuum(256)');
    this.checkpoint(); this.checkPhysicalCapacity();
  }
  append(events: readonly DiagnosticsEvent[]): { written: number; deduplicated: number; watermark: number } {
    if (this.closed || events.length === 0 || events.length > L.batchEvents) throw new DiagnosticsError('invalid');
    let bytes = 0;
    const encoded = events.map((event) => {
      validateEvent(event);
      if (event.appBootId !== this.options.appBootId) throw new DiagnosticsError('conflict');
      const text = encodeEvent(event);
      const size = Buffer.byteLength(text);
      if (size > L.eventBytes) throw new DiagnosticsError('invalid');
      bytes += size;
      return { event, text, size };
    });
    if (bytes > L.batchBytes) throw new DiagnosticsError('invalid');
    this.maintain();
    let written = 0, deduplicated = 0;
    let committed = false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const boot = this.statement('SELECT * FROM boots WHERE id=?').get(this.options.appBootId)!;
      assertStoredBoot(boot);
      let watermark = Number(boot.watermark);
      const insert = this.statement('INSERT INTO events(boot,seq,event_id,observed_at,session,name,encoded,bytes) VALUES (?,?,?,?,?,?,?,?)');
      const existing = this.statement('SELECT encoded FROM events WHERE event_id=?');
      for (const { event, text, size } of encoded) {
        const old = existing.get(event.eventId);
        if (old) {
          if (old.encoded !== text) throw new DiagnosticsError('conflict');
          deduplicated++; continue;
        }
        if (event.eventSeq <= Number(boot.purged_through)) throw new DiagnosticsError('expired');
        if (event.eventSeq <= watermark) throw new DiagnosticsError('conflict');
        if (event.observedAt < this.now() - L.retentionMs) throw new DiagnosticsError('expired');
        insert.run(event.appBootId, event.eventSeq, event.eventId, event.observedAt, event.scope.sessionId ?? null, event.name, text, size);
        const firstMissing = event.name === 'diagnostics.loss' ? event.fields.firstSeq :
          event.name === 'provenance.gap' || (event.name === 'execution.ended' && !event.fields.inputsComplete) ? event.eventSeq : undefined;
        if (firstMissing !== undefined)
          this.statement('INSERT INTO coverage(boot,first_missing_seq) VALUES (?,?) ON CONFLICT(boot) DO UPDATE SET first_missing_seq=min(first_missing_seq,excluded.first_missing_seq)').run(event.appBootId, firstMissing);
        watermark = event.eventSeq; written++;
      }
      this.statement('UPDATE boots SET watermark=? WHERE id=?').run(watermark, this.options.appBootId);
      this.db.exec('COMMIT');
      committed = true;
      this.checkpoint(); this.checkPhysicalCapacity();
      return { written, deduplicated, watermark };
    } catch (error) {
      if (!committed) {
        try { this.db.exec('ROLLBACK'); } catch { /* Preserve the original failure after SQLite auto-rollback. */ }
      }
      throw error;
    }
  }
  clearSession(sessionId: string): void {
    if (!isDiagnosticsId(sessionId)) throw new DiagnosticsError('invalid');
    while (true) {
      const rows = this.statement('SELECT boot,seq FROM events WHERE session=? LIMIT 128').all(sessionId);
      if (!rows.length) break;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const row of rows) {
          this.statement('UPDATE boots SET revision=revision+1,cleared=1 WHERE id=?').run(String(row.boot));
          this.statement('DELETE FROM events WHERE boot=? AND seq=?').run(String(row.boot), Number(row.seq));
        }
        this.db.exec('COMMIT');
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch { /* SQLite can auto-rollback after I/O failure. */ }
        throw error;
      }
      this.checkpoint();
    }
    this.maintain();
  }
  close(seal = true): void {
    if (this.closed) return;
    try {
      // Read-only SQLite cannot create missing WAL/SHM files in a sealed root.
      // Keep WAL while online/crashed; a clean close switches the source itself
      // to rollback mode, without immutable, copies, or directory write grants.
      this.checkpoint();
      const mode = this.statement('PRAGMA journal_mode=DELETE').get();
      if (mode?.journal_mode !== 'delete') throw new DiagnosticsError('busy');
      // NORMAL commits mean written, not synced. Close explicitly requests a FULL barrier.
      this.db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE;');
      if (seal) this.statement('UPDATE boots SET sealed=1 WHERE id=?').run(this.options.appBootId);
      this.statement("UPDATE meta SET value=? WHERE key='barrier'").run(randomUUID());
      this.db.exec('COMMIT;');
    } finally { this.closed = true; this.db.close(); }
  }
}
