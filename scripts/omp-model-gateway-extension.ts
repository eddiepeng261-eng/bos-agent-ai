import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Api, AssistantMessage, Model } from "@oh-my-pi/pi-ai";
import type { BeforeAgentStartEvent, ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { registerOfficialModel } from "./omp-official-model-provider";

type CatalogModel = {
  id: string;
  name?: string;
  provider: string;
  api?: string;
  kind?: string;
  supportsTools?: boolean;
  input?: ("text" | "image")[];
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow?: number | null;
  maxTokens?: number | null;
  reasoning?: boolean;
  hostedImage?: boolean;
};

type ModelRegistry = {
  getAll?: (kind?: string) => CatalogModel[];
};

type ImageToolContext = {
  model?: Pick<CatalogModel, "id" | "api" | "provider" | "hostedImage">;
};

/** Register a separate transport role without replacing the selected chat model.
 * The role uses the same upstream id; the gateway rejects every other model id.
 */
export function pinSelectedImageModel(
  pi: { registerProvider: (name: string, config: Record<string, unknown>) => void },
  registry: ModelRegistry,
  configText: string,
): number {
  const role = selectedImageRole(configText);
  const prefix = "bosagent-selected-image/";
  if (!role?.startsWith(prefix)) return 0;
  const id = role.slice(prefix.length);
  const baseUrl = process.env.BOSAGENT_MODEL_GATEWAY_URL;
  const apiKey = process.env.BOSAGENT_MODEL_GATEWAY_KEY;
  if (!id || !baseUrl || !apiKey) return 0;
  if (!registry.getAll?.("all")?.some(model => model.provider === "bosagent-selected-image" && model.id === id)) {
    pi.registerProvider("bosagent-selected-image", {
      baseUrl, apiKey, api: "openai-images",
      models: [{ id, name: id, api: "openai-images", reasoning: false,
        input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000, maxTokens: 16384 }],
    });
  }
  for (const model of registry.getAll?.("all") ?? []) {
    if (model.provider !== "bosagent-selected-image" || model.id !== id) continue;
    model.kind = "image";
    model.api = "openai-images";
    model.supportsTools = false;
  }
  return 1;
}

export const IMAGE_API_UNAVAILABLE_BLOCK =
  "当前模型的生图接口尚未接入。不要在本轮再次调用 generate_image。";
const IMAGE_MODEL_UNSUPPORTED =
  "当前模型不支持生成图片，请选择其他模型。请告知用户原因并结束本轮。";
const IMAGE_FALLBACK_BLOCK =
  "本轮生图未完成。请告知用户生图失败的原因并结束本轮。不要用 SVG、代码或其他文件替代生图，也不要继续调用工具。";
const IMAGE_ATTEMPT_LIMIT =
  "本轮最多发起一次生图请求。请使用本轮已有结果，结束生图调用。";
const IMAGE_REQUIRES_USER_TURN =
  "生图需要由用户发起当前回合。请等待用户请求。";

type ImageCapabilityCheck = (model: NonNullable<ImageToolContext["model"]>) => string | undefined | Promise<string | undefined>;

function gatewayImageCapability(baseUrl: string, apiKey: string): ImageCapabilityCheck {
  return async model => {
    const lookup = new URL("/bosagent/image-capability", baseUrl);
    lookup.searchParams.set("provider", model.provider);
    lookup.searchParams.set("model", model.id);
    try {
      const response = await fetch(lookup, { headers: { authorization: `Bearer ${apiKey}` },
        redirect: "error", signal: AbortSignal.timeout(4_000) });
      if (response.ok) {
        const { capability } = await response.json();
        if (capability === "unsupported") return IMAGE_MODEL_UNSUPPORTED;
        if (capability === "supported" || capability === "unknown") return undefined;
      }
    } catch { /* The local binding must answer for the selected model. */ }
    return IMAGE_API_UNAVAILABLE_BLOCK;
  };
}

function createImageAdmission(check: ImageCapabilityCheck) {
  type ImageTurn = { attempt?: { key: string; decision: Promise<string | undefined> } };
  let turn: ImageTurn | undefined;
  return {
    startTurn: () => { turn = {}; },
    endTurn: () => { turn = undefined; },
    async beforeCall(toolCallId: string, ctx: ImageToolContext): Promise<string | undefined> {
      if (!ctx.model) return IMAGE_API_UNAVAILABLE_BLOCK;
      const activeTurn = turn;
      if (!activeTurn) return IMAGE_REQUIRES_USER_TURN;
      const key = JSON.stringify([toolCallId, ctx.model.provider, ctx.model.id]);
      // The outer write and its wrapped generate_image share a call identity.
      // Reserve the attempt before awaiting the lookup to cover concurrent calls.
      const attempt = activeTurn.attempt ??= { key, decision: Promise.resolve(check(ctx.model)) };
      if (attempt.key !== key) return IMAGE_ATTEMPT_LIMIT;
      const reason = await attempt.decision;
      return turn === activeTurn ? reason : IMAGE_REQUIRES_USER_TURN;
    },
  };
}

const DIRECT_IMAGE_API = "bosagent-direct-image";
type ImageRequest = Pick<BeforeAgentStartEvent, "prompt" | "images">;

/**
 * Whether a stream call is the foreground agent turn that owns the staged image
 * request. Nothing else may consume it: an auxiliary call that takes the
 * request emits a tool call no one executes, and the real turn then has none.
 *
 * The agent loop is the only caller that builds its request with
 * `sentToolDefinitions` (and, when it encodes tools into the prompt,
 * `appendOnlyContext`). Neither tools nor the response observer can stand in
 * for it: a dialect request carries no `tools`, and side turns carry an
 * observer because the session injects its own.
 */
export function isForegroundImageCall(options: object | undefined): boolean {
  return (options as { sentToolDefinitions?: unknown } | undefined)?.sentToolDefinitions !== undefined;
}

async function registerDirectImageModel(pi: ExtensionAPI, provider: string, id: string, baseUrl: string, apiKey: string) {
  const { createAssistantMessageEventStream } = await import("@oh-my-pi/pi-ai");
  let pending: ImageRequest | undefined;
  pi.on("before_agent_start", event => {
    pending = event.reason === "prompt" && event.prompt.trim()
      ? { prompt: event.prompt, images: event.images }
      : undefined;
  });
  pi.on("agent_end", () => { pending = undefined; });
  pi.registerProvider(provider, {
    baseUrl, apiKey, api: DIRECT_IMAGE_API,
    models: [{
      id, name: id, reasoning: false, input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000, maxTokens: 16384,
    }],
    streamSimple(model, _context, options) {
      const isAgentCall = isForegroundImageCall(options);
      const request = isAgentCall ? pending : undefined;
      if (isAgentCall) pending = undefined;
      return streamDirectImage(createAssistantMessageEventStream(), model, request, isAgentCall ? pi.getActiveTools() : undefined);
    },
  });
}

function streamDirectImage(
  stream: ReturnType<typeof import("@oh-my-pi/pi-ai").createAssistantMessageEventStream>,
  model: Model<Api>,
  request: ImageRequest | undefined,
  toolNames: readonly string[] | undefined,
) {
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: Date.now(),
    usage: {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    } as AssistantMessage["usage"],
    stopReason: "stop",
  };
  stream.push({ type: "start", partial: { ...message, content: [] } });
  const direct = toolNames?.includes("generate_image");
  const wrapped = toolNames?.includes("write");
  if (!toolNames || (request && !direct && !wrapped)) {
    message.stopReason = "error";
    message.errorMessage = toolNames ? IMAGE_API_UNAVAILABLE_BLOCK : "This image model does not support text-only inference.";
    stream.push({ type: "error", reason: "error", error: message });
    return stream;
  }
  if (request) {
    const input = request.images?.map(part => ({ data: part.data, mime_type: part.mimeType }));
    const args = { subject: request.prompt, ...(input?.length ? { input } : {}) };
    const toolCall = {
      type: "toolCall" as const,
      id: crypto.randomUUID(),
      name: direct ? "generate_image" : "write",
      arguments: direct ? args : { path: "xd://generate_image", content: JSON.stringify(args) },
    };
    message.content.push(toolCall);
    message.stopReason = "toolUse";
    stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
    stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: message });
  }
  stream.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
  return stream;
}

