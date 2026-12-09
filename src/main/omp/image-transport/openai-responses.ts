import { isImageGeneratorModel } from '../../../shared/image-model.js';

/** Only the official OpenAI endpoint has the Responses image-tool contract. */
export function useOpenAiResponsesImage(baseUrl: string, connectionApi: string | undefined, model: string): boolean {
  try {
    const url = new URL(baseUrl);
    return connectionApi === 'openai' && url.protocol === 'https:' && url.host === 'api.openai.com' &&
      url.pathname.replace(/\/+$/u, '') === '/v1' && !isImageGeneratorModel(model);
  } catch { return false; }
}

export type ResponsesImageInput = { bytes: Uint8Array; mimeType: string };

function dataUrl(image: ResponsesImageInput): string {
  return `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString('base64')}`;
}

/** Responses needs the reference inline; the whole tool call edits that input. */
function requestInput(prompt: string, inputs: readonly ResponsesImageInput[]): unknown {
  if (inputs.length === 0) return prompt;
  return [{ role: 'user', content: [
    { type: 'input_text', text: prompt },
    ...inputs.map(image => ({ type: 'input_image', detail: 'auto', image_url: dataUrl(image) })),
  ] }];
}

export async function generateOpenAiResponsesImage(options: {
  baseUrl: string; apiKey: string; model: string; prompt: string; size?: string;
  inputs?: readonly ResponsesImageInput[];
  fetchImpl: typeof fetch; signal: AbortSignal;
}): Promise<Array<{ data: { kind: 'base64'; bytes: string; mimeType: string } }>> {
  const inputs = options.inputs ?? [];
  const response = await options.fetchImpl(`${options.baseUrl.replace(/\/+$/u, '')}/responses`, {
    method: 'POST',
    headers: { authorization: `Bearer ${options.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: options.model, input: requestInput(options.prompt, inputs),
      tools: [{ type: 'image_generation', ...(inputs.length > 0 ? { action: 'edit' } : {}),
        ...(options.size ? { size: options.size } : {}) }],
      tool_choice: { type: 'image_generation' } }),
    signal: options.signal,
  });
  if (!response.ok) throw new Error(`Image request failed (HTTP ${response.status})`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || !('output' in payload) || !Array.isArray(payload.output)) return [];
  return payload.output.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object' || !('type' in item) || item.type !== 'image_generation_call' ||
      !('status' in item) || item.status !== 'completed' || !('result' in item) ||
      typeof item.result !== 'string' || !item.result) return [];
    return [{ data: { kind: 'base64' as const, bytes: item.result, mimeType: 'image/png' } }];
  });
}
