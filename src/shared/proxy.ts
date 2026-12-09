import { z } from "zod";
import { proxyPreferencesSchema } from "./settings.js";

export function proxyEndpoint(host: string, port: number): string | undefined {
  host = host.trim();
  if (!host || /[\s/@?#\\]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535)
    return undefined;
  const address = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const endpoint = `http://${address}:${port}`;
  return URL.canParse(endpoint) ? endpoint : undefined;
}

/**
 * Main-side connectivity probe. The probe target is fixed and finite reasons
 * only: the renderer shows the outcome, the wire detail stays in Main.
 */
export const proxyCommandSchema = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("test"), proxy: proxyPreferencesSchema })
    .strict(),
]);
export type ProxyCommand = z.infer<typeof proxyCommandSchema>;

export const proxyTestResultSchema = z
  .object({
    ok: z.boolean(),
    httpStatus: z.number().int().min(200).max(599).optional(),
    reason: z
      .enum(["timeout", "dns_failed", "connect_failed", "invalid_address", "http_status", "unknown"])
      .optional(),
  })
  .strict();
export type ProxyTestResult = z.infer<typeof proxyTestResultSchema>;
