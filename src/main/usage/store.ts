import { usageSources, type UsageSource } from "./sources";
import { usageCallWriter } from "./call-writer";
import { initializeModelRollup } from "./model-rollup";
import { DatabaseSync } from "node:sqlite";
import type {
  UsageCall,
  UsageContextSample,
  UsageDay,
  UsageDetail,
  UsageOverview,
  UsagePoint,
  UsageRow,
  UsageScope,
  UsageSession,
  UsageTotals,
} from "../../shared/usage";
import {
  readTranscript,
  usageEntry,
  type TranscriptCursor,
} from "./omp-entries";

const PAGE = 50;
const sums = `COALESCE(SUM(tokens), 0) tokens, COALESCE(SUM(calls), 0) calls,
  COALESCE(SUM(known), 0) known`;
const counts = `${sums}, COUNT(DISTINCT NULLIF(session, '')) sessions`;
function filter(scope: UsageScope) {
  const values = [scope.from, scope.through];
  let sql = "day BETWEEN ? AND ?";
  if (scope.kind !== "all") {
    sql += " AND kind = ?";
    values.push(scope.kind);
  }
  if (scope.models.length) {
    sql += ` AND model IN (${scope.models.map(() => "?").join(",")})`;
    values.push(...scope.models);
  }
  return { sql, values };
}

export class UsageStore {
  private readonly db: DatabaseSync;
  private zone = "UTC";
  private formatter = this.calendar("UTC");
  private scanStart = 0;
  private pending = false;
  private collection?: {
    key: string;
    files: readonly UsageSource[];
    priority: ReadonlyMap<string, number>;
  };

