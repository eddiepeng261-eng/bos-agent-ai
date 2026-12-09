import { basename } from "node:path";
import {
  scheduledProjectRefSchema,
  type ScheduledProjectRef,
  type ScheduledProjectOption,
} from "../../shared/scheduled";
import type { DesktopState } from "./desktop-state";
import type { OmpSessionRecord } from "./session-index";

/** Resolves scheduler bindings against the desktop's current projects and sessions. */
export class ScheduledProjects {
  constructor(
    private readonly options: {
      readState(): Promise<DesktopState>;
      listSessions(): Promise<OmpSessionRecord[]>;
      getSession(id: string): Promise<OmpSessionRecord | undefined>;
      isPrivateDirectory(directory: string): boolean;
      requireDirectory(directory: string): Promise<string>;
    },
  ) {}

  async listScheduledProjects(): Promise<ScheduledProjectOption[]> {
    const [state, records] = await Promise.all([
      this.options.readState(),
      this.options.listSessions(),
    ]);
    const options: ScheduledProjectOption[] = [],
      seen = new Set<string>();
    const add = async (
      ref: ScheduledProjectRef,
      directory: string,
      name: string,
    ) => {
      if (
        state.hiddenProjects.includes(directory) ||
        this.options.isPrivateDirectory(directory)
      )
        return;
      let cwd = directory,
        available = false;
      try {
        cwd = await this.options.requireDirectory(directory);
        available = true;
      } catch {
        /* Keep registered missing folders visible for repair. */
      }
      if (seen.has(cwd)) return;
      seen.add(cwd);
      options.push({ ref, cwd, name, available });
    };
    for (const project of state.namedProjects)
      if (project.cwd)
        await add(
          { kind: "named", projectId: project.id },
          project.cwd,
          project.name,
        );
    for (const directory of [
      ...state.projects,
      ...records
        .filter((record) => record.kind === "work" && !state.sessionMeta[record.sessionId]?.systemWorkspace)
        .map((record) => record.cwd),
    ])
      await add(
        { kind: "directory", cwd: directory },
        directory,
        basename(directory) || directory,
      );
    return options;
  }

  async resolveScheduledProject(
    raw: ScheduledProjectRef,
  ): Promise<ScheduledProjectOption> {
    const ref = scheduledProjectRefSchema.parse(raw);
    const state = await this.options.readState();
    if (ref.kind === "named") {
      const project = state.namedProjects.find(
        (item) => item.id === ref.projectId,
      );
      if (!project?.cwd || state.hiddenProjects.includes(project.cwd))
        throw new Error("Scheduled project is unavailable");
      return {
        ref,
        cwd: await this.options.requireDirectory(project.cwd),
        name: project.name,
        available: true,
      };
    }
    const cwd = await this.options.requireDirectory(ref.cwd);
    const records = await this.options.listSessions();
    if (
      state.hiddenProjects.includes(cwd) ||
      ![
        ...state.projects,
        ...state.namedProjects.flatMap((project) =>
          project.cwd ? [project.cwd] : [],
        ),
        ...records.map((record) => record.cwd),
      ].includes(cwd)
    )
      throw new Error("Scheduled project is unavailable");
    return {
      ref: { kind: "directory", cwd },
      cwd,
      name:
        state.namedProjects.find((project) => project.cwd === cwd)?.name ??
        (basename(cwd) || cwd),
      available: true,
    };
  }

  async projectForScheduledSource(
    sessionId: string,
  ): Promise<ScheduledProjectOption> {
    const record = await this.options.getSession(sessionId);
    if (!record) throw new Error("定时任务源会话不存在。");
    const state = await this.options.readState(),
      meta = state.sessionMeta[sessionId];
    // Unbound Work sessions own their cwd even inside a folderless SDK project.
    return this.resolveScheduledProject(
      meta?.projectId && !meta.unbound
        ? { kind: "named", projectId: meta.projectId }
        : { kind: "directory", cwd: record.cwd },
    );
  }
}
