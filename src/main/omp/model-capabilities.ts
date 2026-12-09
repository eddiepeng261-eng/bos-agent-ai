import { execFile } from "node:child_process";
import { join } from "node:path";
import { z } from "zod";
import { thinkingSchema, modelThinkingCapabilitySchema } from "../../shared/model-config";
import type { ResolvedOmpRuntimeResources } from "./runtime-resolver";
import type { OmpOAuthManager } from "./oauth-manager";
import type { AvailableModel } from "../../shared/auth-types";

type OAuthCatalogSource = Pick<OmpOAuthManager, "snapshot" | "refreshModels">;
export type CapabilityRequest = { provider: string; id: string; custom?: { api: string; baseUrl: string } };
const capabilitiesSchema = z.array(z.object({
  provider: z.string(), id: z.string(), reasoning: z.boolean(),
  thinkingLevels: z.array(thinkingSchema).min(1),
}).strict());
export type ModelCapability = z.infer<typeof capabilitiesSchema>[number];

/** Static metadata is launch-scoped; Codex discovery is scoped to the OAuth account epoch. */
export class OmpModelCapabilities {
  private cache = new Map<string, Promise<ModelCapability>>();
  private codex?: { identity: string; models: Promise<AvailableModel[]> };
  constructor(
    private readonly runtime: () => Promise<ResolvedOmpRuntimeResources>,
    private readonly oauth?: () => Promise<OAuthCatalogSource>,
  ) {}

  async resolve(requests: CapabilityRequest[]): Promise<ModelCapability[]> {
    const codex = requests.filter(model => model.provider === "openai-codex");
    const dynamic = codex.length ? await this.readCodex(codex) : [];
    const models = requests.filter(model => model.provider !== "openai-codex");
    const missing = models.filter(model => !this.cache.has(JSON.stringify(model)));
    if (missing.length) {
      const batch = this.read(missing);
      for (const [index, model] of missing.entries()) {
        const key = JSON.stringify(model);
        const result = batch.then(values => values[index]);
        this.cache.set(key, result);
        void result.catch(() => { if (this.cache.get(key) === result) this.cache.delete(key); });
      }
    }
    const known = new Map(dynamic.map(model => [model.id, model]));
    return Promise.all(requests.map(model => model.provider === "openai-codex"
      ? known.get(model.id)! : this.cache.get(JSON.stringify(model))!));
  }

  /** Upgrade old id/name-only catalogs once per account, without a generation/probing request. */
  private async readCodex(requests: CapabilityRequest[]): Promise<ModelCapability[]> {
    if (!this.oauth) throw new Error("Codex 模型能力未就绪，请在模型设置中刷新目录。");
    const source = await this.oauth();
    const row = (await source.snapshot()).providers.find(model => model.providerId === "openai-codex");
    if (row?.status !== "configured") throw new Error("Codex 授权不可用，请重新授权。");
    let catalog = row.models;
    if (!requests.every(request => catalog.some(model => model.id === request.id && model.capabilities))) {
      const identity = row.quotaIdentity ?? "0";
      if (this.codex?.identity !== identity) {
        const models = source.refreshModels("openai-codex", requests.map(model => model.id));
        this.codex = { identity, models };
        void models.catch(() => undefined);
      }
      catalog = await this.codex.models;
    }
    const current = (await source.snapshot()).providers.find(model => model.providerId === "openai-codex");
    if (current?.status !== "configured" || current.quotaIdentity !== row.quotaIdentity)
      throw new Error("Codex 账号已变化，请重新读取模型目录。");
    return requests.map(request => {
      const raw = catalog.find(model => model.id === request.id)?.capabilities;
      const parsed = modelThinkingCapabilitySchema.safeParse(raw);
      if (!parsed.success) throw new Error("Codex 模型能力未就绪，请在模型设置中刷新目录。");
      return { provider: request.provider, id: request.id, reasoning: parsed.data.reasoning,
        thinkingLevels: [...parsed.data.thinkingLevels] };
    });
  }

  private async read(models: CapabilityRequest[]): Promise<ModelCapability[]> {
    const runtime = await this.runtime();
    const helper = join(runtime.runtimeDirectory, "scripts/omp-model-capabilities.ts");
    if (!runtime.resourcePaths.includes(helper)) throw new Error("模型能力资源未准备完成，请重启应用。");
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(runtime.bunPath, ["--no-env-file", helper], {
        cwd: runtime.runtimeDirectory, env: {}, windowsHide: true,
        timeout: 15_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8",
      }, (error, stdout) => error ? reject(new Error("读取模型思考强度失败，请重试。")) : resolve(stdout));
      child.stdin?.on("error", () => {});
      child.stdin?.end(JSON.stringify(models));
    });
    const result = capabilitiesSchema.parse(JSON.parse(output));
    if (result.length !== models.length || result.some((m, i) => m.provider !== models[i].provider || m.id !== models[i].id))
      throw new Error("模型能力响应不匹配。");
    return result;
  }
}