export function selectedImageRole(configText: string): string | undefined {
  return /^\s*image:\s*"([^"\n]+)"\s*$/m.exec(configText)?.[1];
}

/** Bind every image invocation to the exact current model, including xdev wrappers. */
export function createImageModelGate(
  readConfig: (ctx?: ImageToolContext) => string,
  nativeSelector?: (ctx?: ImageToolContext) => string | undefined,
) {
  return {
    onToolCall(toolName: string, input: Record<string, unknown> | undefined, ctx?: ImageToolContext): { input?: Record<string, unknown>; block?: boolean; reason?: string } | undefined {
      if (!isGenerateImageInvocation(toolName, input)) return undefined;
      const configured = selectedImageRole(readConfig(ctx));
      const role = configured?.startsWith("bosagent-selected-image/") ? configured : nativeSelector?.(ctx);
      if (!role)
        return { block: true, reason: IMAGE_API_UNAVAILABLE_BLOCK };
      if (toolName === "generate_image") return { input: { ...input, model: role } };
      let content = input?.content;
      if (typeof content === "string") {
        try { content = JSON.parse(content); } catch { return undefined; }
      }
      if (!content || typeof content !== "object" || Array.isArray(content)) return undefined;
      return { input: { ...input, content: JSON.stringify({ ...content, model: role }) } };
    },
  };
}

