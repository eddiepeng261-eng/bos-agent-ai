import { availableModelSchema, type AvailableModel } from "../../shared/auth-types.js";
import { readLimitedResponse } from "./openai-compatible-catalog.js";
import type { OpenAiCompatibleCatalogFetch } from "./openai-compatible-network.js";

const modelsDevUrl = "https://models.dev/api.json";
const arkAgentPlanUrls = [
  "https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-plan-overview.md",
  "https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-enterprise-plan-overview.md",
];
const arkAgentPlanEndpoints = new Set([
  "https://ark.cn-beijing.volces.com/api/plan",
  "https://ark.cn-beijing.volces.com/api/plan/v3",
]);
const modelLimit = 500;
const cacheDurationMs = 60 * 60 * 1000;

function endpointKey(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password || url.search || url.hash) return;
  return url.origin + url.pathname.replace(/\/+$/, "");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
}

function projectModelsDev(body: string): Map<string, AvailableModel[]> {
  const providers = asRecord(JSON.parse(body));
  if (!providers) throw new Error("Invalid models.dev catalog");
  const endpoints = new Map<string, AvailableModel[]>();
  for (const provider of Object.values(providers)) {
    const entry = asRecord(provider);
    const endpoint = endpointKey(entry?.api);
    if (!endpoint) continue;
    // Two provider records with the same endpoint are ambiguous.
    if (endpoints.has(endpoint)) {
      endpoints.set(endpoint, []);
      continue;
    }
    const models: AvailableModel[] = [];
    for (const [id, raw] of Object.entries(asRecord(entry?.models) ?? {})) {
      const item = asRecord(raw);
      const output = asRecord(item?.modalities)?.output;
      if (item?.status === "deprecated" || !Array.isArray(output) || !output.includes("text")) continue;
      const model = availableModelSchema.safeParse({ id, name: item?.name ?? id });
      if (model.success) models.push(model.data);
      if (models.length >= modelLimit) break;
    }
    endpoints.set(endpoint, models);
  }
  return endpoints;
}

/** The public docs publish the plan matrix as Markdown. Only its text-model rows
 * with a selectable ID are candidates. A format change yields no suggestions. */
function projectArkPlan(body: string): AvailableModel[] {
  const section = body.split(/^#{1,6}\s+支持模型及 Harness\s*$/m)[1]?.split(/^#{1,6}\s+/m)[0];
  if (!section) return [];
  const lines = section.split(/\r?\n/);
  const header = lines.findIndex(line => /^\|\s*分类\s*\|\s*领域\s*\|\s*模型名称\s*\|/.test(line));
  if (header < 0) return [];
  const models: AvailableModel[] = [];
  for (const line of lines.slice(header + 2)) {
    if (!line.startsWith("|")) break;
    const [, , category, name, , ...tiers] = line.split("|");
    if (!category?.trim().startsWith("文本生成") || !tiers.some(tier => tier.trim() === "✓")) continue;
    const id = /^([a-z0-9][a-z0-9._-]{0,199})(?: \([a-z0-9._-]+\))?$/i.exec(name?.trim())?.[1];
    if (id) models.push({ id, name: id });
    if (models.length >= modelLimit) break;
  }
  return models;
}

type CachedRead<T> = { expiresAt: number; result: Promise<T> };

/** Reads fixed public sources. The user's endpoint is used locally as a lookup
 * key and is never sent to a catalog host. Candidates are not account data. */
export class PublicModelCatalog {
  private modelsDev?: CachedRead<Map<string, AvailableModel[]>>;
  private arkPlan?: CachedRead<AvailableModel[]>;

  constructor(private readonly fetchCatalog: OpenAiCompatibleCatalogFetch = fetch) {}

  async find(baseUrl: string): Promise<AvailableModel[]> {
    const endpoint = endpointKey(baseUrl);
    if (!endpoint) return [];
    if (arkAgentPlanEndpoints.has(endpoint)) {
      this.arkPlan = this.cached(this.arkPlan, () => this.readArkPlan());
      return this.arkPlan.result;
    }
    this.modelsDev = this.cached(this.modelsDev, () =>
      this.download(modelsDevUrl, "application/json", 16 * 1024 * 1024).then(projectModelsDev));
    return (await this.modelsDev.result).get(endpoint) ?? [];
  }

  private async readArkPlan(): Promise<AvailableModel[]> {
    const lists = await Promise.allSettled(arkAgentPlanUrls.map(url =>
      this.download(url, "text/markdown", 512 * 1024).then(projectArkPlan)));
    const models = lists.flatMap(list => list.status === "fulfilled" ? list.value : []);
    if (!models.length) throw new Error("No models found in the Agent Plan matrix");
    return [...new Map(models.map(model => [model.id, model])).values()].slice(0, modelLimit);
  }

  private cached<T>(cached: CachedRead<T> | undefined, read: () => Promise<T>): CachedRead<T> {
    if (cached && cached.expiresAt > Date.now()) return cached;
    const next = { expiresAt: Date.now() + cacheDurationMs, result: read() };
    next.result = next.result.catch(error => {
      next.expiresAt = Date.now() + 60_000;
      throw error;
    });
    return next;
  }

  private async download(url: string, accept: string, maxBytes: number): Promise<string> {
    const response = await this.fetchCatalog(new URL(url), {
      headers: { Accept: accept },
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Public model catalog request failed (${response.status})`);
    }
    return readLimitedResponse(response, maxBytes);
  }
}

export const publicModelCatalog = new PublicModelCatalog();
