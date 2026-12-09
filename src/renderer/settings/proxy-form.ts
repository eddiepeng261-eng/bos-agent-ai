import type { ProxyPreferences } from "../../shared/settings";

/** Text draft shape: the proxy form saves on commit, not per keystroke. */
export type ProxyFormInput = {
  enabled: boolean;
  host: string;
  port: string;
  bypassText: string;
};

export const emptyProxyForm = (): ProxyFormInput => ({
  enabled: false,
  host: "",
  port: "",
  bypassText: "",
});

export function proxyFormFromPreferences(
  preferences: ProxyPreferences,
): ProxyFormInput {
  return {
    enabled: preferences.enabled,
    host: preferences.host,
    port: preferences.port > 0 ? String(preferences.port) : "",
    bypassText: preferences.bypass.join(","),
  };
}

/**
 * Null only when the port text is invalid: an empty port stores 0 and an
 * empty host stores as-is, both inactive by design; a non-empty invalid
 * port must not silently discard the user's typo.
 */
export function proxyPreferencesFromForm(
  input: ProxyFormInput,
): ProxyPreferences | null {
  const portText = input.port.trim();
  const bypass = input.bypassText
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (portText === "") {
    return {
      enabled: input.enabled,
      host: input.host.trim(),
      port: 0,
      bypass,
    };
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {
    enabled: input.enabled,
    host: input.host.trim(),
    port,
    bypass,
  };
}
