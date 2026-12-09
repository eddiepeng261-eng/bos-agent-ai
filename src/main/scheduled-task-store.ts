import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomicFile } from "../infrastructure/atomic-file";
import { SerialQueue } from "../shared/serial-queue";
import {
  scheduledSnapshotV1Schema as scheduledSnapshotSchema,
  type ScheduledSnapshotV1 as ScheduledSnapshot,
} from "../shared/scheduled-v1";

import {
  scheduledSnapshotV2Schema,
  type ScheduledProjectOption,
  type ScheduledSnapshotV2,
  type ScheduledRunV2,
} from "../shared/scheduled-model";
import { settledRunStatus } from "./scheduled-primitives";

type ProjectResolver = (
  sourceSessionId: string | null,
  cwd: string,
) => Promise<ScheduledProjectOption | null>;
export async function migrateScheduledSnapshot(
  raw: unknown,
  resolveProject: ProjectResolver,
): Promise<ScheduledSnapshotV2> {
  if (raw && typeof raw === "object" && "version" in raw && raw.version === 2) {
    const parsed = scheduledSnapshotV2Schema.parse(raw);
    // Materialize the field so a snapshot written before it existed behaves the
    // same as one with no due points yet.
    return { ...parsed, occurrences: parsed.occurrences ?? [] };
  }
  const old = scheduledSnapshotSchema.parse(raw);
  const tasks = await Promise.all(
    old.tasks.map(async (task) => {
      let option: ScheduledProjectOption | null = null;
      try {
        option = await resolveProject(task.sourceSessionId, task.cwd);
      } catch {
        /* Preserve an unresolved task for explicit repair. */
      }
      const available = option?.available === true && option.cwd === task.cwd;
      return {
        ...task,
        project: option?.ref ?? { kind: "directory" as const, cwd: task.cwd },
        projectRepairRequired: !available,
        nextRunAt: available ? task.nextRunAt : null,
        createdByTool: null,
      };
    }),
  );
  return scheduledSnapshotV2Schema.parse({
    version: 2,
    tasks,
    runs: old.runs.map((run) => ({
      ...run,
      trigger: "unknown",
      retryOfRunId: null,
      outputTruncated: null,
    })),
    occurrences: [],
    deletions: [],
    toolCommits: [],
  });
}

function boundedSnapshot(snapshot: ScheduledSnapshotV2): ScheduledSnapshotV2 {
  const trim = (run: ScheduledRunV2): ScheduledRunV2 => ({
    ...run,
    output: run.output === null ? null : run.output.slice(-8000),
    outputTruncated:
      run.output !== null && run.output.length > 8000
        ? true
        : run.outputTruncated,
  });
  const runs = snapshot.runs.map(trim);
  const deletions = snapshot.deletions
    .filter((deletion) => Date.parse(deletion.expiresAt) > Date.now())
    .map((deletion) => ({ ...deletion, runs: deletion.runs.map(trim) }));
  const ordered = [
    ...runs,
    ...deletions.flatMap((deletion) => deletion.runs),
  ].sort((a, b) => {
    const key = (run: ScheduledRunV2) =>
      run.startedAt ?? run.endedAt ?? run.scheduledFor;
    return key(a).localeCompare(key(b)) || a.id.localeCompare(b.id);
  });
  // In-flight runs occupy a slot so retention never prunes a run the user is
  // still waiting on; `settledRunStatus` is the single source for that set.
  const active = ordered.filter((run) => settledRunStatus(run.status) === null);
  const historyBudget = Math.max(0, 500 - active.length);
  const history = ordered
    .filter((run) => settledRunStatus(run.status) !== null)
    .slice(-historyBudget);
  const retained = new Set([...active, ...history].map((run) => run.id));
  return scheduledSnapshotV2Schema.parse({
    ...snapshot,
    runs: runs.filter((run) => retained.has(run.id)),
    deletions: deletions.map((deletion) => ({
      ...deletion,
      runs: deletion.runs.filter((run) => retained.has(run.id)),
    })),
    toolCommits: snapshot.toolCommits.slice(-4096),
    commands: snapshot.commands.slice(-500),
    occurrences: (snapshot.occurrences ?? []).slice(-500),
  });
}

