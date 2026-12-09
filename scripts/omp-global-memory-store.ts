import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Mnemopi } from "@oh-my-pi/pi-mnemopi";
import { matchesPreferenceTarget, memoryEvidenceMatches, preferenceSchema, preferenceUserText, type ExplicitPreference, type MemorySaveOutcome,
  type PreferenceInput, type PriorMemorySource } from "../src/shared/global-memory";

import { MEMORY_SECRET, type MemoryChange, type MemorySnapshot } from "../src/shared/memory-management";

type PreferenceValidation = "legacy" | "structured-v1" | "verbatim-v1" | "explicit-v1" | "manual-v1" | "semantic-v1";
type Policy = { id: string; group_id: string; memory_id: string | null; topic: string; aspect: string; condition: string;
  status: "active" | "candidate" | "forgotten"; enabled: number; evidence: string; updated: number; version: number; validation: PreferenceValidation };
type Evidence = { session: string; quote: string; kind?: "explicit" | "observed" };
type Turn = { session: string; text: string; version: number };
type Retention = { preference: PreferenceInput } | { confirmed: ExplicitPreference };
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const normalize = (text: string) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
const MAX_PREFERENCES = 80;
const MAX_CANDIDATES = 20;

/** Native Mnemopi owns content, indexes and deletion. This table only records admission/lifecycle metadata. */
export class GlobalPreferenceStore {
  private readonly memory: Mnemopi;
  constructor(path: string, private readonly now: () => number = Date.now) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.memory = new Mnemopi({ dbPath: path, sessionId: "bosagent-curated-global", bank: "global",
      noEmbeddings: true, llm: false, reconcile: false });
    chmodSync(path, 0o600);
    this.memory.db.exec(`CREATE TABLE IF NOT EXISTS bosagent_preference_policy (
      id TEXT PRIMARY KEY, memory_id TEXT, topic TEXT NOT NULL, condition TEXT NOT NULL,
      status TEXT NOT NULL, evidence TEXT NOT NULL, updated INTEGER NOT NULL, version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS bosagent_preference_state (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, version INTEGER NOT NULL, barrier INTEGER NOT NULL DEFAULT 0);
      INSERT OR IGNORE INTO bosagent_preference_state (id,enabled,version) VALUES (1,1,0);`);
    const columns = this.memory.db.query("PRAGMA table_info(bosagent_preference_state)").all() as { name: string }[];
    if (!columns.some(column => column.name === "barrier")) this.memory.db.exec("ALTER TABLE bosagent_preference_state ADD COLUMN barrier INTEGER NOT NULL DEFAULT 0");
    const policyColumns = this.memory.db.query("PRAGMA table_info(bosagent_preference_policy)").all() as { name: string }[];
    if (!policyColumns.some(column => column.name === "enabled")) this.memory.db.exec("ALTER TABLE bosagent_preference_policy ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1");
    if (!policyColumns.some(column => column.name === "aspect")) this.memory.db.exec("ALTER TABLE bosagent_preference_policy ADD COLUMN aspect TEXT NOT NULL DEFAULT ''");
    if (!policyColumns.some(column => column.name === "group_id")) this.memory.db.exec("ALTER TABLE bosagent_preference_policy ADD COLUMN group_id TEXT NOT NULL DEFAULT ''");
    if (!policyColumns.some(column => column.name === "validation")) {
      this.memory.db.transaction(() => {
        this.memory.db.exec("ALTER TABLE bosagent_preference_policy ADD COLUMN validation TEXT NOT NULL DEFAULT 'legacy'");
        // Preserve old data for inspection, but require fresh evidence before automatic recall.
        this.memory.db.run("UPDATE bosagent_preference_policy SET status='candidate',updated=? WHERE status='active'", [this.now()]);
      })();
    }
  }
  status(): { enabled: boolean; version: number } {
    const state = this.memory.db.query("SELECT enabled,version FROM bosagent_preference_state WHERE id=1").get() as { enabled: number; version: number };
    return { enabled: state.enabled === 1, version: state.version };
  }
  private advance() {
    this.memory.db.run("UPDATE bosagent_preference_state SET version=version+1 WHERE id=1");
    return this.status().version;
  }
  private rows(): Policy[] {
    return this.memory.db.query("SELECT * FROM bosagent_preference_policy ORDER BY updated DESC,id").all() as Policy[];
  }
  private content(row: Policy): string {
    const memory = row.memory_id ? this.memory.get(row.memory_id) as { content?: string } | null : null;
    const text = memory?.content ?? "";
    try { const value = JSON.parse(text); return typeof value.preference === "string" ? value.preference : text; }
    catch { return text; }
  }
  private prune() {
    for (const row of this.rows()) if (row.enabled === 1 && row.status === "candidate" && row.updated < this.now() - 30 * 86400_000) {
      if (row.memory_id) this.memory.forget(row.memory_id);
      this.memory.db.run("DELETE FROM bosagent_preference_policy WHERE id=?", [row.id]);
    }
  }
  list() {
    this.prune();
    return this.rows().filter(row => row.status !== "forgotten").map(row => ({ id: row.id, topic: row.topic, aspect: row.aspect,
      condition: row.condition, content: this.content(row), status: row.status,
      evidence: JSON.parse(row.evidence) as Evidence[], updated: row.updated, validation: row.validation, enabled: row.enabled === 1 }));
  }
  learn(inputs: readonly PreferenceInput[], source: Turn) {
    const { stored } = this.retain(inputs.slice(0, 3).map(preference => ({ preference })), source);
    return { stored, ...this.status() };
  }
  save(confirmed: ExplicitPreference, source: Turn & { priorSource?: PriorMemorySource }) {
    const prior = source.priorSource;
    if (prior && (MEMORY_SECRET.test(source.text) || !preferenceUserText(source.text).includes(prior.authorization)))
      return { saved: false, outcome: "unverified", ...this.status() };
    const { outcome } = this.retain([{ confirmed }], prior ? { ...source, text: prior.text } : source);
    return { saved: outcome === "saved" || outcome === "already_saved", outcome, ...this.status() };
  }
  private retain(inputs: readonly Retention[], source: Turn): { stored: number; outcome: MemorySaveOutcome } {
    const userText = preferenceUserText(source.text);
    let outcome: MemorySaveOutcome = "unverified";
    if (MEMORY_SECRET.test(userText)) return { stored: 0, outcome };
    let stored = 0;
    this.memory.db.transaction(() => {
      const state = this.memory.db.query("SELECT enabled,barrier FROM bosagent_preference_state WHERE id=1").get() as { enabled: number; barrier: number };
      if (!state.enabled || source.version < state.barrier) {
        outcome = state.enabled ? "conflict" : "disabled";
        return;
      }
      this.prune();
      for (const input of inputs) {
        const item = "preference" in input ? preferenceSchema.safeParse(input.preference).data : {
          ...input.confirmed, topic: undefined, certainty: "explicit" as const,
        };
        if (!item || !memoryEvidenceMatches(userText, item) || MEMORY_SECRET.test(item.content)) continue;
        const explicit = item.certainty === "explicit";
        const validation: PreferenceValidation = "semantic-v1";
        const rows = this.rows();
        const condition = normalize(item.condition);
        const groupFor = (kind: string, value: string) => hash(kind + "\0" + condition + "\0" + normalize(value));
        const group = groupFor("semantic", item.content);
        const linked = item.existing ? rows.find(row => row.id === item.existing)
          : "confirmed" in input ? rows.find(row => row.group_id === group && row.status !== "forgotten") : undefined;
        if (item.existing && (!linked || linked.status === "forgotten" || ("preference" in input && normalize(linked.condition) !== condition))) {
          outcome = linked?.status === "forgotten" ? "forgotten" : "conflict";
          continue;
        }
        const topic = linked?.topic ?? item.topic ?? "other";
        const aspect = linked?.aspect ?? item.aspect ?? "";
        const id = linked?.id ?? hash(topic + "\0" + aspect + "\0" + condition);
        const old = linked ?? rows.find(row => row.id === id);
        if (old?.enabled === 0) { outcome = "disabled"; continue; }
        const restore = explicit && item.restore === true;
        const sameValue = old && normalize(this.content(old)) === normalize(item.content) && normalize(old.condition) === condition;
        if (old?.status === "forgotten" && !restore) { outcome = "forgotten"; continue; }
        if (old && old.version > source.version && !sameValue) { outcome = "conflict"; continue; }
        const blockedGroups = new Set([group, groupFor(topic, item.content), groupFor(topic, item.evidence)]);
        if (!restore && rows.some(row => row.status === "forgotten" && blockedGroups.has(row.group_id))) {
          outcome = "forgotten"; continue;
        }
        if ((!old && rows.length >= 700) || ((!old || old.status === "forgotten") &&
            rows.filter(row => row.status !== "forgotten").length >= MAX_PREFERENCES)) {
          outcome = "capacity"; continue;
        }
        let evidence = old && old.validation !== "legacy" && old.validation !== "verbatim-v1" ? JSON.parse(old.evidence) as Evidence[] : [];
        // Observed contradictions cannot overwrite confirmed preferences.
        if (old?.status === "active" && !sameValue && !explicit) continue;
        if (!sameValue) evidence = [];
        const session = hash(source.session);
        const previous = evidence.find(entry => entry.session === session);
        if (!previous || (explicit && previous.kind !== "explicit")) {
          evidence = evidence.filter(entry => entry.session !== session);
          evidence.push({ session, quote: item.evidence, kind: explicit ? "explicit" : "observed" });
        }
        evidence = evidence.slice(-3);
        const status = explicit || (sameValue && old?.status === "active") || evidence.length >= 3 ? "active" : "candidate";
        if (status === "candidate" && old?.status !== "candidate" &&
            rows.filter(row => row.status === "candidate").length >= MAX_CANDIDATES) continue;
        if (old && sameValue && old.status === status &&
            (old.validation === "manual-v1" || old.validation === "explicit-v1" || (old.validation === validation && JSON.stringify(evidence) === old.evidence))) {
          outcome = "already_saved"; continue;
        }
        if (restore) for (const row of rows) {
          if (row.id !== id && row.status === "forgotten" && blockedGroups.has(row.group_id))
            this.memory.db.run("DELETE FROM bosagent_preference_policy WHERE id=?", [row.id]);
        }
        if (old?.memory_id) this.memory.forget(old.memory_id);
        // Native deduplication uses content. Include dimension identity so equal
        // text in two conditions never aliases one deletable native row.
        const memoryId = this.memory.remember(JSON.stringify({ topic, aspect, condition: item.condition, preference: item.content }), { source: status === "active" ? "bosagent-preference" : "bosagent-candidate",
          scope: "bank", importance: explicit ? 0.95 : 0.8, extract: false, extractEntities: false,
          memoryType: "preference", trustTier: "IMPORTED", veracity: evidence.some(entry => entry.kind === "explicit") ? "stated" : "inferred" });
        if (!memoryId) throw new Error("Memory write was not confirmed");
        this.memory.db.run(`INSERT INTO bosagent_preference_policy (id,memory_id,topic,condition,status,evidence,updated,version,aspect,group_id,validation) VALUES (?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET memory_id=excluded.memory_id,group_id=excluded.group_id,condition=excluded.condition,status=excluded.status,evidence=excluded.evidence,
          updated=excluded.updated,version=excluded.version,validation=excluded.validation`,
        [id, memoryId, topic, item.condition, status, JSON.stringify(evidence), this.now(), this.advance(), aspect, group, validation]);
        stored++;
        outcome = old && sameValue && old.status === status ? "already_saved" : "saved";
      }
    })();
    return { stored, outcome };
  }
  async recall(query: string, contextual = false) {
    if (!this.status().enabled) return [];
    this.prune();
    const active = this.rows().filter(row => row.enabled === 1 && row.status === "active" && ["structured-v1", "explicit-v1", "manual-v1", "semantic-v1"].includes(row.validation));
    const matches = await this.memory.recall(query.slice(0, 2000), 12, { source: "bosagent-preference", contentPreviewChars: 500 });
    const ids = new Set(matches.map(item => item.id));
    const normalized = normalize(query);
    // Runtime context carries the saved condition so the answer model can resolve
    // it in the conversation. Plain local lookup remains a lexical search.
    const core = new Set(["response-length", "response-structure", "language", "confirmation", "accessibility"]);
    const profile = (row: Policy) => row.validation === "explicit-v1" || row.validation === "semantic-v1" || core.has(row.topic) ||
      (row.validation === "manual-v1" && row.topic === "other");
    const selected = active.filter(row => row.condition
      ? contextual || (ids.has(row.memory_id ?? "") && normalized.includes(normalize(row.condition)))
      : profile(row) || (contextual && row.validation === "manual-v1") || ids.has(row.memory_id ?? ""));
    selected.sort((a, b) => Number(!b.condition && profile(b)) - Number(!a.condition && profile(a)));
    const result: { id: string; content: string; condition: string; basis: "stated" | "inferred"; evidence: string; updated: number }[] = [];
    let chars = 0;
    for (const row of selected) {
      const content = this.content(row);
      const evidence = JSON.parse(row.evidence) as Evidence[];
      const quote = row.validation === "manual-v1" ? "用户在记忆管理面板确认了当前正文" : evidence.at(-1)?.quote.slice(0, 360) ?? "";
      const size = content.length + row.condition.length + quote.length;
      if (!content || result.length >= 6 || chars + size > 3600) continue;
      chars += size;
      result.push({ id: row.id, content, condition: row.condition,
        basis: row.validation === "manual-v1" || evidence.some(entry => entry.kind === "explicit") ? "stated" : "inferred", evidence: quote, updated: row.updated });
    }
    return result;
  }
  manage(operation: "forget" | "clear" | "enable" | "disable", id?: string, target?: string) {
    this.memory.db.transaction(() => {
      if (operation === "forget" && !this.rows().some(row => row.id === id && row.status !== "forgotten"))
        throw new Error("Memory no longer exists");
      if (operation === "forget" && target !== undefined && !this.list().some(item => item.id === id && matchesPreferenceTarget(target, item)))
        throw new Error("Memory target does not match the user request");
      const version = this.advance();
      this.memory.db.run("UPDATE bosagent_preference_state SET barrier=? WHERE id=1", [version]);
      if (operation === "enable" || operation === "disable") {
        this.memory.db.run("UPDATE bosagent_preference_state SET enabled=? WHERE id=1", [operation === "enable" ? 1 : 0]);
        return;
      }
      for (const row of this.rows()) if (operation === "clear" || row.id === id) {
        if (row.memory_id) this.memory.forget(row.memory_id);
        // Keep only the key tombstone, not the forgotten text or quoted evidence.
        this.memory.db.run("UPDATE bosagent_preference_policy SET memory_id=NULL,status='forgotten',condition='',evidence='[]',updated=?,version=? WHERE id=?",
          [this.now(), version, row.id]);
      }
    })();
    return this.status();
  }
  snapshot(): MemorySnapshot {
    const items = this.list();
    return { revision: String(this.status().version), enabled: this.status().enabled, backend: "mnemopi",
      entries: items.map(item => ({ id: item.id, content: item.content, condition: item.condition,
        status: !item.enabled ? "disabled" : item.status as "active" | "candidate",
        source: item.validation === "manual-v1" ? "manual" : "learned",
        evidence: item.evidence.map(entry => entry.quote), updated: item.updated })) };
  }
  change(expected: string, change: MemoryChange): MemorySnapshot {
    this.memory.db.transaction(() => {
      if (String(this.status().version) !== expected) throw new Error("memory.conflict");
      if (change.action === "clear") { this.manage("clear"); return; }
      const row = this.rows().find(item => item.id === change.id && item.status !== "forgotten");
      if (!row?.memory_id) throw new Error("memory.conflict");
      if (change.action === "delete") { this.manage("forget", row.id); return; }
      let updatedId = row.id;
      if (change.action === "edit") {
        const condition = change.condition ?? row.condition;
        if (MEMORY_SECRET.test(change.content) || MEMORY_SECRET.test(condition)) throw new Error("memory.sensitive");
        const id = normalize(condition) === normalize(row.condition) ? row.id :
          hash(row.topic + "\0" + row.aspect + "\0" + normalize(condition));
        if (id !== row.id && this.rows().some(entry => entry.id === id))
          throw new Error("memory.conflict");
        this.memory.forget(row.memory_id);
        const memoryId = this.memory.remember(JSON.stringify({ topic: row.topic, aspect: row.aspect,
          condition, preference: change.content }), {
          source: "bosagent-preference", scope: "bank", importance: 0.95, extract: false, extractEntities: false,
          memoryType: "preference", trustTier: "IMPORTED", veracity: "stated",
        });
        this.memory.db.run("UPDATE bosagent_preference_policy SET id=?,condition=?,memory_id=?,status='active',validation='manual-v1',group_id=? WHERE id=?",
          [id, condition, memoryId, hash(row.topic + "\0" + normalize(condition) + "\0" + normalize(change.content)), row.id]);
        updatedId = id;
      } else this.memory.db.run("UPDATE bosagent_preference_policy SET enabled=? WHERE id=?", [change.enabled ? 1 : 0, row.id]);
      const version = this.advance();
      this.memory.db.run("UPDATE bosagent_preference_state SET barrier=? WHERE id=1", [version]);
      this.memory.db.run("UPDATE bosagent_preference_policy SET updated=?,version=? WHERE id=?", [this.now(), version, updatedId]);
    })();
    return this.snapshot();
  }
  close() { this.memory.close(); }
}
