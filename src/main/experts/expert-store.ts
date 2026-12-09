import { createHash } from "node:crypto";
import {
  mkdirSync,
  writeFileSync,
  existsSync,
  readdirSync,
  rmSync,
  statSync,
  type Dirent,
} from "node:fs";
import { join } from "node:path";
import {
  readOptionalText,
  writeAtomicFile,
} from "../../infrastructure/atomic-file";
import { SerialQueue } from "../../shared/serial-queue";
import { BUILTIN_EXPERTS } from "./builtin";
import {
  emptyEditableExpert,
  editableKeys,
  expertIdFromName,
  expertProfileSchema,
  expertsFileSchema,
  type ExpertCatalog,
  type ExpertCommand,
  type ExpertProfile,
  type ExpertSnapshot,
  type ExpertsFile,
} from "../../shared/experts";
import { MARKET_TOOL_ALLOWLIST } from "../../shared/market";

const BUILTIN_CREATED_AT = "2026-01-01T00:00:00.000Z";

/** 物化技能目录的保留期：快照本身携带 skills 内容，目录只是缓存，过期后可随时重建。 */
const SKILL_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** 内置专家启停：enabled 省略时保持现状（save 只改内容不改启停）。 */
function builtinEnabledIds(
  file: ExpertsFile,
  id: string,
  enabled?: boolean,
): string[] {
  const enabledIds = new Set(file.enabledBuiltinIds);
  if (enabled === true) enabledIds.add(id);
  else if (enabled === false) enabledIds.delete(id);
  return [...enabledIds];
}

export class ExpertStore {
  private readonly path: string;
  private readonly operations = new SerialQueue();

  constructor(private readonly agentDir: string) {
    mkdirSync(agentDir, { recursive: true });
    this.path = join(agentDir, "experts.json");
  }

  revision(raw?: string): string {
    const text = raw ?? this.raw() ?? '{"version":1,"profiles":[]}';
    return createHash("sha256").update(text).digest("hex").slice(0, 16);
  }

  catalog(): ExpertCatalog {
    const file = this.readFile();
    return {
      revision: this.revision(),
      templates: BUILTIN_EXPERTS,
      profiles: this.profiles(file),
    };
  }

  enabledProfile(id: string): ExpertProfile {
    const profile = this.catalog().profiles.find((item) => item.id === id);
    if (!profile || !profile.enabled)
      throw new Error("所选专家不存在或已停用。");
    return profile;
  }

  freeze(id: string): ExpertSnapshot {
    return freezeProfile(this.enabledProfile(id));
  }

  execute(command: ExpertCommand): Promise<ExpertCatalog> {
    if (command.action === "list") return Promise.resolve(this.catalog());
    return this.operations.run(async () => this.mutate(command));
  }

  materializeSkills(snapshot: ExpertSnapshot): string[] {
    if (!snapshot.skills.length) return [];
    const root = join(this.agentDir, "expert-skills", snapshot.hash);
    const ready = join(root, ".ready");
    if (!existsSync(ready)) {
      mkdirSync(root, { recursive: true });
      for (const skill of snapshot.skills) {
        const skillDir = join(root, skill.slug);
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(
          join(skillDir, "SKILL.md"),
          [
            "---",
            `name: ${JSON.stringify(skill.slug)}`,
            `description: ${JSON.stringify(skill.description || skill.name)}`,
            "---",
            "",
            skill.content.trim(),
            "",
          ].join("\n"),
          { mode: 0o600 },
        );
      }
      writeFileSync(ready, "", { mode: 0o600 });
    }
    this.pruneStaleSkillCaches(snapshot.hash);
    return [root];
  }

