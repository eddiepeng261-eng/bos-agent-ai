import { z } from "zod";

export function readQueryArguments(json: string): Record<string, unknown> {
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a JSON object");
  return value as Record<string, unknown>;
}

export const scheduledReadQuerySchema = z.strictObject({
  server: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
  tool: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/),
  argumentsJson: z.string().max(8_192).refine((json) => {
    try { readQueryArguments(json); return true; }
    catch { return false; }
  }, "Expected fixed MCP arguments as a JSON object"),
});
export type ScheduledReadQuery = z.infer<typeof scheduledReadQuerySchema>;

export function isScheduledReadQueryRequest(name: string, args: unknown): boolean {
  if (name !== "create_scheduled_task") return false;
  try {
    const value = typeof args === "string" ? JSON.parse(args) : args;
    return Boolean(value && typeof value === "object" && Object.hasOwn(value, "readQuery"));
  } catch {
    return false;
  }
}