  constructor(
    private readonly path: string,
    private readonly root: string,
    readOnly = false,
  ) {
    this.db = new DatabaseSync(path, { readOnly });
    this.db.function("usage_day", (ms) => this.day(Number(ms)));
    if (readOnly) this.db.exec("BEGIN");
    else {
      this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cursors (path TEXT PRIMARY KEY, session TEXT, offset INTEGER, identity TEXT, skipping INTEGER);
      CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS gaps (session TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS retired (session TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS calls (
        id TEXT PRIMARY KEY, session TEXT, kind TEXT, agent TEXT, model TEXT, time INTEGER, day TEXT,
        total INTEGER, input INTEGER, output INTEGER, cacheRead INTEGER, cacheWrite INTEGER
      );
      CREATE INDEX IF NOT EXISTS calls_session_time ON calls(session, time DESC, id DESC);
      CREATE TABLE IF NOT EXISTS compactions (id TEXT PRIMARY KEY, session TEXT, time INTEGER);
      CREATE INDEX IF NOT EXISTS compactions_session ON compactions(session, time);
      CREATE TABLE IF NOT EXISTS context_samples (
        session TEXT, time INTEGER, model TEXT, tokens INTEGER, window INTEGER, day TEXT,
        PRIMARY KEY(session, time)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS context_samples_day ON context_samples(day, model, session);
      CREATE TABLE IF NOT EXISTS retained (
        minute INTEGER, kind TEXT, model TEXT, tokens INTEGER, unknown INTEGER,
        PRIMARY KEY(minute, kind, model)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS daily (
        day TEXT, kind TEXT, model TEXT, session TEXT, tokens INTEGER, calls INTEGER, known INTEGER,
        latest INTEGER, unknown INTEGER,
        PRIMARY KEY(day, kind, model, session)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS daily_by_model ON daily(model, kind, day);
      CREATE INDEX IF NOT EXISTS daily_session ON daily(session, day);
    `);
      initializeModelRollup(this.db);
      if (
        !this.db
          .prepare("SELECT 1 FROM settings WHERE key='transcript-projector-v1'")
          .get()
      ) {
        this.transaction(() => {
          // Replay old skipped records once; stable identities preserve existing totals.
          this.db.exec(
            "DROP TABLE cursors; DELETE FROM gaps; CREATE TABLE cursors (path TEXT PRIMARY KEY, session TEXT, offset INTEGER, identity TEXT, state TEXT)",
          );
          this.db
            .prepare(
              "INSERT INTO settings VALUES ('transcript-projector-v1','1')",
            )
            .run();
        });
      }
    }
    if (!readOnly) {
      if (
        !this.db
          .prepare("PRAGMA table_info(calls)")
          .all()
          .some((column) => column.name === "source")
      ) {
        this.transaction(() => {
          this.db.exec(
            "ALTER TABLE calls ADD COLUMN source TEXT; DELETE FROM cursors",
          );
        });
      }
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS calls_rollup_time ON calls(session,day,kind,model,time DESC)",
      );
    }
    const stored = this.db
      .prepare("SELECT value FROM settings WHERE key='zone'")
      .get()?.value;
    if (typeof stored === "string") {
      this.zone = stored;
      this.formatter = this.calendar(stored);
    }
  }

  snapshot() {
    return new UsageStore(this.path, this.root, true);
  }

  get timeZone() {
    return this.zone;
  }

  private calendar(timeZone: string) {
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }

  private day(ms: number) {
    return this.formatter.format(ms);
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private zoneFor(zone: string) {
    if (zone === this.zone) return;
    const previous = this.formatter;
    this.formatter = this.calendar(zone);
    try {
      this.transaction(() => {
        this.db.exec(`
          UPDATE calls SET day = usage_day(time);
          UPDATE context_samples SET day = usage_day(time);
          DELETE FROM daily;
          INSERT INTO daily SELECT day, kind, model, session, COALESCE(SUM(total),0),
            COUNT(*), COUNT(total), MAX(time), COUNT(*)-COUNT(total)
            FROM calls GROUP BY day, kind, model, session;
          INSERT INTO daily SELECT usage_day(minute), kind, model, '', SUM(tokens), 0, 0, 0, SUM(unknown)
            FROM retained GROUP BY 1,2,3;
        `);
        this.db
          .prepare("INSERT OR REPLACE INTO settings VALUES ('zone', ?)")
          .run(zone);
      });
      this.zone = zone;
    } catch (error) {
      this.formatter = previous;
      throw error;
    }
  }

  ingest(sessions: readonly UsageSession[], zone: string) {
    this.zoneFor(zone);
    const seen = this.db.prepare("INSERT OR IGNORE INTO seen VALUES (?)");
    const blocked = this.db.prepare("SELECT 1 FROM retired WHERE session=?");
    const readCursor = this.db.prepare(
      "SELECT offset, identity, state FROM cursors WHERE path=?",
    );
    const saveCursor = this.db.prepare(
      "INSERT OR REPLACE INTO cursors VALUES (?,?,?,?,?)",
    );

    const compact = this.db.prepare(
      "INSERT OR IGNORE INTO compactions VALUES (?,?,?)",
    );
    const key = JSON.stringify(
      sessions.map((session) => [session.sessionId, session.kind]),
    );
    if (!this.pending || this.collection?.key !== key) {
      const files = usageSources(
        this.root,
        sessions.filter((session) => !blocked.get(session.sessionId)),
      );
      this.collection = {
        key,
        files,
        priority: new Map(files.map((file, index) => [file.path, index])),
      };
      this.scanStart = 0;
    }
    const { files, priority } = this.collection!;
    const writer = usageCallWriter(this.db, priority);
    let bytes = 0,
      more = false;
    for (; this.scanStart < files.length; this.scanStart++) {
      const file = files[this.scanStart];
      const session = file.session;
      try {
        const cursor = readCursor.get(file.path) as
          | TranscriptCursor
          | undefined;
        const entries: NonNullable<ReturnType<typeof usageEntry>>[] = [];
        const result = readTranscript(file.path, cursor, (line) => {
          const entry = usageEntry(line);
          if (entry) entries.push(entry);
        });
        if (
          entries.length ||
          !cursor ||
          cursor.offset !== result.offset ||
          cursor.identity !== result.identity ||
          cursor.state !== result.state
        ) {
          this.transaction(() => {
            for (const row of entries) {
              if (row.type === "compaction") {
                if (seen.run(row.id).changes)
                  compact.run(row.id, session.sessionId, row.time);
                continue;
              }
              writer.write(row, file, this.day(row.time));
            }
            writer.flush();
            saveCursor.run(
              file.path,
              session.sessionId,
              result.offset,
              result.identity,
              result.state,
            );
          });
        }
        bytes += result.bytes;
        more ||= result.more;
        if (result.more) break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (bytes >= 8 * 1024 * 1024) {
        this.scanStart++;
        more = this.scanStart < files.length;
        break;
      }
    }
    this.pending = more;
    return more;
  }

  retire(sessionId: string) {
    this.pending = false;
    this.collection = undefined;
    this.transaction(() => {
      if (
        !this.db
          .prepare("INSERT OR IGNORE INTO retired VALUES (?)")
          .run(sessionId).changes
      )
        return;
      this.db
        .prepare(
          `INSERT INTO retained
        SELECT time-time%60000, kind, model, COALESCE(SUM(total),0), COUNT(*)-COUNT(total)
        FROM calls WHERE session=? GROUP BY 1,2,3
        ON CONFLICT DO UPDATE SET tokens=tokens+excluded.tokens, unknown=unknown+excluded.unknown`,
        )
        .run(sessionId);
      this.db
        .prepare(
          `INSERT INTO daily SELECT day, kind, model, '', tokens, 0, 0, 0, unknown
        FROM daily WHERE session=? ON CONFLICT DO UPDATE SET
        tokens=tokens+excluded.tokens, unknown=unknown+excluded.unknown`,
        )
        .run(sessionId);
      for (const table of [
        "daily",
        "calls",
        "compactions",
        "context_samples",
        "cursors",
      ]) {
        this.db.prepare(`DELETE FROM ${table} WHERE session=?`).run(sessionId);
      }
    });
  }

  recordContext(sample: UsageContextSample) {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO context_samples
      SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM retired WHERE session=?)`,
      )
      .run(
        sample.sessionId,
        sample.time,
        sample.model,
        sample.tokens,
        sample.window,
        this.day(sample.time),
        sample.sessionId,
      );
  }

  contextHistory(sessionId: string, offset: number) {
    const rows = this.db
      .prepare(
        `SELECT session sessionId, time, model, tokens, window
      FROM context_samples WHERE session=? ORDER BY time DESC LIMIT ? OFFSET ?`,
      )
      .all(
        sessionId,
        PAGE + 1,
        offset,
      ) as unknown as readonly UsageContextSample[];
    return { data: rows.slice(0, PAGE), more: rows.length > PAGE };
  }

  overview(
    scope: UsageScope,
    sessions: readonly UsageSession[],
    by: "session" | "model" | "diagnostics" = "session",
    offset = 0,
    trendGroup: UsageOverview["trendGroup"] = "day",
  ): UsageOverview {
    const { sql, values } = filter(scope);
    const aggregate = this.db
      .prepare(
        `SELECT ${sums}, SUM(unknown) unknown FROM daily_model WHERE ${sql}`,
      )
      .get(...values);
    const sessionCount = this.db
      .prepare(
        `SELECT COUNT(DISTINCT session) n FROM daily
      WHERE session<>'' AND ${sql}`,
      )
      .get(...values)?.n;
    const totals = {
      tokens: Number(aggregate?.tokens),
      calls: Number(aggregate?.calls),
      known: Number(aggregate?.known),
      sessions: Number(sessionCount),
    };
    const unknown = aggregate?.unknown;
    const key = by === "model" ? "model" : "session";
    const titles = new Map(
      sessions.map((session) => [session.sessionId, session.title]),
    );
    const compactions = this.db.prepare(
      "SELECT COUNT(*) n FROM compactions WHERE session=? AND usage_day(time) BETWEEN ? AND ?",
    );
    const contextScope = ["day BETWEEN ? AND ?"];
    const contextArgs = [scope.from, scope.through];
    if (scope.models.length) {
      contextScope.push(`model IN (${scope.models.map(() => "?").join(",")})`);
      contextArgs.push(...scope.models);
    }
    const peakQuery = `SELECT session, model, peak FROM (
      SELECT session, model, CAST(tokens AS REAL)/window peak,
        ROW_NUMBER() OVER (PARTITION BY session ORDER BY CAST(tokens AS REAL)/window DESC, time DESC) rank
      FROM context_samples WHERE ${contextScope.join(" AND ")}
    ) WHERE rank=1`;
    const eligible = new Set(
      sessions
        .filter(
          (session) => scope.kind === "all" || scope.kind === session.kind,
        )
        .map((session) => session.sessionId),
    );
    const contextRows =
      by === "diagnostics"
        ? this.db
            .prepare(peakQuery)
            .all(...contextArgs)
            .filter((row) => eligible.has(String(row.session)))
        : [];
    const peaks = new Map(contextRows.map((row) => [String(row.session), row]));
    const limit = by === "session" ? 10 : PAGE;
    const grouped = `SELECT ${key} key, MIN(kind) kind, SUM(tokens) tokens, SUM(calls) calls,
      SUM(known) known, COUNT(DISTINCT model) models, MAX(latest) latest,
      COUNT(DISTINCT NULLIF(session, '')) sessions,
      CASE WHEN COUNT(DISTINCT model)=1 THEN MIN(model) END singleModel
      FROM daily WHERE ${sql} ${key === "session" ? "AND session <> ''" : ""} GROUP BY ${key}`;
    const rows =
      by === "diagnostics"
        ? this.db
            .prepare(
              `WITH grouped AS (${grouped}), peaks AS (${peakQuery})
        SELECT grouped.* FROM grouped LEFT JOIN peaks ON grouped.key=peaks.session
        ORDER BY peaks.peak DESC, grouped.tokens DESC, grouped.key LIMIT ? OFFSET ?`,
            )
            .all(...values, ...contextArgs, PAGE + 1, offset)
        : this.db
            .prepare(`${grouped} ORDER BY tokens DESC, key LIMIT ? OFFSET ?`)
            .all(...values, limit + 1, by === "session" ? 0 : offset);
    const items = rows.slice(0, limit).map((row) => ({
      ...row,
      label:
        key === "session"
          ? (titles.get(String(row.key)) ?? "Unavailable session")
          : row.key,
      compactions:
        by === "diagnostics" && scope.models.length === 0
          ? Number(compactions.get(row.key, scope.from, scope.through)?.n ?? 0)
          : 0,
      peak:
        key === "session" ? (peaks.get(String(row.key))?.peak ?? null) : null,
      peakModel:
        key === "session" ? (peaks.get(String(row.key))?.model ?? null) : null,
    })) as unknown as readonly UsageRow[];
    const period =
      trendGroup === "year"
        ? "strftime('%Y-01-01',day)"
        : trendGroup === "week"
          ? "date(day, '-' || ((CAST(strftime('%w',day) AS INTEGER)+6)%7) || ' days')"
          : "day";
    const trend =
      by === "diagnostics"
        ? []
        : (this.db
            .prepare(
              `SELECT ${period} AS period, model AS series, SUM(tokens) AS tokens
      FROM daily_model WHERE ${sql} GROUP BY 1,2 ORDER BY 1,2`,
            )
            .all(...values)
            .map((row) => ({
              day: row.period,
              model: row.series,
              tokens: row.tokens,
            })) as unknown as readonly UsagePoint[]);
    const allCompactions = this.db
      .prepare(`SELECT session, COUNT(*) n FROM compactions
      WHERE usage_day(time) BETWEEN ? AND ? GROUP BY session`);
    return {
      totals,
      rows: items,
      trend,
      trendGroup,
      more: rows.length > limit,
      context: {
        sessions: peaks.size,
        high: contextRows.filter((row) => Number(row.peak) >= 0.7).length,
        compactions:
          by !== "diagnostics" || scope.models.length > 0
            ? null
            : allCompactions
                .all(scope.from, scope.through)
                .reduce(
                  (sum, row) =>
                    eligible.has(String(row.session))
                      ? sum + Number(row.n)
                      : sum,
                  0,
                ),
      },
      incomplete: this.incompleteHistory() || Number(unknown ?? 0) > 0,
    };
  }

  models(): readonly string[] {
    return this.db
      .prepare("SELECT DISTINCT model FROM daily_model ORDER BY model")
      .all()
      .map((row) => String(row.model));
  }

  incompleteHistory(): boolean {
    return (
      this.pending ||
      Boolean(this.db.prepare("SELECT 1 FROM gaps LIMIT 1").get())
    );
  }

  activity(): readonly UsageDay[] {
    return this.db
      .prepare(
        "SELECT day, SUM(tokens) tokens, SUM(unknown) unknown FROM daily_model GROUP BY day ORDER BY day",
      )
      .all() as unknown as readonly UsageDay[];
  }

  detail(
    scope: UsageScope,
    session: UsageSession,
    offset: number,
  ): UsageDetail {
    const { sql, values } = filter(scope);
    const totals = this.db
      .prepare(`SELECT ${counts} FROM daily WHERE session=? AND ${sql}`)
      .get(session.sessionId, ...values) as UsageTotals;
    const calls = this.db
      .prepare(
        `SELECT id, time, agent, model, total, input, output, cacheRead, cacheWrite
      FROM calls WHERE session=? AND ${sql} ORDER BY time DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(
        session.sessionId,
        ...values,
        PAGE + 1,
        offset,
      ) as unknown as readonly UsageCall[];
    const agents = this.db
      .prepare(
        `SELECT agent, COUNT(*) calls, COALESCE(SUM(total),0) tokens
      FROM calls WHERE session=? AND ${sql} GROUP BY agent ORDER BY tokens DESC, agent`,
      )
      .all(session.sessionId, ...values) as unknown as UsageDetail["agents"];
    return {
      title: session.title,
      totals,
      calls: calls.slice(0, PAGE),
      agents,
      more: calls.length > PAGE,
      incomplete: this.incompleteHistory() || totals.known < totals.calls,
    };
  }

  close() {
    this.db.close();
  }
}
