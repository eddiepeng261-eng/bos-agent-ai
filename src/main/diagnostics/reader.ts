import { createHmac, timingSafeEqual } from 'node:crypto';
import { readApplicationFailures } from './failure-reader.js';
import {
  DIAGNOSTICS_LIMITS as L, DIAGNOSTICS_STORAGE_VERSION, DiagnosticsError, validateEvent, validateFilter,
  type DiagnosticsEvent, type DiagnosticsFilter, type DiagnosticsIssue,
  type DiagnosticsPage, type DiagnosticsPageRequest,
} from '../../shared/diagnostics';
import { assertStoredBoot, assertStoredEvent, assertStoredRecord, assertUuidRow } from './persistence';
import { sharedDiagnosticsReadSchema, sharedDiagnosticsResultSchema,
  type SharedDiagnosticsRead, type SharedDiagnosticsResult } from '../../shared/diagnostics-ui';

export interface DiagnosticsReadStatement {
  get(...params: (string | number)[]): unknown;
  all(...params: (string | number)[]): unknown[];
}
export interface DiagnosticsReadDatabase {
  prepare(sql: string): DiagnosticsReadStatement;
  exec(sql: string): unknown;
  close(): void;
}
interface Cursor {
  version: 1; identity: string; filter: DiagnosticsFilter; watermark: number;
  after: number; revision: number; expires: number;
  /** Absent in cursors signed before bounded tail export; then `oldest` applies. */
  direction?: 'oldest' | 'newest';
}

