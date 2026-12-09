export type ImageCapability = "supported" | "unsupported" | "unknown" | "api-unavailable";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** Only output capability is evidence. Catalogues commonly list input modalities alone. */
export function imageCapabilityFromCatalogEntry(entry: unknown): ImageCapability {
  const model = record(entry);
  const explicit = typeof model.supports_image_generation === "boolean"
    ? model.supports_image_generation : undefined;
  const outputs = model.output_modalities ?? record(model.architecture).output_modalities;
  const imageOutput = Array.isArray(outputs) && outputs.length > 0 &&
    outputs.every(value => typeof value === "string" && value.trim().length > 0)
    ? outputs.some(value => value.toLowerCase() === "image")
    : undefined;
  if (explicit !== undefined && imageOutput !== undefined && explicit !== imageOutput) return "unknown";
  const supported = explicit ?? imageOutput;
  return supported === undefined ? "unknown" : supported ? "supported" : "unsupported";
}
