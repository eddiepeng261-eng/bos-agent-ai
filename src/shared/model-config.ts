import { z } from "zod";

export const thinkingSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const modelThinkingCapabilitySchema = z.object({
  reasoning: z.boolean(),
  thinkingLevels: z.array(thinkingSchema).min(1).max(thinkingSchema.options.length).readonly(),
}).strict().readonly();
export type ModelThinkingCapability = z.infer<typeof modelThinkingCapabilitySchema>;
export const configInputSchema = z
  .object({
    provider: z.string().min(1).max(120),
    model: z.string().min(1).max(200),
    thinking: thinkingSchema,
    tools: z.array(
      z.enum(["read", "ls", "find", "grep", "write", "edit", "bash"]),
    ),
    // Keep legacy boolean inputs compatible; context compaction and auto-retry are always enabled.
    compaction: z.boolean().default(true).transform((): boolean => true),
    retry: z.boolean().default(true).transform((): boolean => true),
    revision: z.string(),
    localExecutionAccepted: z.boolean().optional(),
    custom: z
      .object({
        provider: z.string().regex(/^[a-zA-Z0-9_-]+$/),
        model: z.string().min(1),
        baseUrl: z.string().url(),
        api: z.enum([
          "openai-completions",
          "openai-responses",
          "anthropic-messages",
          "google-generative-ai",
        ]),
        reasoning: z.boolean(),
      })
      .optional(),
  })
  .strict();
export const configSchema = configInputSchema.omit({ custom: true }).extend({
  provider: z.string(),
  model: z.string(),
  models: z.array(
    z.object({
      provider: z.string(),
      id: z.string(),
      name: z.string(),
      reasoning: z.boolean(),
      thinkingLevels: z.array(thinkingSchema).optional(),
      /** Custom OpenAI-compatible connections carry a user-facing label;
       *  builtin providers resolve their name in the renderer catalog. */
      providerLabel: z.string().optional(),
    }),
  ),
  /** Image generators for the composer picker; kept off the chat model list. */
  imageModels: z.array(
    z.object({
      provider: z.string(),
      id: z.string(),
      name: z.string(),
      providerLabel: z.string().optional(),
    }),
  ),
  /** Selected image role for the current chat provider, if any. */
  imageModel: z
    .object({
      provider: z.string(),
      id: z.string(),
    })
    .nullable(),
  thinkingBySession: z.record(z.string(), thinkingSchema).optional(),
  credentials: z.array(z.string()),
  reauth: z.array(z.string()),
  settingsText: z.string(),
  modelsText: z.string(),
  error: z.string().nullable(),
});

export type ThinkingLevel = z.infer<typeof thinkingSchema>;
export type ConfigInput = z.infer<typeof configInputSchema>;
export type AppConfig = z.infer<typeof configSchema>;

export function supportedThinkingLevels(model: AppConfig["models"][number] | undefined): ThinkingLevel[] {
  return model?.thinkingLevels ?? (model?.reasoning ? [...thinkingSchema.options] : ["off"]);
}

/** Match OMP clamping when a saved preference meets another model. */
export function effectiveThinking(level: ThinkingLevel, levels: readonly ThinkingLevel[]): ThinkingLevel {
  if (levels.includes(level)) return level;
  return [...levels].reverse().find(candidate => candidate !== "off" && thinkingSchema.options.indexOf(candidate) <= thinkingSchema.options.indexOf(level)) ?? levels[0] ?? "off";
}
