import { z } from "zod";
import {
  DEFAULT_MARKET_HOST,
  MARKET_SCENES,
  skillhubListResponseSchema,
  skillhubManifestSchema,
} from "../../shared/market";
import type { SkillCatalogView } from "../../shared/skills";
import {
  digest,
  normalizePublicSkill,
  PACKAGE_MAX_BYTES,
  SKILL_MAX_BYTES,
} from "./files";
import { readSkillZip } from "./zip";

const slugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,159}$/);

/** Published packages are inconsistent about the document's case. */
function skillDocument(pack: Map<string, Buffer>) {
  return pack.get("SKILL.md") ?? pack.get("skill.md");
}
export class SkillHubClient {
  constructor(
    private readonly host = DEFAULT_MARKET_HOST,
    private readonly request: typeof fetch = fetch,
  ) {
    const url = new URL(host);
    if (
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
    )
      throw new Error("Invalid SkillHub source URL.");
  }
  private async get(path: string, limit: number, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(60_000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let url = new URL(path, this.host),
      response: Response | undefined;
    const allowedOrigins = new Set([
      new URL(this.host).origin,
      "https://skillhub-1388575217.cos.accelerate.myqcloud.com",
    ]);
    for (let redirect = 0; redirect <= 3; redirect++) {
      if (!allowedOrigins.has(url.origin) || url.username || url.password)
        throw new Error(
          "SkillHub download redirected to an unsupported source.",
        );
      response = await this.request(url, {
        redirect: "manual",
        signal: requestSignal,
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || redirect === 3)
        throw new Error("SkillHub download has too many redirects.");
      url = new URL(location, url);
    }
    if (!response) throw new Error("SkillHub response unavailable.");
    if (!response.ok || !response.body)
      throw new Error(`SkillHub request failed (${response.status}).`);
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit)
          throw new Error("SkillHub response exceeds its size limit.");
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  async browse(
    scene: string | null,
    page = 1,
    signal?: AbortSignal,
  ): Promise<SkillCatalogView> {
    if (scene && !(MARKET_SCENES as readonly string[]).includes(scene))
      throw new Error("Unknown SkillHub category.");
    const query = new URLSearchParams({
      page: String(page),
      pageSize: "24",
      ...(scene ? { scene } : {}),
    });
    const value = skillhubListResponseSchema.parse(
      JSON.parse(
        (
          await this.get(`/api/v1/skillsets?${query}`, 4 * 1024 * 1024, signal)
        ).toString("utf8"),
      ),
    );
    return {
      page,
      pageSize: 24,
      total: value.total,
      items: value.skillSets.map((item) => ({
        id: item.slug,
        name: item.displayName || item.slug,
        description: item.summary.slice(0, 4000),
        category: item.scene,
        source: `SkillHub · ${item.slug}`,
        included: item.skillSlugs,
        updatedAt: new Date(item.updatedAt).toISOString(),
      })),
    };
  }
  async download(slug: string, signal?: AbortSignal) {
    slugSchema.parse(slug);
    const files = readSkillZip(
      await this.get(
        `/api/v1/skillsets/${encodeURIComponent(slug)}/download`,
        PACKAGE_MAX_BYTES,
        signal,
      ),
    );
    const manifest = skillhubManifestSchema.parse(
      JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "null"),
    );
    if (manifest.slug !== slug || manifest.type !== "skillset")
      throw new Error("SkillHub package does not match the requested Skill.");
    const workflowFile = manifest.files.find((file) =>
      file.path.endsWith(".md"),
    );
    const workflow = workflowFile ? files.get(workflowFile.path) : undefined;
    if (
      !workflow ||
      workflow.length > SKILL_MAX_BYTES ||
      !workflowFile?.sha256 ||
      digest(workflow) !== workflowFile.sha256
    )
      throw new Error("SkillHub workflow is missing or has an invalid digest.");
    const metadata = normalizePublicSkill(
      workflow.toString("utf8"),
      slug,
      manifest.summary || manifest.displayName,
    );
    const result = new Map<string, Buffer>();
    result.set("SKILL.md", Buffer.from(metadata.document));
    const children = [
      ...new Set(
        manifest.skillSlugs.length
          ? manifest.skillSlugs
          : manifest.skills.map((item) => item.slug),
      ),
    ];
    if (children.length > 64)
      throw new Error("SkillHub package contains too many child Skills.");
    let size = result.get("SKILL.md")!.length;
    for (const child of children) {
      slugSchema.parse(child);
      let pack: Map<string, Buffer>;
      try {
        pack = readSkillZip(
          await this.get(
            `/api/v1/download?slug=${encodeURIComponent(child)}`,
            PACKAGE_MAX_BYTES,
            signal,
          ),
        );
      } catch (error) {
        // The workflow still names Skills the catalog no longer publishes.
        // Report the exact Skill instead of an opaque download status.
        if (!/request failed \(404\)/.test((error as Error).message))
          throw error;
        throw new Error(
          `SkillHub package lists child Skill "${child}", but it is no longer available.`,
        );
      }
      const document = skillDocument(pack);
      if (!document || document.length > SKILL_MAX_BYTES)
        throw new Error("Child Skill is missing SKILL.md.");
      // Publishers sometimes fill `_meta.json` with a display name, so only a
      // well-formed slug is treated as a verifiable package identity.
      const origin = pack.get("_meta.json");
      const declared = origin
        ? (JSON.parse(origin.toString("utf8")) as { slug?: unknown }).slug
        : undefined;
      if (
        typeof declared === "string" &&
        slugSchema.safeParse(declared).success &&
        declared !== child
      )
        throw new Error("Child Skill package identity does not match.");
      const childInfo = manifest.skills.find((item) => item.slug === child);
      const parsedChild = normalizePublicSkill(
        document.toString("utf8"),
        child,
        childInfo?.summary || childInfo?.displayName || child,
        true,
      );
      pack.delete("skill.md");
      pack.set("SKILL.md", Buffer.from(parsedChild.document));
      for (const [path, bytes] of pack) {
        size += bytes.length;
        if (size > PACKAGE_MAX_BYTES || result.size >= 1000)
          throw new Error("SkillHub package exceeds its resource budget.");
        result.set(`children/${child}/${path}`, bytes);
      }
    }
    // Children are resources of this workflow; their original names and relative
    // references stay intact and are advertised by the workflow, not a new role.
    return {
      slug,
      name: manifest.displayName || slug,
      description: metadata.description,
      category: manifest.scene,
      included: children,
      files: result,
    };
  }
}
