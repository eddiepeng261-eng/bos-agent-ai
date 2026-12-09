import { randomUUID, createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  open,
  readdir,
  realpath,
  mkdir,
  rename,
  rm,
  readFile,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { load, JSON_SCHEMA } from "js-yaml";

export const SKILL_MAX_BYTES = 256 * 1024;
export const PACKAGE_MAX_BYTES = 32 * 1024 * 1024;
export const PACKAGE_MAX_FILES = 1000;
export const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
/** Names another tool must be able to invoke; matches the local import contract. */
const SAFE_SKILL_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,99}$/u;

type SkillDocument = {
  frontmatter: Record<string, unknown>;
  body: string;
  document: string;
  hasHeader: boolean;
};

function indentOf(line: string) {
  return /^[ \t]*/.exec(line)![0].length;
}

function unquoteScalar(value: string) {
  const quote = value[0];
  if (quote !== '"' && quote !== "'") return value;
  const closed = value.length > 1 && value.endsWith(quote);
  const inner = closed ? value.slice(1, -1) : value.slice(1);
  return quote === '"'
    ? inner.replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, '"')
    : inner.replace(/''/g, "'");
}

/**
 * Read one scalar without trusting the rest of the header. Public packages ship
 * descriptions whose continuation lines, embedded quotes or ": " make the whole
 * document fail strict YAML, so only the requested key is interpreted.
 */