  /** 专家每次编辑都会产生新快照 hash 与新技能目录；目录可由快照重建，
   * 按 .ready 时间清理过期与半成品缓存，防止 agentDir/expert-skills 无限增长。 */
  private pruneStaleSkillCaches(keepHash: string): void {
    const root = join(this.agentDir, "expert-skills");
    let entries: Dirent[];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      return; // expert-skills 不存在时无需清理。
    }
    const cutoff = Date.now() - SKILL_CACHE_MAX_AGE_MS;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === keepHash) continue;
      const dir = join(root, entry.name);
      try {
        if (statSync(join(dir, ".ready")).mtimeMs >= cutoff) continue;
      } catch {
        // 缺少 .ready 说明上次物化未完成，同样清理。
      }
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // 清理是尽力而为，失败不影响当前会话。
      }
    }
  }

  private mutate(command: ExpertCommand): ExpertCatalog {
    if (command.action === "list") return this.catalog();
    if (command.revision !== this.revision())
      throw new Error("专家库已被其他进程修改，请重新加载。");
    const file = this.readFile();
    const now = new Date().toISOString();
    if (command.action === "create") {
      const template = command.templateId
        ? BUILTIN_EXPERTS.find((item) => item.id === command.templateId)
        : undefined;
      if (command.templateId && !template)
        throw new Error("内置专家模板不存在。");
      const taken = new Set(this.profiles(file).map((item) => item.id));
      const base = {
        ...emptyEditableExpert(),
        ...(template
          ? {
              name: `${template.name} 副本`,
              description: template.description,
              icon: template.icon,
              color: template.color,
              welcome: template.welcome,
              quickPrompts: template.quickPrompts,
              persona: template.persona,
              skills: template.skills,
              collaborationRoles: template.collaborationRoles,
              preferredModel: template.preferredModel,
              toolAllowlist: template.toolAllowlist,
            }
          : {}),
        ...command.profile,
      };
      const parsed = expertProfileSchema.parse({
        ...base,
        id: expertIdFromName(base.name || template?.name || "expert", taken),
        templateId: template?.id ?? null,
        templateVersion: template?.version ?? null,
        enabled: true,
        source: "custom",
        revision: 1,
        createdAt: now,
        updatedAt: now,
      });
      this.write({ ...file, profiles: [...file.profiles, parsed] });
      return this.catalog();
    }
    const id = command.id;
    const current = this.profiles(file).find((item) => item.id === id);
    if (command.action === "installMarket") {
      if (current && current.source !== "market")
        throw new Error("已存在同名本地专家，无法安装市场专家，请先重命名或删除。");
      const parsed = expertProfileSchema.parse({
        ...command.expert,
        id,
        templateId: null,
        templateVersion: null,
        enabled: true,
        source: "market",
        // 安全核心：市场包第三方内容不可信，忽略任何声明，强制只读。
        toolAllowlist: [...MARKET_TOOL_ALLOWLIST],
        revision: current ? current.revision + 1 : 1,
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
      });
      this.write({
        ...file,
        profiles: current
          ? file.profiles.map((item) => (item.id === id ? parsed : item))
          : [...file.profiles, parsed],
      });
      return this.catalog();
    }
    if (command.action === "uninstallMarket") {
      if (current && current.source !== "market")
        throw new Error("该专家不是从市场安装的，无法通过市场卸载。");
      this.write({
        ...file,
        profiles: file.profiles.filter((item) => item.id !== id),
      });
      return this.catalog();
    }
    if (!current) throw new Error("专家不存在。");
    if (command.action === "delete") {
      if (current.source === "builtin")
        throw new Error("内置专家不能删除，请改为停用或复制后编辑。");
      this.write({
        ...file,
        profiles: file.profiles.filter((item) => item.id !== id),
      });
      return this.catalog();
    }
    // 市场专家内容只读：只允许改名与启停。任何对 persona/skills/工具白名单
    // 等的修改都拒绝（防御纵深：即便 renderer 被绕过，worker 仍兜底）。
    if (current.source === "market" && command.action === "save") {
      const attempted = Object.entries(command.profile ?? {}).filter(
        ([key, value]) =>
          key !== "name" &&
          JSON.stringify(value) !==
            JSON.stringify((current as unknown as Record<string, unknown>)[key]),
      );
      if (attempted.length)
        throw new Error(
          "市场专家内容只读，不能修改；如需自定义请先「复制为自定义」。",
        );
    }
    if (command.action === "setEnabled") {
      if (current.source === "builtin") {
        this.write({
          ...file,
          enabledBuiltinIds: builtinEnabledIds(file, id, command.enabled),
        });
      } else {
        this.write({
          ...file,
          profiles: file.profiles.map((item) =>
            item.id === id
              ? { ...item, enabled: command.enabled!, updatedAt: now }
              : item,
          ),
        });
      }
      return this.catalog();
    }
    const patch = command.profile ?? {};
    if (current.source === "builtin") {
      this.write({
        ...file,
        enabledBuiltinIds: builtinEnabledIds(file, id, command.enabled),
        builtinOverrides: {
          ...file.builtinOverrides,
          [id]: { ...file.builtinOverrides[id], ...patch },
        },
      });
      return this.catalog();
    }
    const next = expertProfileSchema.parse({
      ...current,
      ...patch,
      id: current.id,
      templateId: current.templateId,
      templateVersion: current.templateVersion,
      source: current.source,
      enabled: command.enabled ?? current.enabled,
      // 市场专家工具白名单永不放松（改名路径也强制兜底）。
      ...(current.source === "market"
        ? { toolAllowlist: [...MARKET_TOOL_ALLOWLIST] }
        : {}),
      revision: current.revision + 1,
      createdAt: current.createdAt,
      updatedAt: now,
    });
    this.write({
      ...file,
      profiles: file.profiles.map((item) => (item.id === id ? next : item)),
    });
    return this.catalog();
  }

  private profiles(file: ExpertsFile): ExpertProfile[] {
    const enabled = new Set(file.enabledBuiltinIds);
    const builtins = BUILTIN_EXPERTS.map((template) => {
      const override = file.builtinOverrides[template.id] ?? {};
      // 逐字段合并：override 仅在显式提供时生效（preferredModel 的 null 表示
      // 「无偏好模型」，必须保留而不能回落到模板）。
      const fields = Object.fromEntries(
        editableKeys.map((key) => [
          key,
          override[key] !== undefined ? override[key] : template[key],
        ]),
      );
      return expertProfileSchema.parse({
        id: template.id,
        templateId: template.id,
        templateVersion: template.version,
        enabled: enabled.has(template.id),
        source: "builtin" as const,
        revision: 1,
        createdAt: BUILTIN_CREATED_AT,
        updatedAt: BUILTIN_CREATED_AT,
        ...fields,
      });
    });
    const local = file.profiles.filter(
      (item) =>
        item.source !== "builtin" && !builtins.some((builtin) => builtin.id === item.id),
    );
    return [...builtins, ...local];
  }

  private raw(): string | undefined {
    return readOptionalText(this.path);
  }

  private readFile(): ExpertsFile {
    const text = this.raw();
    if (!text) return { version: 1, profiles: [], enabledBuiltinIds: [], builtinOverrides: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("experts.json 不是有效的 JSON。");
    }
    const result = expertsFileSchema.safeParse(parsed);
    if (!result.success)
      throw new Error(`experts.json 格式无效：${result.error.issues[0]?.message}`);
    return result.data;
  }

  private write(file: ExpertsFile): void {
    writeAtomicFile(
      this.path,
      `${JSON.stringify(expertsFileSchema.parse(file), null, 2)}\n`,
    );
  }
}

export function freezeProfile(profile: ExpertProfile): ExpertSnapshot {
  const { enabled: _enabled, ...rest } = profile;
  const canonical = JSON.stringify(rest);
  return {
    ...rest,
    hash: createHash("sha256").update(canonical).digest("hex"),
  };
}
