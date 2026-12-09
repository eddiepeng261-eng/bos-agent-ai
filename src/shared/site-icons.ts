import { z } from "zod";

export const SITE_ICON_CHANNEL = "bosagent:site-icon";
/** Origin only. No page path, credentials, query, port, or local hostnames cross IPC. */
export function websiteOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      host.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      /\.(?:local|localhost|internal|intranet|lan|home|test|invalid|example|onion)$/.test(
        host,
      )
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}
export const siteIconRequestSchema = z
  .string()
  .max(300)
  .refine((value) => websiteOrigin(value) === value);
export const siteIconResultSchema = z
  .string()
  .max(180000)
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
  .nullable();
export interface SiteIconBridge {
  siteIcon?: (origin: string) => Promise<string | null>;
}
