import type { DatabaseSync } from "node:sqlite";
import type { usageEntry } from "./omp-entries";
import type { UsageSource } from "./sources";

type Call = Extract<
  NonNullable<ReturnType<typeof usageEntry>>,
  { type: "call" }
>;
const fields = ["total", "input", "output", "cacheRead", "cacheWrite"] as const;
type Stored = Pick<Call, (typeof fields)[number]> & {
  session: string;
  agent: string;
  kind: string;
  day: string;
  model: string;
  source: string | null;
};

/** Called inside the cursor transaction; flush repairs affected last-activity values before commit. */
export function usageCallWriter(
  db: DatabaseSync,
  priority: ReadonlyMap<string, number>,
) {
  const seen = db.prepare("INSERT OR IGNORE INTO seen VALUES (?)");
  const previous = db.prepare("SELECT * FROM calls WHERE id=?");
  const insert = db.prepare(
    "INSERT INTO calls VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const update =
    db.prepare(`UPDATE calls SET session=?,kind=?,agent=?,source=?,total=COALESCE(total,?),
    input=COALESCE(input,?),output=COALESCE(output,?),cacheRead=COALESCE(cacheRead,?),cacheWrite=COALESCE(cacheWrite,?) WHERE id=?`);
  const add =
    db.prepare(`INSERT INTO daily VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET
    tokens=tokens+excluded.tokens,calls=calls+excluded.calls,known=known+excluded.known,
    latest=MAX(latest,excluded.latest),unknown=unknown+excluded.unknown`);
  const remove =
    db.prepare(`UPDATE daily SET tokens=tokens-?,calls=calls-1,known=known-?,unknown=unknown-?
    WHERE day=? AND kind=? AND model=? AND session=?`);
  const fill = db.prepare(
    "UPDATE daily SET tokens=tokens+?,known=known+1,unknown=unknown-1 WHERE day=? AND kind=? AND model=? AND session=?",
  );
  const gap = db.prepare("INSERT OR IGNORE INTO gaps VALUES (?)");
  const latest =
    db.prepare(`UPDATE daily SET latest=COALESCE((SELECT MAX(time) FROM calls
    WHERE day=? AND kind=? AND model=? AND session=?),0) WHERE day=? AND kind=? AND model=? AND session=?`);
  const empty = db.prepare(
    "DELETE FROM daily WHERE day=? AND kind=? AND model=? AND session=? AND calls=0",
  );
  const dirty = new Map<string, readonly string[]>();
  return {
    write(row: Call, source: UsageSource, day: string) {
      const fresh = Boolean(seen.run(row.id).changes);
      const old = fresh
        ? undefined
        : (previous.get(row.id) as Stored | undefined);
      // A tombstoned source may still exist in a fork; never resurrect retired details.
      if (!fresh && !old) return;
      if (
        old &&
        fields.some(
          (field) =>
            old[field] !== null &&
            row[field] !== null &&
            old[field] !== row[field],
        )
      ) {
        gap.run(old.session);
        return;
      }
      const reparent =
        old &&
        (old.source === null ||
          (priority.has(old.source) &&
            priority.get(source.path)! < priority.get(old.source)!));
      const owner =
        reparent || !old
          ? {
              session: source.session.sessionId,
              kind: source.session.kind,
              agent: source.agent,
              path: source.path,
            }
          : undefined;
      const total = old?.total ?? row.total;
      if (fresh) {
        insert.run(
          row.id,
          owner!.session,
          owner!.kind,
          owner!.agent,
          row.model,
          row.time,
          day,
          row.total,
          row.input,
          row.output,
          row.cacheRead,
          row.cacheWrite,
          owner!.path,
        );
        add.run(
          day,
          owner!.kind,
          row.model,
          owner!.session,
          total ?? 0,
          1,
          Number(total !== null),
          row.time,
          Number(total === null),
        );
        return;
      }
      const changed =
        reparent ||
        fields.some((field) => old![field] === null && row[field] !== null);
      if (!changed) return;
      const original = [old!.day, old!.kind, old!.model, old!.session];
      if (reparent) {
        remove.run(
          old!.total ?? 0,
          Number(old!.total !== null),
          Number(old!.total === null),
          ...original,
        );
        dirty.set(JSON.stringify(original), original);
        add.run(
          day,
          owner!.kind,
          row.model,
          owner!.session,
          total ?? 0,
          1,
          Number(total !== null),
          row.time,
          Number(total === null),
        );
      } else if (old!.total === null && row.total !== null)
        fill.run(row.total, ...original);
      update.run(
        owner?.session ?? old!.session,
        owner?.kind ?? old!.kind,
        owner?.agent ?? old!.agent,
        owner?.path ?? old!.source,
        row.total,
        row.input,
        row.output,
        row.cacheRead,
        row.cacheWrite,
        row.id,
      );
    },
    flush() {
      for (const group of dirty.values()) {
        latest.run(...group, ...group);
        empty.run(...group);
      }
      dirty.clear();
    },
  };
}