function headerScalar(header: string, key: string, nested = false) {
  const lines = header.split(/\r?\n/);
  const pattern = nested
    ? new RegExp(`^[ \\t]*${key}[ \\t]*:`)
    : new RegExp(`^${key}[ \\t]*:`);
  const start = lines.findIndex((line) => pattern.test(line));
  if (start < 0) return "";
  const line = lines[start]!;
  const first = line
    .slice(line.indexOf(key) + key.length)
    .replace(/^[ \t]*:[ \t]*/, "")
    .trim();
  const base = indentOf(line);
  const rest: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const next = lines[i]!;
    if (!next.trim() || indentOf(next) > base) {
      rest.push(next.trim());
      continue;
    }
    break;
  }
  const continuation = rest.filter(Boolean).join(" ");
  if (first.startsWith("|") || first.startsWith(">"))
    return rest.filter(Boolean).join(first.startsWith("|") ? "\n" : " ");
  if (!first) return continuation;
  // A quoted scalar may close on its first line and still be followed by a
  // stray continuation line, which public packages use for extra detail.
  if (/^["']/.test(first) && first.length > 1 && first.endsWith(first[0]!))
    return [unquoteScalar(first), continuation].filter(Boolean).join(" ");
  return unquoteScalar([first, continuation].filter(Boolean).join(" "));
}

/** A frontmatter header whose YAML may be invalid; never throws. */
function readSkillHeader(text: string) {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(
    text,
  );
  if (!match) return null;
  const header = match[1]!;
  let frontmatter: Record<string, unknown> = {};
  try {
    const loaded = load(header, { schema: JSON_SCHEMA, json: false });
    if (loaded && typeof loaded === "object" && !Array.isArray(loaded))
      frontmatter = loaded as Record<string, unknown>;
  } catch {
    /* Fields are read through headerScalar when the whole header is invalid. */
  }
  return { header, frontmatter, body: match[2]! };
}

/**
 * Normalize a public SkillHub document into a valid Skill. The package may omit
 * or break its own frontmatter; the catalog manifest supplies the identity and
 * description. Local imports stay strict, so this never widens that contract.
 */
export function normalizePublicSkill(
  text: string,
  slug: string,
  fallbackDescription: string,
  keepDeclaredName = false,
) {
  const parsed = readSkillHeader(text);
  const header = parsed?.header ?? "";
  const declaredName =
    typeof parsed?.frontmatter.name === "string"
      ? parsed.frontmatter.name.trim()
      : headerScalar(header, "name").trim();
  const declaredDescription =
    typeof parsed?.frontmatter.description === "string"
      ? parsed.frontmatter.description
      : headerScalar(header, "description");
  const description = (declaredDescription.trim() || fallbackDescription.trim())
    .replace(/\s+/g, " ")
    .slice(0, 4000);
  const declaredBody = parsed?.body ?? text;
  // Some published packages keep the whole instruction in frontmatter `prompt`.
  const body = declaredBody.trim()
    ? declaredBody
    : headerScalar(header, "prompt", true);
  if (!body.trim())
    throw new Error("Skill package contains no instruction body.");
  // The workflow keeps its catalog slug; children keep a name other tools can
  // actually invoke. Both forms avoid OMP assigning a third, undeclared name.
  const name =
    keepDeclaredName && SAFE_SKILL_NAME.test(declaredName)
      ? declaredName
      : slug;
  return {
    name,
    description: description || slug,
    body,
    document: `---\nname: ${name}\ndescription: ${JSON.stringify(description || slug)}\n---\n${body}`,
  };
}

function splitSkillDocument(text: string): SkillDocument {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(
    text,
  );
  if (!match)
    return { frontmatter: {}, body: text, document: text, hasHeader: false };
  let header = match[1];
  let data: Record<string, unknown> | null;
  try {
    data = load(header, { schema: JSON_SCHEMA, json: false }) as Record<
      string,
      unknown
    > | null;
  } catch {
    // Some public SkillHub packages use an unquoted, single-line description
    // containing ": ". Quote that scalar only; all other YAML stays validated.
    const repaired = header.replace(
      /^description:[ \t]+([^\r\n]+)$/m,
      (line, value: string) =>
        !/^["'|>{\[]/.test(value) && value.includes(": ")
          ? `description: ${JSON.stringify(value)}`
          : line,
    );
    if (repaired === header) throw new Error("Invalid Skill YAML frontmatter.");
    try {
      data = load(repaired, { schema: JSON_SCHEMA, json: false }) as Record<
        string,
        unknown
      > | null;
    } catch {
      throw new Error("Invalid Skill YAML frontmatter.");
    }
    header = repaired;
  }
  if (data == null) data = {};
  if (typeof data !== "object" || Array.isArray(data))
    throw new Error("Invalid Skill frontmatter.");
  return {
    frontmatter: data,
    body: match[2],
    document: `---\n${header}\n---\n${match[2]}`,
    hasHeader: true,
  };
}

export function parseSkill(text: string, fallback: string) {
  const parsed = splitSkillDocument(text);
  if (!parsed.hasHeader || !parsed.body.trim())
    throw new Error("Skill requires YAML frontmatter and a non-empty body.");
  const data = parsed.frontmatter;
  const name = typeof data.name === "string" ? data.name.trim() : fallback;
  const description =
    typeof data.description === "string" ? data.description.trim() : "";
  if (!SAFE_SKILL_NAME.test(name) || !description || description.length > 4000)
    throw new Error(
      "Skill requires a valid name and description (maximum 4000 characters).",
    );
  return {
    name,
    description,
    body: parsed.body,
    frontmatter: data,
    document: parsed.document,
  };
}

/** Existing native project Skills may omit frontmatter or a description. */
export function parseNativeSkill(text: string, fallback: string) {
  const parsed = splitSkillDocument(text);
  const name =
    typeof parsed.frontmatter.name === "string"
      ? parsed.frontmatter.name.trim() || fallback
      : fallback;
  if (!name || name.length > 200 || /[\\/]/.test(name))
    throw new Error("Invalid native Skill name.");
  const description =
    typeof parsed.frontmatter.description === "string"
      ? parsed.frontmatter.description.trim()
      : "";
  if (description.length > 4000)
    throw new Error("Native Skill description exceeds its limit.");
  return { ...parsed, name, description };
}

export function safeResourcePath(path: string): boolean {
  return (
    Boolean(path) &&
    !isAbsolute(path) &&
    !/^[a-z]:/i.test(path) &&
    !path.includes("\\") &&
    !/[\u0000-\u001f]/.test(path) &&
    path
      .split("/")
      .every((part) => Boolean(part) && part !== "." && part !== "..")
  );
}

export async function readSkillFile(
  path: string,
  limit = SKILL_MAX_BYTES,
): Promise<Buffer> {
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit)
      throw new Error(
        "Skill resource is not a regular file or exceeds its size limit.",
      );
    // The extra byte detects concurrent growth. Reject it instead of returning
    // a truncated snapshot; small resources must not retain the 8 MiB cap.
    const buffer = Buffer.alloc(info.size + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        used,
        buffer.length - used,
        used,
      );
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used === buffer.length)
      throw new Error(
        "Skill resource changed while reading or exceeds its size limit.",
      );
    return Buffer.from(buffer.subarray(0, used));
  } finally {
    await handle.close();
  }
}

