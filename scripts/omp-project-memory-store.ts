import { createHash } from "node:crypto";
import {
  lstatSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { Mnemopi } from "@oh-my-pi/pi-mnemopi";
import {
  MEMORY_SECRET,
  PROJECT_MEMORY_PAGE_SIZE,
  type MemoryChange,
  type MemorySnapshot,
} from "../src/shared/memory-management";

type Row = {
  id: string;
  content: string;
  session_id: string;
  source: string | null;
  created_at: string;
  valid_until: string | null;
  superseded_by: string | null;
};
type Item = {
  key: string;
  table: "working_memory" | "episodic_memory";
  row: Row;
  memory: Mnemopi;
};
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function readInfo(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** This adapter runs only in the managed Bun worker, against Main's pinned source project. */
export class ProjectMemoryStore {
  private readonly stores: Mnemopi[] = [];
  private readonly identity: string;
  constructor(
    private readonly project: string,
    private readonly memoryRoot: string,
    expected?: { dev: string; ino: string; birthtimeNs: string },
  ) {
    this.identity = JSON.stringify(expected ?? this.currentIdentity());
    this.assertCurrent();
    const root = join(memoryRoot, "mnemopi");
    const open = (path: string) => {
      const info = readInfo(path);
      if (!info) return;
      if (!info.isFile() || realpathSync(path) !== path ||
          ["-wal", "-shm", "-journal"].some(suffix => {
            const sidecar = readInfo(path + suffix);
            return sidecar && !sidecar.isFile();
          })) throw new Error("memory.projectUnavailable");
      this.stores.push(
        new Mnemopi({
          dbPath: path,
          noEmbeddings: true,
          llm: false,
          reconcile: false,
        }),
      );
    };
    try {
      const directory = readInfo(root);
      if (!directory) return;
      if (!directory.isDirectory() || realpathSync(root) !== root)
        throw new Error("memory.projectUnavailable");
      open(join(root, "mnemopi.db"));
      const banks = join(root, "banks");
      const banksDirectory = readInfo(banks);
      if (banksDirectory) {
        if (!banksDirectory.isDirectory()) throw new Error("memory.projectUnavailable");
        const entries = readdirSync(banks, { withFileTypes: true });
        if (entries.length > 64) throw new Error("memory.limit");
        for (const entry of entries.sort((a, b) =>
          a.name.localeCompare(b.name),
        )) {
          if (entry.isSymbolicLink())
            throw new Error("memory.projectUnavailable");
          if (entry.isDirectory()) open(join(banks, entry.name, "mnemopi.db"));
        }
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }
  private currentIdentity() {
    const info = statSync(this.project, { bigint: true });
    return {
      dev: String(info.dev),
      ino: String(info.ino),
      birthtimeNs: String(info.birthtimeNs),
    };
  }
  private assertCurrent() {
    if (
      !isAbsolute(this.project) ||
      realpathSync(this.project) !== this.project ||
      JSON.stringify(this.currentIdentity()) !== this.identity
    )
      throw new Error("memory.projectUnavailable");
  }
  private *items(includeContent = true): Iterable<Item> {
    for (const memory of this.stores)
      for (const table of ["working_memory", "episodic_memory"] as const) {
        const rows = memory.db
          .query(
            `SELECT id,${includeContent ? "content" : "'' AS content"},session_id,source,created_at,valid_until,superseded_by FROM ${table} ORDER BY id`,
          )
          .iterate() as Iterable<Row>;
        for (const row of rows)
          yield {
            memory,
            table,
            row,
            key: hash(
              relative(this.memoryRoot, memory.dbPath!) +
                "\0" +
                table +
                "\0" +
                row.id,
            ),
          };
      }
  }
  snapshot(offset = 0): MemorySnapshot {
    this.assertCurrent();
    const entries: MemorySnapshot["entries"][number][] = [];
    const revision = createHash("sha256");
    let total = 0;
    const learnedBanks = new Set(this.stores.filter(memory =>
      memory.db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bosagent_project_knowledge'").get()));
    for (const { key, row, table, memory } of this.items()) {
      const learned = table === "working_memory" && learnedBanks.has(memory) ? memory.db
        .query("SELECT evidence,session,updated FROM bosagent_project_knowledge WHERE memory_id=?")
        .get(row.id) as { evidence: string; session: string; updated: string } | null : null;
      const edit = memory.db
        .query(
          "SELECT value FROM annotations WHERE memory_id=? AND kind='bosagent-user-edit' ORDER BY id DESC LIMIT 1",
        )
        .get(row.id) as { value: string } | null;
      const entry = {
        id: key,
        content: row.content.length > 30_000 ? row.content.slice(0, 30_000) + "…" : row.content,
        condition: "",
        status:
          row.superseded_by ||
          (row.valid_until && Date.parse(row.valid_until) <= Date.now())
            ? memory.db
                .query(
                  "SELECT name FROM sqlite_master WHERE name='bosagent_memory_controls'",
                )
                .get() &&
              memory.db
                .query("SELECT id FROM bosagent_memory_controls WHERE id=?")
                .get(`${table}:${row.id}`)
              ? ("disabled" as const)
              : ("retired" as const)
            : ("active" as const),
        source: edit ? "manual" : (row.source ?? "project"),
        evidence: learned ? [learned.evidence, learned.session] : edit && row.source ? [row.source] : [],
        updated: Date.parse(edit?.value ?? learned?.updated ?? row.created_at) || 0,
      } as const;
      revision.update(JSON.stringify([key, row, entry.status, entry.updated, entry.evidence]));
      if (total >= offset && entries.length < PROJECT_MEMORY_PAGE_SIZE) entries.push(entry);
      total++;
    }
    return { revision: revision.digest("hex"), enabled: true, backend: "mnemopi", entries, page: { offset, total } };
  }
  change(revision: string, change: MemoryChange): MemorySnapshot {
    if (change.action === "edit" && change.condition !== undefined) throw new Error("memory.unsupported");
    // Main stops the project's writers first. BEGIN IMMEDIATE also prevents an
    // external writer from passing the revision check then racing this commit.
    const transactions = this.stores.map((memory) => memory.db);
    try {
      for (const db of transactions) db.exec("BEGIN IMMEDIATE");
      if (this.snapshot().revision !== revision)
        throw new Error("memory.conflict");
      const items = this.items(false);
      const selected =
        change.action === "clear"
          ? [...items]
          : [...items].filter((item) => item.key === change.id);
      if (change.action !== "clear" && selected.length !== 1)
        throw new Error("memory.conflict");
      for (const { memory, row, table } of selected) {
        const controlId = `${table}:${row.id}`;
        if (change.action === "edit" && MEMORY_SECRET.test(change.content))
          throw new Error("memory.sensitive");
        memory.db.exec(
          "CREATE TABLE IF NOT EXISTS bosagent_memory_controls (id TEXT PRIMARY KEY, previous_until TEXT, previous_superseded TEXT)",
        );
        // Native retain updates retention metadata on duplicates. A disabled
        // entry must remain excluded from recall and from transient TTL cleanup.
        memory.db
          .exec(`CREATE TRIGGER IF NOT EXISTS bosagent_disabled_working AFTER UPDATE ON working_memory
          WHEN EXISTS (SELECT 1 FROM bosagent_memory_controls WHERE id='working_memory:' || NEW.id)
            AND (NEW.valid_until IS NOT '1970-01-01T00:00:00.000Z' OR NEW.trust_tier IS NOT 'IMPORTED')
          BEGIN UPDATE working_memory SET valid_until='1970-01-01T00:00:00.000Z',trust_tier='IMPORTED' WHERE id=NEW.id; END;
          CREATE TRIGGER IF NOT EXISTS bosagent_disabled_episodic AFTER UPDATE ON episodic_memory
          WHEN EXISTS (SELECT 1 FROM bosagent_memory_controls WHERE id='episodic_memory:' || NEW.id)
            AND NEW.valid_until IS NOT '1970-01-01T00:00:00.000Z'
          BEGIN UPDATE episodic_memory SET valid_until='1970-01-01T00:00:00.000Z' WHERE id=NEW.id; END;`);
        if (change.action === "toggle") {
          if (change.enabled) {
            const previous = memory.db
              .query(
                "SELECT previous_until,previous_superseded FROM bosagent_memory_controls WHERE id=?",
              )
              .get(controlId) as {
              previous_until: string | null;
              previous_superseded: string | null;
            } | null;
            if (!previous) throw new Error("memory.retired");
            memory.db.run("DELETE FROM bosagent_memory_controls WHERE id=?", [
              controlId,
            ]);
            memory.db.run(
              `UPDATE ${table} SET valid_until=?,superseded_by=? WHERE id=?`,
              [previous.previous_until, previous.previous_superseded, row.id],
            );
          } else {
            memory.db.run(
              "INSERT OR IGNORE INTO bosagent_memory_controls VALUES (?,?,?)",
              [controlId, row.valid_until, row.superseded_by],
            );
            this.retire(memory, row, table);
            if (table === "working_memory")
              memory.db.run(
                "UPDATE working_memory SET trust_tier='IMPORTED' WHERE id=?",
                [row.id],
              );
          }
        } else {
          // Retire derived summaries/facts before changing their source text.
          this.retire(memory, row, table);
          this.purge(memory, row.id);
          if (change.action === "edit") {
            memory.db.run(`UPDATE ${table} SET content=? WHERE id=?`, [
              change.content,
              row.id,
            ]);
            if (table === "working_memory")
              memory.db.run(
                "UPDATE working_memory SET embed_text=NULL,trust_tier='IMPORTED' WHERE id=?",
                [row.id],
              );
            memory.db.run(
              `UPDATE ${table} SET valid_until=?,superseded_by=? WHERE id=?`,
              [row.valid_until, row.superseded_by, row.id],
            );
            memory.db.run(
              "INSERT INTO annotations(memory_id,kind,value,source) VALUES (?,?,?,?)",
              [row.id, "bosagent-user-edit", new Date().toISOString(), "user"],
            );
          } else {
            if (table === "working_memory" && memory.db.query(
              "SELECT 1 FROM sqlite_master WHERE type='table' AND name='bosagent_project_knowledge'",
            ).get()) memory.db.run(
              "UPDATE bosagent_project_knowledge SET memory_id=NULL,evidence='',session='',updated='' WHERE memory_id=?",
              [row.id],
            );
            memory.db.run(`DELETE FROM ${table} WHERE id=?`, [row.id]);
            memory.db.run("DELETE FROM bosagent_memory_controls WHERE id=?", [
              controlId,
            ]);
          }
        }
      }
      this.assertCurrent();
      for (const db of transactions) db.exec("COMMIT");
    } catch (error) {
      for (const db of transactions) {
        try {
          db.exec("ROLLBACK");
        } catch {
          /* A committed/read-only bank has no transaction. */
        }
      }
      throw error;
    }
    return this.snapshot();
  }
  private retire(memory: Mnemopi, row: Row, table: Item["table"]) {
    const until = new Date(0).toISOString();
    memory.db.run(`UPDATE ${table} SET valid_until=? WHERE id=?`, [
      until,
      row.id,
    ]);
    if (table === "working_memory")
      memory.db.run(
        "UPDATE episodic_memory SET valid_until=? WHERE instr(',' || summary_of || ',', ',' || ? || ',') > 0",
        [until, row.id],
      );
  }
  private purge(memory: Mnemopi, id: string, seen = new Set<string>()) {
    if (seen.has(id)) return;
    seen.add(id);
    // Native FTS triggers track base-row changes. Remove derived artifacts too;
    // otherwise a deleted/edited source could still be recalled as an old fact.
    const summaries = memory.db
      .query(
        "SELECT id FROM episodic_memory WHERE instr(',' || summary_of || ',', ',' || ? || ',') > 0",
      )
      .all(id) as { id: string }[];
    for (const summary of summaries) {
      if (summary.id === id) continue;
      this.purge(memory, summary.id, seen);
      memory.db.run("DELETE FROM episodic_memory WHERE id=?", [summary.id]);
    }
    if (
      memory.db
        .query("SELECT name FROM sqlite_master WHERE name='vec_episodes'")
        .get()
    ) {
      const row = memory.db
        .query("SELECT rowid FROM episodic_memory WHERE id=?")
        .get(id) as { rowid: number } | null;
      if (row)
        memory.db.run("DELETE FROM vec_episodes WHERE rowid=?", [row.rowid]);
    }
    const graphRefs = [
      id,
      `gist_${id}`,
      ...(
        memory.db
          .query("SELECT fact_id FROM facts WHERE source_msg_id=?")
          .all(id) as { fact_id: string }[]
      ).map((fact) => fact.fact_id),
    ];
    const placeholders = graphRefs.map(() => "?").join(",");
    for (const table of [
      "facts",
      "memoria_facts",
      "memoria_timelines",
      "memoria_instructions",
      "memoria_preferences",
      "memoria_kg",
    ])
      memory.db.run(
        `DELETE FROM ${table} WHERE ${table === "facts" ? "source_msg_id" : "source_memory_id"}=?`,
        [id],
      );
    memory.db.run("DELETE FROM memory_embeddings WHERE memory_id=?", [id]);
    memory.db.run("DELETE FROM annotations WHERE memory_id=?", [id]);
    for (const [table, query] of [
      ["gists", "DELETE FROM gists WHERE memory_id=?"],
      [
        "graph_edges",
        `DELETE FROM graph_edges WHERE source IN (${placeholders}) OR target IN (${placeholders})`,
      ],
    ]) {
      if (
        memory.db
          .query("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
          .get(table)
      )
        memory.db.run(
          query,
          table === "gists" ? [id] : [...graphRefs, ...graphRefs],
        );
    }
  }
  close() {
    for (const memory of this.stores) memory.close();
  }
}
