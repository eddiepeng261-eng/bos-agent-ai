import { queryOptions } from "@tanstack/react-query";
import {
  classifyGeneratedImageFailure,
  type GeneratedImageIdentity,
  type GeneratedImagePreview,
} from "../../shared/generated-image";

export type GeneratedImageActivity = "waiting" | "running" | "failed";

/** Live OMP may still label the card `write` while path is xd://generate_image. */
export function isGeneratedImageTool(tool: {
  name: string;
  args?: string;
}): boolean {
  if (tool.name === "generate_image") return true;
  return (
    tool.name === "write" &&
    typeof tool.args === "string" &&
    tool.args.includes("xd://generate_image")
  );
}

export function generatedImageFailureForTools(
  tools: readonly { name: string; status: string; args?: string; output?: string }[],
) {
  for (let index = tools.length - 1; index >= 0; index -= 1) {
    const tool = tools[index];
    if (tool.status !== "error" || !isGeneratedImageTool(tool)) continue;
    const failure = classifyGeneratedImageFailure(tool.output ?? "");
    if (failure) return failure;
  }
  return null;
}

const MAX_LIVE_IMAGE_COUNT = 3;

function countFromGenerateImageArgs(args: string | undefined): number {
  if (typeof args !== "string" || !args.trim()) return 1;
  try {
    const parsed: unknown = JSON.parse(args);
    const root =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    if (!root) return 1;
    const content =
      root.content && typeof root.content === "object" && !Array.isArray(root.content)
        ? (root.content as Record<string, unknown>)
        : root;
    const raw = content.count ?? root.count;
    const count = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isInteger(count)) return 1;
    return Math.min(MAX_LIVE_IMAGE_COUNT, Math.max(1, count));
  } catch {
    return 1;
  }
}

/** Placeholders for in-flight generate_image calls only (not finished ones). */
export function generatedImagePlaceholderCount(
  tools: readonly { name: string; status: string; args?: string }[],
): number {
  const inflight = tools.filter(
    (tool) =>
      isGeneratedImageTool(tool) &&
      (tool.status === "running" || tool.status === "pending"),
  );
  if (!inflight.length) return 1;
  const total = inflight.reduce(
    (sum, tool) => sum + countFromGenerateImageArgs(tool.args),
    0,
  );
  return Math.min(MAX_LIVE_IMAGE_COUNT, Math.max(1, total));
}

/** Visible reply state for generate_image. Finished images can show beside this. */
export function generatedImageActivity(
  tools: readonly { name: string; status: string; args?: string }[],
  hasImages: boolean,
  options?: { stopped?: boolean },
): GeneratedImageActivity | null {
  const images = tools.filter(isGeneratedImageTool);
  if (images.some((tool) => tool.status === "running")) {
    return options?.stopped ? "failed" : "running";
  }
  if (images.some((tool) => tool.status === "pending")) {
    return options?.stopped ? "failed" : "waiting";
  }
  // All image tools finished: keep thumbs if any succeeded; else show failure.
  if (hasImages) return null;
  if (images.some((tool) => tool.status === "error")) return "failed";
  if (options?.stopped && images.length > 0) return "failed";
  return null;
}

/**
 * OMP does not report generate_image percent. Approach 95% over ~20s so the
 * placeholder never claims completion before the tool ends.
 */
export function fakeGeneratedImageProgress(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  if (elapsedMs >= 45_000) return 95;
  return Math.min(94, Math.floor(95 * (1 - Math.exp(-elapsedMs / 14_000))));
}

export function generatedImagePreviewQueryOptions(
  sessionId: string | undefined,
  image: GeneratedImageIdentity | null,
  load: (image: GeneratedImageIdentity) => Promise<GeneratedImagePreview>,
) {
  return queryOptions({
    queryKey: ["generated-image", sessionId ?? null, image] as const,
    queryFn: () => (image ? load(image) : null),
    enabled: !!sessionId && image !== null,
    networkMode: "always",
    retry: false,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
  });
}