/** Shown to the chat model. Chain dumps make it retry with a shorter prompt. */
export const IMAGE_RETRY_BLOCK =
  "出图已经失败。不要再次调用 generate_image，也不要用 SVG、代码或其他文件替代生图。请告知用户原因并结束本轮。";

export function isGenerateImageInvocation(
  toolName: string,
  input: Record<string, unknown> | undefined,
): boolean {
  if (toolName === "generate_image") return true;
  if (toolName !== "write" || typeof input?.path !== "string") return false;
  // OMP unwraps a hashline path header before routing a write.
  const path = input.path.trim().replace(/^\[([^#\]]+)(?:#[a-f\d]{4})?\]$/i, "$1");
  if (!/^xd:\/\//i.test(path)) return false;
  return URL.parse(path)?.href === "xd://generate_image";
}

export function isImageChainFailure(text: string): boolean {
  return /exhausted the resolved image chain/i.test(text);
}

export function toolResultText(
  content: readonly { type?: string; text?: string }[] | undefined,
): string {
  if (!content) return "";
  return content
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

/** Close tool admission for the turn after an image refusal or failure. */
export function createImageRetryGuard() {
  let blockReason: string | undefined;
  return {
    reset(): void {
      blockReason = undefined;
    },
    block(reason: string) {
      blockReason ??= reason;
      return { block: true, reason };
    },
    onToolCall(toolName: string, input: Record<string, unknown> | undefined) {
      if (!blockReason) return undefined;
      return {
        block: true,
        reason: isGenerateImageInvocation(toolName, input) ? blockReason : IMAGE_FALLBACK_BLOCK,
      };
    },
    onToolResult(
      toolName: string,
      input: Record<string, unknown> | undefined,
      content: readonly { type?: string; text?: string }[] | undefined,
      isError: boolean | undefined,
    ) {
      if (!isGenerateImageInvocation(toolName, input) || !isError) return undefined;
      const failure = toolResultText(content);
      if (failure.trim() === IMAGE_ATTEMPT_LIMIT || /aborted|cancelled|canceled/i.test(failure)) return undefined;
      const text = /Image file not found|Unsupported image type|Image file too large|mime_type is required when providing raw base64|Image data is empty|input entries must include either path or data/i.test(failure)
        ? "出图失败：参考图读取失败。请确认图片仍在会话工作目录中，并让用户检查格式或路径后重试。不要用 SVG、代码或其他文件替代生图。"
        : /does not accept reference images|不接受参考图/i.test(failure)
        ? "出图失败：当前连接的图片服务不接受参考图。可以不附参考图重试，或换用支持参考图的模型。不要用 SVG、代码或其他文件替代生图。"
        : /image generation API is not integrated|生图接口尚未接入/i.test(failure)
        ? IMAGE_API_UNAVAILABLE_BLOCK
        : /does not support image generation|not supported for image generation|不支持(?:生成图片|生图)/i.test(failure)
        ? IMAGE_MODEL_UNSUPPORTED
        : /生图服务报告上游错误（HTTP 404）|Image service reported an upstream error \(HTTP 404\)/i.test(failure)
        ? "生图服务报告上游错误（HTTP 404），未提供具体原因。不要再次调用 generate_image。"
        : /生图服务返回 HTTP 404|Image service returned HTTP 404|image request failed \(404\)/i.test(failure)
        ? "生图服务返回 HTTP 404，未说明未找到的资源。不要再次调用 generate_image。"
        : /HTTP 401\b|HTTP 403\b|credentials unavailable|invalid credentials|API Key 无效或未配置/i.test(failure)
          ? "出图失败：API Key 无效或未配置。请到「AI 服务接入」检查密钥。不要再次调用 generate_image。"
          : /HTTP 402\b|HTTP 429\b|insufficient.?quota|billing|rate.?limit|账户额度不足或请求过于频繁/i.test(failure)
            ? "出图失败：账户额度不足或请求过于频繁，请检查用量后重试。不要再次调用 generate_image。"
            : IMAGE_RETRY_BLOCK;
      blockReason ??= text;
      return {
        content: [{ type: "text" as const, text }],
        isError: true,
      };
    },
  };
}

/** Fixed host extension; the value is a revocable gateway capability, never a provider key. */
export default async function (pi: any) {
  const baseUrl = process.env.BOSAGENT_MODEL_GATEWAY_URL;
  const apiKey = process.env.BOSAGENT_MODEL_GATEWAY_KEY;
  const selected = process.env.BOSAGENT_MODEL_GATEWAY_PROVIDER;
  const imageRetry = createImageRetryGuard();
  if (!baseUrl || !apiKey || !selected || !/^http:\/\/127\.0\.0\.1:\d+$/u.test(baseUrl)) {
    const brokerUrl = process.env.OMP_AUTH_BROKER_URL;
    const oauthReady = brokerUrl && /^http:\/\/127\.0\.0\.1:\d+$/u.test(brokerUrl) && process.env.OMP_AUTH_BROKER_TOKEN;
    const gate = createImageModelGate(() => "", ctx =>
      oauthReady && ctx?.model?.provider === "openai-codex" && ctx.model.api === "openai-codex-responses"
        ? `${ctx.model.provider}/${ctx.model.id}`
        : undefined);
    const admission = createImageAdmission(model => model.hostedImage === false ? IMAGE_MODEL_UNSUPPORTED : undefined);
    pi.on("before_agent_start", (event: BeforeAgentStartEvent) => {
      if (event.reason === "prompt") {
        imageRetry.reset();
        admission.startTurn();
      }
    });
    pi.on("agent_end", () => admission.endTurn());
    registerImageToolHooks(pi, gate, admission, imageRetry);
    return;
  }
  const providers = new Set([
    "openai",
    "anthropic",
    "google",
    "openrouter",
    selected,
  ]);
  try {
    const config = JSON.parse(
      readFileSync(
        join(process.env.PI_CODING_AGENT_DIR!, "models.yml"),
        "utf8",
      ),
    );
    for (const provider of Object.keys(config.providers ?? {}))
      providers.add(provider);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error("Invalid model gateway configuration");
  }
  const directImageModel = process.env.BOSAGENT_DIRECT_IMAGE_MODEL;
  const officialModel = process.env.BOSAGENT_OFFICIAL_MODEL;
  for (const provider of providers) {
    if (provider === "bos-official" && officialModel) {
      registerOfficialModel(pi, provider, officialModel, baseUrl, apiKey);
    } else if (provider === selected && directImageModel)
      await registerDirectImageModel(pi, provider, directImageModel, baseUrl, apiKey);
    else pi.registerProvider(provider, { baseUrl, apiKey });
  }

  // The live model changes after set_model. Main independently validates the
  // request against its current gateway binding.
  const imageConfig = (ctx?: ImageToolContext) =>
    ctx?.model && ctx.model.api !== "anthropic-messages"
      ? `modelRoles:\n  image: "bosagent-selected-image/${ctx.model.id}"\n`
      : "";
  let lastPinned = 0;
  const pin = (_event: unknown, ctx: ImageToolContext & { modelRegistry?: ModelRegistry }) => {
    if (!ctx?.modelRegistry) return;
    const n = pinSelectedImageModel(pi, ctx.modelRegistry, imageConfig(ctx));
    if (n > 0 && n !== lastPinned) {
      lastPinned = n;
      // Goes to process stderr; confirms pin ran at least once this session.
      console.warn(
        JSON.stringify({
          message: "bosagent pinned image models for generate_image",
          count: n,
        }),
      );
    }
  };

  const imageModelGate = createImageModelGate(imageConfig);
  const imageCapability = createImageAdmission(gatewayImageCapability(baseUrl!, apiKey!));
  // Handler signature is (event, ctx). Pin before turns and again at tool start
  // so a mid-turn catalog refresh cannot leave glm-image on openai-completions.
  pi.on("session_start", (event: unknown, ctx: { modelRegistry?: ModelRegistry }) => {
    imageRetry.reset();
    imageCapability.endTurn();
    pin(event, ctx);
  });
  pi.on("before_agent_start", (event: BeforeAgentStartEvent, ctx: { modelRegistry?: ModelRegistry }) => {
    if (event.reason === "prompt") {
      imageRetry.reset();
      imageCapability.startTurn();
    }
    pin(event, ctx);
  });
  pi.on("agent_end", () => imageCapability.endTurn());
  pi.on("tool_execution_start", pin);
  registerImageToolHooks(pi, imageModelGate, imageCapability, imageRetry);
}

function registerImageToolHooks(
  pi: ExtensionAPI,
  imageModelGate: ReturnType<typeof createImageModelGate>,
  imageCapability: ReturnType<typeof createImageAdmission>,
  imageRetry: ReturnType<typeof createImageRetryGuard>,
) {
  pi.on(
    "tool_call",
    (event, ctx) => {
      const input = event.input as Record<string, unknown>;
      const retryBlocked = imageRetry.onToolCall(event.toolName, input);
      if (retryBlocked) return retryBlocked;
      const binding = imageModelGate.onToolCall(event.toolName, input, ctx);
      if (!binding) return undefined;
      if (binding.block) return imageRetry.block(binding.reason ?? IMAGE_API_UNAVAILABLE_BLOCK);
      return imageCapability.beforeCall(event.toolCallId, ctx).then(reason => {
        if (reason === IMAGE_ATTEMPT_LIMIT) return { block: true, reason };
        return reason ? imageRetry.block(reason) : binding;
      });
    },
  );
  pi.on(
    "tool_result",
    (event: {
      toolName: string;
      input?: Record<string, unknown>;
      content?: { type?: string; text?: string }[];
      isError?: boolean;
    }) =>
      imageRetry.onToolResult(event.toolName, event.input, event.content, event.isError),
  );
}