/** Resolve a selected root once; package children may never redirect outside it. */
async function readSkillTree(path: string, readResources: boolean) {
  const root = await realpath(path);
  if (!(await lstat(root)).isDirectory())
    throw new Error("Choose a Skill directory.");
  const files = new Map<string, Buffer>();
  let bytes = 0,
    directories = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 12 || ++directories > 256)
      throw new Error("Skill directory exceeds the scan limit.");
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if ([".git", "node_modules"].includes(entry.name)) continue;
      const child = join(dir, entry.name);
      const info = await lstat(child);
      if (info.isSymbolicLink())
        throw new Error("Skill packages cannot contain symbolic links.");
      if (info.isDirectory()) await walk(child, depth + 1);
      else if (info.isFile()) {
        if (files.size >= PACKAGE_MAX_FILES)
          throw new Error("Skill package has too many files.");
        const key = relative(root, child).split(sep).join("/");
        if (!safeResourcePath(key))
          throw new Error("Invalid Skill resource path.");
        const limit = key === "SKILL.md" ? SKILL_MAX_BYTES : 8 * 1024 * 1024;
        if (info.size > limit)
          throw new Error("Skill resource exceeds its size limit.");
        const value =
          readResources || key === "SKILL.md"
            ? await readSkillFile(child, limit)
            : Buffer.alloc(0);
        bytes += Math.max(info.size, value.length);
        if (bytes > PACKAGE_MAX_BYTES)
          throw new Error("Skill package exceeds 32 MiB.");
        files.set(key, value);
      } else throw new Error("Unsupported Skill resource type.");
    }
  };
  await walk(root, 0);
  const document = files.get("SKILL.md");
  if (!document) throw new Error("Skill package is missing SKILL.md.");
  const hash = createHash("sha256");
  for (const [key, value] of [...files].sort(([a], [b]) => a.localeCompare(b)))
    hash.update(key + "\0").update(value);
  return {
    root,
    files,
    text: document.toString("utf8"),
    hash: hash.digest("hex"),
  };
}

export async function inspectSkillTree(path: string, readResources = true) {
  const { text, ...tree } = await readSkillTree(path, readResources);
  return { ...tree, ...parseSkill(text, basename(tree.root)) };
}

export async function inspectNativeSkillTree(path: string) {
  const { text, ...tree } = await readSkillTree(path, true);
  return { ...tree, ...parseNativeSkill(text, basename(tree.root)) };
}

/** Atomically publish validated data on the destination filesystem. */
export async function writeSkillPackage(
  location: string,
  files: Map<string, Buffer>,
) {
  if (
    await readFile(join(location, "SKILL.md")).then(
      () => true,
      () => false,
    )
  )
    return;
  await mkdir(dirname(location), { recursive: true, mode: 0o700 });
  const staging = join(dirname(location), `stage-${randomUUID()}`);
  try {
    for (const [path, bytes] of files) {
      if (!safeResourcePath(path))
        throw new Error("Unsafe Skill resource path.");
      const file = join(staging, path);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, bytes, {
        mode: bytes[0] === 35 && bytes[1] === 33 ? 0o700 : 0o600,
      });
    }
    await rename(staging, location);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
