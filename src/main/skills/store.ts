import { randomUUID } from "node:crypto";
import {
  mkdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { readOptionalTextAsync, renameReplacingFile } from "../../infrastructure/atomic-file.js";
import { prepareSkillRuntime, type BundledSkill } from "./runtime";
import { SerialQueue } from "../../shared/serial-queue";
import {
  skillEntrySchema,
  type SkillEntryView,
  type SkillSnapshotView,
} from "../../shared/skills";
import {
  digest,
  inspectSkillTree,
  readSkillFile,
  writeSkillPackage,
} from "./files";

const recordSchema = skillEntrySchema.extend({
  hash: z.string(),
  rawName: z.string(),
});
const stateSchema = z
  .object({
    version: z.literal(1),
    entries: z.array(recordSchema).max(300),
    removedSources: z
      .array(
        z
          .object({
            origin: z.string().max(4096),
            projectPath: z.string().nullable(),
          })
          .strict(),
      )
      .max(1000)
      .default([]),
  })
  .strict();
type Record = z.infer<typeof recordSchema>;
export type SkillRegistry = z.infer<typeof stateSchema>;
type State = SkillRegistry;

export class SkillStore {
  private readonly root: string;
  private readonly queue = new SerialQueue();
  constructor(
    hostRoot: string,
    private readonly changed: () => void = () => {},
  ) {
    this.root = join(hostRoot, "skills");
  }

  private async read(): Promise<State> {
    try {
      const raw = await readOptionalTextAsync(join(this.root, "registry.json"));
      if (raw === undefined)
        return { version: 1, entries: [], removedSources: [] };
      return stateSchema.parse(JSON.parse(raw));
    } catch {
      throw new Error(
        "Skill registry cannot be read. Existing data was preserved.",
      );
    }
  }
  private revision(state: State) {
    return digest(JSON.stringify(state));
  }
  private requireRevision(state: State, revision: string) {
    if (this.revision(state) !== revision)
      throw new Error(
        "Skill configuration revision changed. Refresh and retry.",
      );
  }
  private async commit(state: State, canCommit: () => boolean) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temporary = join(this.root, `registry-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(stateSchema.parse(state)), {
        mode: 0o600,
      });
      if (!canCommit())
        throw new Error("Skill operation cancelled or revoked before commit.");
      await renameReplacingFile(temporary, join(this.root, "registry.json"));
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
    try {
      this.changed();
    } catch {
      /* A committed configuration survives a closed observer. */
    }
  }
  private async view(entry: Record): Promise<SkillEntryView> {
    const { hash: _hash, rawName: _rawName, ...view } = entry;
    try {
      if ((await realpath(entry.location)) !== entry.location)
        return { ...view, availability: "invalid" };
      const data = await inspectSkillTree(entry.location, false);
      return {
        ...view,
        name: entry.mode === "reference" ? data.name : entry.name,
        description: data.description,
        availability: "ready",
      };
    } catch (error) {
      return {
        ...view,
        availability:
          (error as NodeJS.ErrnoException).code === "ENOENT"
            ? "missing"
            : "invalid",
      };
    }
  }
  async list(): Promise<SkillSnapshotView> {
    const state = await this.read();
    return {
      revision: this.revision(state),
      entries: await Promise.all(
        state.entries.map((entry) => this.view(entry)),
      ),
    };
  }
  async readDocument(id: string): Promise<string | null> {
    return this.queue.run(async () => {
      const entry = (await this.read()).entries.find((item) => item.id === id);
      if (!entry) throw new Error("Skill no longer exists.");
      try {
        if ((await realpath(entry.location)) !== entry.location)
          throw new Error("Skill directory changed. Import the Skill again.");
        const markdown = (
          await readSkillFile(join(entry.location, "SKILL.md"))
        ).toString("utf8");
        return markdown.trim() ? markdown : null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    });
  }
  async importLocal(
    path: string,
    mode: "copy" | "reference",
    projectPath: string | null,
    revision: string,
    canCommit = () => true,
    source = "Local",
  ) {
    const data = await inspectSkillTree(path);
    return this.queue.run(async () => {
      const state = await this.read();
      this.requireRevision(state, revision);
      const project = projectPath ? resolve(projectPath) : null;
      const existing = state.entries.find(
        (entry) =>
          entry.origin === data.root &&
          entry.mode === mode &&
          entry.projectPath === project &&
          (mode === "reference" || entry.hash === data.hash),
      );
      if (existing) return this.view(existing);
      if (!canCommit())
        throw new Error("Skill operation cancelled or revoked.");
      const id = `skill-${digest(data.root + "\0" + (project ?? "")).slice(0, 24)}`;
      let location =
        mode === "reference"
          ? data.root
          : join(this.root, "packages", id, data.hash);
      if (mode === "copy") {
        await writeSkillPackage(location, data.files);
        location = await realpath(location);
      }
      const entry: Record = {
        id,
        name: data.name,
        rawName: data.name,
        description: data.description,
        category: "tech",
        source,
        origin: data.root,
        included: [],
        enabled: true,
        mode,
        scope: project ? "project" : "global",
        projectPath: project,
        location,
        updatedAt: new Date().toISOString(),
        availability: "ready",
        hash: data.hash,
      };
      try {
        await this.commit(
          {
            ...state,
            entries: [...state.entries.filter((item) => item.id !== id), entry],
            removedSources: state.removedSources.filter(
              (removed) =>
                removed.origin !== data.root || removed.projectPath !== project,
            ),
          },
          canCommit,
        );
      } catch (error) {
        if (mode === "copy")
          await rm(location, { recursive: true, force: true });
        throw error;
      }
      return this.view(entry);
    });
  }
  async installPackage(
    input: {
      slug: string;
      name: string;
      description: string;
      category: string;
      included: string[];
      files: Map<string, Buffer>;
    },
    projectPath: string | null,
    revision: string,
    canCommit = () => true,
  ) {
    return this.queue.run(async () => {
      const state = await this.read();
      this.requireRevision(state, revision);
      const id = `hub-${digest(input.slug + "\0" + (projectPath ?? "")).slice(0, 24)}`;
      if (state.entries.some((entry) => entry.id === id))
        throw new Error("This Skill is already installed.");
      const hash = digest(
        Buffer.concat(
          [...input.files].flatMap(([key, value]) => [
            Buffer.from(key + "\0"),
            value,
          ]),
        ),
      );
      let location = join(this.root, "packages", id, hash);
      await writeSkillPackage(location, input.files);
      location = await realpath(location);
      try {
        const data = await inspectSkillTree(location);
        const entry: Record = {
          id,
          name: input.name,
          rawName: data.name,
          description: input.description,
          category: input.category,
          source: `SkillHub · ${input.slug}`,
          origin: input.slug,
          included: input.included,
          enabled: true,
          mode: "copy",
          scope: projectPath ? "project" : "global",
          projectPath,
          location,
          hash,
          updatedAt: new Date().toISOString(),
          availability: "ready",
        };
        await this.commit(
          { ...state, entries: [...state.entries, entry] },
          canCommit,
        );
        return this.view(entry);
      } catch (error) {
        await rm(location, { recursive: true, force: true });
        throw error;
      }
    });
  }
  async setEnabled(id: string, enabled: boolean, revision: string) {
    return this.queue.run(async () => {
      const state = await this.read();
      this.requireRevision(state, revision);
      if (!state.entries.some((entry) => entry.id === id))
        throw new Error("Skill no longer exists.");
      await this.commit(
        {
          ...state,
          entries: state.entries.map((entry) =>
            entry.id === id ? { ...entry, enabled } : entry,
          ),
        },
        () => true,
      );
    });
  }
  async remove(id: string, revision: string) {
    return this.queue.run(async () => {
      const state = await this.read();
      this.requireRevision(state, revision);
      const entry = state.entries.find((entry) => entry.id === id);
      await this.commit(
        {
          ...state,
          entries: state.entries.filter((entry) => entry.id !== id),
          removedSources:
            entry && isAbsolute(entry.origin)
              ? [
                  ...state.removedSources.filter(
                    (removed) =>
                      removed.origin !== entry.origin ||
                      removed.projectPath !== entry.projectPath,
                  ),
                  { origin: entry.origin, projectPath: entry.projectPath },
                ]
              : state.removedSources,
        },
        () => true,
      );
      // Running processes own a separate snapshot. Only our package root may
      // be collected; an imported reference never grants deletion authority.
      if (entry?.mode === "copy")
        await rm(join(this.root, "packages", id), {
          recursive: true,
          force: true,
        }).catch(() => {});
    });
  }
  async shortcutContext(ids: readonly string[], projectPath: string | null) {
    const state = await this.read();
    return Promise.all(ids.map(async id => {
      const entry = state.entries.find(item => item.id === id);
      if (!entry?.enabled || (entry.projectPath && entry.projectPath !== projectPath) ||
          await realpath(entry.location) !== entry.location)
        throw new Error("所选 Skill 已不可用");
      const data = await inspectSkillTree(entry.location, false);
      return { id, name: data.name, body: data.body };
    }));
  }
  async prepareRuntime(
    projectPath: string | null,
    sessionDirectory: string,
    executionCwd: string,
    frozenNames: readonly string[] = [],
    bundled: readonly BundledSkill[] = [],
  ) {
    return prepareSkillRuntime(
      await this.read(),
      projectPath,
      sessionDirectory,
      executionCwd,
      frozenNames,
      bundled,
    );
  }
}
