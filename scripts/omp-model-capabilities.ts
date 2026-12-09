// Bundled Bun only: use exactly the same model normalization as OMP. No auth,
// project discovery or network access is required to read its pinned catalog.
import { getBundledModel, isGeneratedProvider } from "@oh-my-pi/pi-catalog/models";
import { finalizeCustomModel } from "@oh-my-pi/pi-coding-agent/config/custom-models";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { z } from "zod";

const input = z.array(z.object({
  provider: z.string().min(1).max(120),
  id: z.string().min(1).max(200),
  custom: z.object({
    api: z.enum(["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]),
    baseUrl: z.string().url(),
  }).optional(),
})).max(25000).parse(JSON.parse(await Bun.stdin.text()));
const output = input.map(({ provider, id, custom }) => {
  const model = custom
    ? finalizeCustomModel({ provider, id, ...custom }, { useDefaults: true })
    : isGeneratedProvider(provider) ? getBundledModel(provider, id) : undefined;
  const efforts = model ? getSupportedEfforts(model) : [];
  return {
    provider, id, reasoning: model?.reasoning ?? false,
    thinkingLevels: model?.thinking?.requiresEffort && efforts.length ? [...efforts] : ["off", ...efforts],
  };
});
process.stdout.write(JSON.stringify(output));
