import { MEMORY_SECRET } from "../src/shared/memory-management";
import type { MemorySaveOutcome } from "../src/shared/global-memory";
import type { MemorySession } from "./omp-memory-model";

type ProjectState = NonNullable<ReturnType<NonNullable<MemorySession["getMnemopiSessionState"]>>>;
type ProjectRow = { id: string; content: string; timestamp: string | null };
type ProjectItem = { content: string; context?: string };

const active = "superseded_by IS NULL AND (valid_until IS NULL OR julianday(valid_until) > julianday('now'))";

export function knownProjectMemories(state: ProjectState) {
  return (state.memory.db.query(`SELECT id,content,timestamp FROM working_memory WHERE ${active}
    ORDER BY timestamp DESC,id LIMIT 40`).all() as ProjectRow[]).filter(row => !MEMORY_SECRET.test(row.content));
}

export function writeProjectMemory(state: ProjectState, cwd: string, item: ProjectItem, evidence: string, previous?: ProjectRow): MemorySaveOutcome {
  const { memory } = state;
  const { db } = memory;
  try {
    return db.transaction((): MemorySaveOutcome => {
      const controls = db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bosagent_memory_controls'").get();
      const isDisabled = (id: string) => controls && db.query("SELECT 1 FROM bosagent_memory_controls WHERE id=?").get("working_memory:" + id);
      if (previous) {
        if (isDisabled(previous.id)) return "disabled";
        const current = db.query(`SELECT content,timestamp FROM working_memory WHERE id=? AND ${active}`)
          .get(previous.id) as Omit<ProjectRow, "id"> | null;
        if (!current || current.content !== previous.content || current.timestamp !== previous.timestamp) return "conflict";
        if (current.content === item.content) return "already_saved";
        if (!memory.update(previous.id, item.content)) return "unconfirmed";
        // A later background document must not replace a directly approved correction.
        if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bosagent_project_knowledge'").get())
          db.run("UPDATE bosagent_project_knowledge SET source='user', evidence=?, session=?, updated=? WHERE memory_id=?",
            [evidence, state.sessionId, new Date().toISOString(), previous.id]);
        return "saved";
      }
      const same = db.query(`SELECT id,(${active}) AS active FROM working_memory WHERE content=?`).all(item.content) as { id: string; active: number }[];
      if (same.some(row => isDisabled(row.id))) return "disabled";
      if (same.some(row => row.active)) return "already_saved";
      const id = state.rememberScoped(item.content, {
        source: "coding-agent-retain", importance: 0.75, scope: "bank", extract: true, extractEntities: true,
        veracity: "tool", memoryType: "fact",
        metadata: { session_id: state.sessionId, cwd, context: item.context ?? null, tool: "retain" },
      });
      return id ? "saved" : "unconfirmed";
    }).immediate();
  } catch {
    return "unconfirmed";
  }
}