/** Private local records for scheduled prompts and their run history. */
export class ScheduledTaskStore {
  private readonly snapshotPath: string;
  private readonly eventsPath: string;
  private readonly queue = new SerialQueue();

  constructor(agentDir: string) {
    const directory = join(agentDir, "scheduled");
    mkdirSync(directory, { recursive: true });
    this.snapshotPath = join(directory, "tasks.json");
    this.eventsPath = join(directory, "runs.jsonl");
  }

  loadV2(resolveProject: ProjectResolver): Promise<ScheduledSnapshotV2> {
    return this.queue.run(async () => {
      let original: string;
      try {
        original = readFileSync(this.snapshotPath, "utf8");
      } catch (error) {
        if (isMissingFile(error))
          return {
            version: 2,
            tasks: [],
            runs: [],
            occurrences: [],
            deletions: [],
            toolCommits: [],
            commands: [],
          };
        throw error;
      }
      const raw: unknown = JSON.parse(original);
      const migrated = await migrateScheduledSnapshot(raw, resolveProject);
      if (
        raw &&
        typeof raw === "object" &&
        "version" in raw &&
        raw.version === 1
      ) {
        try {
          writeFileSync(
            join(this.snapshotPath, "..", "tasks.v1.backup.json"),
            original,
            { flag: "wx", mode: 0o600 },
          );
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
        writeAtomicFile(
          this.snapshotPath,
          `${JSON.stringify(migrated, null, 2)}\n`,
        );
      }
      return migrated;
    });
  }

  saveV2(
    snapshot: ScheduledSnapshotV2,
    event?: Record<string, unknown>,
    beforeCommit?: () => void,
  ): Promise<ScheduledSnapshotV2> {
    return this.queue.run(async () => {
      const parsed = boundedSnapshot(snapshot);
      beforeCommit?.();
      writeAtomicFile(
        this.snapshotPath,
        `${JSON.stringify(parsed, null, 2)}\n`,
      );
      this.appendEvent(event);
      return parsed;
    });
  }

  clearRunEvents(): Promise<void> {
    return this.queue.run(async () => { writeAtomicFile(this.eventsPath, ""); });
  }

  private appendEvent(event?: Record<string, unknown>) {
    if (!event) return;
    try {
      let previous: string[] = [];
      try {
        previous = readFileSync(this.eventsPath, "utf8")
          .split("\n")
          .filter(Boolean);
      } catch (error) {
        if (!isMissingFile(error)) throw error;
      }
      previous.push(JSON.stringify({ ...event, at: new Date().toISOString() }));
      writeAtomicFile(this.eventsPath, `${previous.slice(-2000).join("\n")}\n`);
    } catch {
      /* Secondary diagnostics cannot invalidate the authoritative commit. */
    }
  }

  load(): ScheduledSnapshot {
    try {
      const parsed = scheduledSnapshotSchema.safeParse(
        JSON.parse(readFileSync(this.snapshotPath, "utf8")),
      );
      if (!parsed.success)
        throw new Error("定时任务记录格式无效，请保留文件后再恢复。");
      return parsed.data;
    } catch (error) {
      if (isMissingFile(error)) return { version: 1, tasks: [], runs: [] };
      throw error;
    }
  }

  save(snapshot: ScheduledSnapshot, event?: Record<string, unknown>) {
    return this.queue.run(async () => {
      const parsed = scheduledSnapshotSchema.parse({
        ...snapshot,
        runs: snapshot.runs.slice(-500),
      });
      writeAtomicFile(
        this.snapshotPath,
        `${JSON.stringify(parsed, null, 2)}\n`,
      );
      // tasks.json is the sole authoritative commit. A secondary journal
      // failure must never report a rejected mutation after it was committed.
      if (event)
        try {
          let previous: string[] = [];
          try {
            previous = readFileSync(this.eventsPath, "utf8")
              .split("\n")
              .filter(Boolean);
          } catch (error) {
            if (!isMissingFile(error)) throw error;
          }
          previous.push(
            JSON.stringify({ ...event, at: new Date().toISOString() }),
          );
          writeAtomicFile(
            this.eventsPath,
            `${previous.slice(-2_000).join("\n")}\n`,
          );
        } catch {
          /* The committed snapshot and its bounded run history remain authoritative. */
        }
      return parsed;
    });
  }
}

function isMissingFile(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT",
  );
}
