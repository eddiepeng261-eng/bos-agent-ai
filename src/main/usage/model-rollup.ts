import type { DatabaseSync } from "node:sqlite";

/** Keep the low-cardinality model totals in the same transaction as daily session rows. */
export function initializeModelRollup(db: DatabaseSync) {
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='index' AND name='daily_model'",
      )
      .get()
  )
    db.exec("DROP INDEX daily_model");
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_model (
      day TEXT, kind TEXT, model TEXT, tokens INTEGER, calls INTEGER,
      known INTEGER, unknown INTEGER, refs INTEGER,
      PRIMARY KEY(day,kind,model)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS daily_model_filter ON daily_model(model, kind, day);
    CREATE TRIGGER IF NOT EXISTS daily_model_insert AFTER INSERT ON daily BEGIN
      INSERT INTO daily_model VALUES (
        NEW.day,NEW.kind,NEW.model,NEW.tokens,NEW.calls,NEW.known,NEW.unknown,1
      ) ON CONFLICT DO UPDATE SET
        tokens=tokens+NEW.tokens, calls=calls+NEW.calls, known=known+NEW.known,
        unknown=unknown+NEW.unknown, refs=refs+1;
    END;
    CREATE TRIGGER IF NOT EXISTS daily_model_update AFTER UPDATE ON daily BEGIN
      UPDATE daily_model SET tokens=tokens+NEW.tokens-OLD.tokens,
        calls=calls+NEW.calls-OLD.calls, known=known+NEW.known-OLD.known,
        unknown=unknown+NEW.unknown-OLD.unknown
      WHERE day=OLD.day AND kind=OLD.kind AND model=OLD.model;
    END;
    CREATE TRIGGER IF NOT EXISTS daily_model_delete AFTER DELETE ON daily BEGIN
      UPDATE daily_model SET tokens=tokens-OLD.tokens, calls=calls-OLD.calls,
        known=known-OLD.known, unknown=unknown-OLD.unknown, refs=refs-1
      WHERE day=OLD.day AND kind=OLD.kind AND model=OLD.model;
      DELETE FROM daily_model WHERE day=OLD.day AND kind=OLD.kind AND model=OLD.model AND refs=0;
    END;
    BEGIN IMMEDIATE;
    INSERT OR IGNORE INTO daily_model
      SELECT day,kind,model,SUM(tokens),SUM(calls),SUM(known),SUM(unknown),COUNT(*)
      FROM daily WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key='model-rollup')
      GROUP BY day,kind,model;
    INSERT OR IGNORE INTO settings VALUES ('model-rollup','1');
    COMMIT;
  `);
}
