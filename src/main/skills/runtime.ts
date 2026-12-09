import { mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { dump, JSON_SCHEMA } from "js-yaml";
import type { SkillRuntime } from "../../shared/skills";
import type { SkillRegistry } from "./store";
import {
  digest,
  inspectSkillTree,
  inspectNativeSkillTree,
  parseSkill,
  readSkillFile,
  writeSkillPackage,
} from "./files";
import { nativeProjectSkills } from "./native-project";

type SkillData = Awaited<ReturnType<typeof inspectSkillTree>>;

/** Resolve identities before applying OMP's name-only exclusions. */
/** A built-in guide the model reads on demand instead of paying for it always. */
export type BundledSkill = { name: string; description: string; body: string };

export async function prepareSkillRuntime(
  state: SkillRegistry,
  projectPath: string | null,
  sessionDirectory: string,
  executionCwd: string,
  frozenNames: readonly string[],
  bundled: readonly BundledSkill[] = [],
): Promise<SkillRuntime> {
  const entries = state.entries.filter(
    (entry) => !entry.projectPath || entry.projectPath === projectPath,
  );
  const removed = state.removedSources.filter(
    (entry) => !entry.projectPath || entry.projectPath === projectPath,
  );
  const discovered =
    entries.length || removed.length
      ? await nativeProjectSkills(executionCwd)
      : [];
  const native = [];
  for (const entry of discovered) {
    const suffix = relative(executionCwd, entry.root);
    // A managed checkout keeps the source project's Skill association. A
    // same-name directory in a different project remains an independent source.
    const origin =
      projectPath &&
      projectPath !== executionCwd &&
      !isAbsolute(suffix) &&
      suffix !== ".." &&
      !suffix.startsWith(`..${sep}`)
        ? await realpath(join(projectPath, suffix)).catch(() =>
            join(projectPath, suffix),
          )
        : entry.root;
    native.push({ ...entry, origin });
  }
  const ownedRoots = new Set(
    entries.flatMap((entry) => [entry.origin, entry.location]),
  );
  const removedRoots = new Set(removed.map((entry) => entry.origin));
  const nativeIndependent = native.filter(
    (entry) =>
      entry.enabled &&
      !ownedRoots.has(entry.root) &&
      !ownedRoots.has(entry.origin) &&
      !removedRoots.has(entry.root) &&
      !removedRoots.has(entry.origin),
  );
  const projectNames = new Set([
    ...entries
      .filter((entry) => entry.projectPath)
      .map((entry) => entry.rawName),
    ...nativeIndependent.map((entry) => entry.name),
  ]);
  const ignoredNames = new Set(entries.map((entry) => entry.rawName));
  for (const entry of native)
    if (
      ownedRoots.has(entry.root) ||
      ownedRoots.has(entry.origin) ||
      removedRoots.has(entry.root) ||
      removedRoots.has(entry.origin)
    )
      ignoredNames.add(entry.name);
  const active: {
    id: string;
    name: string;
    source: string;
    data: SkillData;
  }[] = [];
  let resourceBytes = 0;
  const admit = (value: (typeof active)[number]) => {
    resourceBytes += [...value.data.files.values()].reduce(
      (sum, bytes) => sum + bytes.length,
      0,
    );
    if (resourceBytes > 64 * 1024 * 1024)
      throw new Error(
        "Active Skill resources exceed the 64 MiB session limit.",
      );
    active.push(value);
  };
  const headers = new Map<string, string>();
  for (const entry of entries) {
    try {
      if ((await realpath(entry.location)) !== entry.location) continue;
      const metadata = parseSkill(
        (await readSkillFile(join(entry.location, "SKILL.md"))).toString(
          "utf8",
        ),
        entry.rawName,
      );
      headers.set(entry.id, metadata.name);
      ignoredNames.add(metadata.name);
      if (entry.projectPath) projectNames.add(metadata.name);
    } catch {
      /* An unavailable registration still suppresses its original native source. */
    }
  }
  if (frozenNames.some((name) => ignoredNames.has(name)))
    throw new Error(
      "当前 Skill 配置与历史专家快照重名。请新建 Work 会话使用这些 Skill，原历史记录保留。",
    );
  for (const entry of entries) {
    if (
      !entry.enabled ||
      !headers.has(entry.id) ||
      (!entry.projectPath && projectNames.has(headers.get(entry.id)!))
    )
      continue;
    const data = await inspectSkillTree(entry.location).catch(() => null);
    if (data) {
      admit({
        id: entry.id,
        name: entry.mode === "reference" ? data.name : entry.name,
        source: entry.source,
        data,
      });
    }
  }
  for (const entry of nativeIndependent) {
    if (!ignoredNames.has(entry.name)) continue;
    // A different project source must survive a name exclusion. Its own data
    // snapshot gets a stable path alias and takes precedence over a global copy.
    const data = await inspectNativeSkillTree(entry.root);
    admit({
      id: `project-${digest(entry.root).slice(0, 24)}`,
      name: data.name,
      source: "Project",
      data,
    });
  }
  const revision = digest(
    JSON.stringify([
      3, // Snapshot format revision: source resolution, enabled normalization, bundled guides.
      entries.map((entry) => [entry.id, entry.enabled]),
      bundled.map((skill) => [skill.name, skill.body.length]),
      removed,
      [...ignoredNames].sort(),
      active.map(({ id, data }) => [id, data.hash]),
    ]),
  );
  const root = join(sessionDirectory, "skills", revision);
  const customDirectories: string[] = [];
  for (const { id, name, source, data } of active) {
    const target = join(root, id),
      files = new Map(data.files);
    // Bosagent's explicit switch owns enabled; other authored metadata remains.
    files.set(
      "SKILL.md",
      Buffer.from(
        `---\n${dump({ ...data.frontmatter, enabled: true, name: id, description: `${name} [${source}]: ${data.description}` }, { schema: JSON_SCHEMA })}---\n${data.body}`,
      ),
    );
    await writeSkillPackage(target, files);
    if (!customDirectories.includes(root)) customDirectories.push(root);
    if (
      [...files.keys()].some((path) =>
        /^children\/[^/]+\/SKILL\.md$/.test(path),
      )
    )
      customDirectories.push(join(target, "children"));
  }
  // Bundled guides are always available in this session and never touch the
  // user's registry, so they cannot be disabled, removed or overwritten there.
  for (const skill of bundled) {
    const target = join(root, `bundled-${skill.name}`);
    await writeSkillPackage(
      target,
      new Map([
        [
          "SKILL.md",
          Buffer.from(
            `---\n${dump({ name: skill.name, description: skill.description, enabled: true }, { schema: JSON_SCHEMA })}---\n${skill.body}`,
          ),
        ],
      ]),
    );
    if (!customDirectories.includes(root)) customDirectories.push(root);
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  const overlayPath = join(root, "config.json");
  await writeFile(
    overlayPath,
    JSON.stringify({
      skills: { customDirectories, ignoredSkills: [...ignoredNames] },
    }),
    { mode: 0o600 },
  );
  return {
    revision,
    overlayPath,
    readPaths: active.map(({ data }) => data.root),
  };
}