/** Shared by Electron reader worker and Bun's read-only SQLite adapter. Never immutable on a live/crashed DB. */
export class DiagnosticsReader {
  private readonly identity: string;
  private readonly secret: string;
  constructor(private readonly db: DiagnosticsReadDatabase, private readonly now: () => number = Date.now) {
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=100; PRAGMA trusted_schema=OFF;');
      const version = db.prepare('PRAGMA user_version').get();
      assertStoredRecord(version);
      if (version.user_version !== DIAGNOSTICS_STORAGE_VERSION) throw new DiagnosticsError('unsupported');
      const identity = db.prepare("SELECT value FROM meta WHERE key='identity'").get();
      const secret = db.prepare("SELECT value FROM meta WHERE key='cursor_secret'").get();
      assertUuidRow(identity); assertUuidRow(secret);
      this.identity = identity.value; this.secret = secret.value;
    } catch (error) {
      db.close();
      if (error instanceof DiagnosticsError) throw error;
      throw new DiagnosticsError('corrupt');
    }
  }
  /** Bounded catalog queries execute only on the reader worker, never on Electron Main. */
  catalog(input: SharedDiagnosticsRead): SharedDiagnosticsResult {
    const request = sharedDiagnosticsReadSchema.parse(input);
    if (request.action === 'events') {
      const page = this.page({ filter: { appBootId: request.appBootId,
        sessionId: request.sessionId, name: request.name, from: request.from,
        to: request.to, authorizationRevision: 0 }, watermark: request.watermark, cursor: request.cursor,
        ...(request.direction ? { direction: request.direction } : {}) });
      return sharedDiagnosticsResultSchema.parse({ action: 'events', ...page });
    }
    this.db.exec('BEGIN');
    try {
      let result: SharedDiagnosticsResult;
      if (request.action === 'failures') {
        result = readApplicationFailures(this.db, request, this.now());
      } else if (request.action === 'boots') {
        const rows = this.db.prepare('SELECT * FROM boots ORDER BY opened_at DESC, id LIMIT 257').all();
        if (rows.length > 256) throw new DiagnosticsError('capacity');
        const boots = rows.map((row) => {
          assertStoredBoot(row);
          const issues: DiagnosticsIssue[] = [];
          if (!row.sealed) issues.push('unsealed');
          if (row.purged_through > 0) issues.push('expired');
          if (row.cleared) issues.push('cleared');
          const coverage = this.db.prepare('SELECT first_missing_seq FROM coverage WHERE boot=?').get(row.id);
          if (coverage != null) {
            assertStoredRecord(coverage);
            if (typeof coverage.first_missing_seq !== 'number' || !Number.isSafeInteger(coverage.first_missing_seq) ||
              coverage.first_missing_seq < 1 || coverage.first_missing_seq > row.watermark) throw new DiagnosticsError('corrupt');
            issues.push('missing');
          }
          return { appBootId: row.id, openedAt: row.opened_at, watermark: row.watermark,
            sealed: Boolean(row.sealed), revision: row.revision, issues };
        });
        result = { action: 'boots', boots };
      } else {
        const boot = this.db.prepare('SELECT * FROM boots WHERE id=?').get(request.appBootId);
        if (boot == null) throw new DiagnosticsError('missing');
        assertStoredBoot(boot);
        if (request.watermark > boot.watermark) throw new DiagnosticsError('invalid');
        const rows = this.db.prepare('SELECT DISTINCT session FROM events WHERE boot=? AND seq<=? AND session IS NOT NULL AND session>? ORDER BY session LIMIT 101')
          .all(request.appBootId, request.watermark, request.afterSessionId ?? '');
        const sessionIds = rows.map((row) => {
          assertStoredRecord(row);
          if (typeof row.session !== 'string') throw new DiagnosticsError('corrupt');
          return row.session;
        });
        const hasMore = sessionIds.length > 100;
        if (hasMore) sessionIds.pop();
        result = { action: 'sessions', appBootId: request.appBootId, watermark: request.watermark,
          sessionIds, ...(hasMore ? { nextSessionId: sessionIds[sessionIds.length - 1] } : {}) };
      }
      const parsed = sharedDiagnosticsResultSchema.parse(result);
      this.db.exec('COMMIT');
      return parsed;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private cursor(state: Cursor): string {
    const body = Buffer.from(JSON.stringify(state)).toString('base64url');
    return `${body}.${createHmac('sha256', this.secret).update(body).digest('base64url')}`;
  }
  private parseCursor(text: string, filter: DiagnosticsFilter): Cursor {
    if (text.length > 4096) throw new DiagnosticsError('invalid');
    const [body, signature, extra] = text.split('.');
    if (!body || !signature || extra !== undefined) throw new DiagnosticsError('invalid');
    const expected = createHmac('sha256', this.secret).update(body).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new DiagnosticsError('invalid');
    let state: unknown;
    try { state = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); }
    catch { throw new DiagnosticsError('invalid'); }
    assertStoredRecord(state); validateFilter(state.filter);
    if (state.version !== 1 || state.identity !== this.identity ||
      JSON.stringify(state.filter) !== JSON.stringify(filter)) throw new DiagnosticsError('invalid');
    for (const key of ['watermark', 'after', 'revision', 'expires']) {
      if (typeof state[key] !== 'number' || !Number.isSafeInteger(state[key]) || Number(state[key]) < 0) throw new DiagnosticsError('invalid');
    }
    if (Number(state.after) > Number(state.watermark)) throw new DiagnosticsError('invalid');
    if (state.direction !== undefined && state.direction !== 'oldest' && state.direction !== 'newest') throw new DiagnosticsError('invalid');
    if (Number(state.expires) < this.now()) throw new DiagnosticsError('expired');
    return { version: 1, identity: state.identity, filter: state.filter, watermark: Number(state.watermark),
      after: Number(state.after), revision: Number(state.revision), expires: Number(state.expires),
      direction: state.direction };
  }
  page(request: DiagnosticsPageRequest): DiagnosticsPage {
    validateFilter(request.filter);
    // Normalize before signing so caller property insertion order never changes a query identity.
    const filter: DiagnosticsFilter = { appBootId: request.filter.appBootId,
      sessionId: request.filter.sessionId, name: request.filter.name,
      from: request.filter.from, to: request.filter.to, authorizationRevision: request.filter.authorizationRevision };
    const prior = request.cursor ? this.parseCursor(request.cursor, filter) : undefined;
    const direction = prior?.direction ?? request.direction ?? 'oldest';
    if (prior && request.direction !== undefined && request.direction !== direction)
      throw new DiagnosticsError('invalid');
    if (request.watermark !== undefined) {
      if (typeof request.watermark !== 'number' || !Number.isSafeInteger(request.watermark) || request.watermark < 0) throw new DiagnosticsError('invalid');
      if (prior && prior.watermark !== request.watermark) throw new DiagnosticsError('invalid');
    }
    this.db.exec('BEGIN');
    try {
      const boot = this.db.prepare('SELECT * FROM boots WHERE id=?').get(filter.appBootId);
      if (boot === undefined || boot === null) throw new DiagnosticsError('missing');
      assertStoredBoot(boot);
      if (boot.id !== filter.appBootId || (prior && prior.watermark > boot.watermark)) throw new DiagnosticsError('corrupt');
      if (request.watermark !== undefined && request.watermark > Number(boot.watermark)) throw new DiagnosticsError('invalid');
      if (prior && (prior.revision !== Number(boot.revision) || prior.after < Number(boot.purged_through))) {
        throw new DiagnosticsError('expired', boot.cleared ? 'cleared' : 'expired');
      }
      const watermark = prior?.watermark ?? request.watermark ?? Number(boot.watermark);
      const issues: DiagnosticsIssue[] = [];
      const coverage = this.db.prepare('SELECT first_missing_seq FROM coverage WHERE boot=?').get(filter.appBootId);
      if (coverage !== undefined && coverage !== null) {
        assertStoredRecord(coverage);
        if (typeof coverage.first_missing_seq !== 'number' || !Number.isSafeInteger(coverage.first_missing_seq) ||
            coverage.first_missing_seq < 1 || coverage.first_missing_seq > boot.watermark) throw new DiagnosticsError('corrupt');
        if (coverage.first_missing_seq <= watermark) issues.push('missing');
      }
      if (!boot.sealed) issues.push('unsealed');
      if (Number(boot.purged_through) > 0) issues.push('expired');
      if (boot.cleared) issues.push('cleared');
      if (filter.from !== undefined && filter.from < this.now() - L.retentionMs && !issues.includes('expired')) issues.push('expired');
      let after = prior?.after ?? (direction === 'newest' ? watermark + 1 : Number(boot.purged_through));
      const floor = Number(boot.purged_through);
      let scannedBytes = 0, encodedBytes = 0, more = false;
      const events: DiagnosticsEvent[] = [];
      // Bounded chunks prevent loading an 8 MiB scan into memory at once. No long-lived read lease.
      // `newest` walks back from the watermark so a bounded export keeps recent evidence.
      const query = direction === 'newest'
        ? this.db.prepare('SELECT seq,encoded,bytes,observed_at,session,name FROM events WHERE boot=? AND seq<? AND seq>? ORDER BY seq DESC LIMIT 128')
        : this.db.prepare('SELECT seq,encoded,bytes,observed_at,session,name FROM events WHERE boot=? AND seq>? AND seq<=? ORDER BY seq LIMIT 128');
      scan: while (direction === 'newest' ? after > floor + 1 : after < watermark) {
        const rows = query.all(filter.appBootId, after, direction === 'newest' ? floor : watermark);
        if (!rows.length) {
          if (!boot.cleared) throw new DiagnosticsError('corrupt');
          break;
        }
        for (const row of rows) {
          assertStoredEvent(row);
          const size = Number(row.bytes);
          if (!Number.isSafeInteger(size) || size < 1 || size > L.eventBytes || Buffer.byteLength(row.encoded) !== size) throw new DiagnosticsError('corrupt');
          if (scannedBytes + size > L.scanBytes) { issues.push('scan_limit'); more = true; break scan; }
          const matches = (filter.sessionId === undefined || row.session === filter.sessionId) &&
            (filter.name === undefined || row.name === filter.name) &&
            (filter.from === undefined || Number(row.observed_at) >= filter.from) &&
            (filter.to === undefined || Number(row.observed_at) <= filter.to);
          if (matches && (events.length >= L.pageEvents || encodedBytes + size > L.pageBytes)) { more = true; break scan; }
          scannedBytes += size; after = Number(row.seq);
          if (Number(row.observed_at) < this.now() - L.retentionMs) {
            if (!issues.includes('expired')) issues.push('expired');
            continue;
          }
          if (!matches) continue;
          let event: unknown;
          try { event = JSON.parse(row.encoded); validateEvent(event); }
          catch { throw new DiagnosticsError('corrupt'); }
          if (event.appBootId !== filter.appBootId || event.eventSeq !== after || event.name !== row.name ||
            event.observedAt !== Number(row.observed_at) || (event.scope.sessionId ?? null) !== row.session) throw new DiagnosticsError('corrupt');
          events.push(event); encodedBytes += size;
        }
      }
      if (direction === 'newest') events.reverse();
      // A scan-limit stop before any row is consumed leaves `after` at its start sentinel.
      // Issuing a cursor there would replay the same rows, so such a stop yields none.
      const resumable = after > floor && (direction === 'newest' ? after <= watermark : after < watermark);
      const cursor = more && resumable ? this.cursor({ version: 1, identity: this.identity, filter,
        watermark, after, revision: Number(boot.revision), expires: prior?.expires ?? this.now() + L.cursorLifetimeMs,
        ...(direction === 'newest' ? { direction } : {}) }) : undefined;
      this.db.exec('COMMIT');
      return { events, ...(cursor ? { cursor } : {}), watermark, issues, scannedBytes, encodedBytes };
    } catch (error) {
      this.db.exec('ROLLBACK');
      if (error instanceof DiagnosticsError) throw error;
      throw new DiagnosticsError('corrupt');
    }
  }
  close(): void { this.db.close(); }
}
