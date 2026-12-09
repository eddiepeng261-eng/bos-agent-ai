import { readCredentialProviders } from "../credential-store.js";
import type { AuthSnapshot } from "../../shared/auth-types.js";

/** Healthy connections remain selectable; store-wide failures reject and selected secrets are checked at execution. */
export async function listConfiguredProviders(
  credentials: { listProviders(): Promise<string[]> },
  oauthManager: { snapshot(): Promise<AuthSnapshot> },
): Promise<string[]> {
  const [listing, oauth] = await Promise.all([readCredentialProviders(credentials), oauthManager.snapshot()]);
  const keys = listing.providers;
  const owned = new Set(oauth.providers.filter(row => row.credentialType === "oauth").map(row => row.providerId));
  return [...new Set([
    ...keys.filter(id => id !== "openai-codex" && !owned.has(id) && !id.startsWith("mcp.") && !id.startsWith("mcp-oauth.") && !id.startsWith("figma.")),
    ...oauth.providers.filter(row => row.status === "configured").map(row => row.providerId),
  ])];
}
