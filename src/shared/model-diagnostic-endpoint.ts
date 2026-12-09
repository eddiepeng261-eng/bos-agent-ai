/** Connection diagnostics retain endpoints by explicit product policy, never URL credentials. */
export function modelDiagnosticEndpoint(input: string, credential = ""): string | undefined {
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol)) return undefined;
    url.username = ""; url.password = ""; url.hash = "";
    // Unknown query values may carry provider-specific credentials. Keep only
    // protocol selectors; retain names so the request shape remains visible.
    for (const [name, value] of url.searchParams) {
      if ((name === "alt" && value === "sse") || (name === "api-version" && /^\d{4}-\d{2}-\d{2}(?:-preview)?$/.test(value))) continue;
      url.searchParams.set(name, "[redacted]");
    }
    if (credential) {
      url.pathname = url.pathname.split(credential).join("[redacted]")
        .split(encodeURIComponent(credential)).join("[redacted]");
      // Different percent-encoding casing must not reveal a credential either.
      url.pathname = url.pathname.split('/').map(segment => {
        try { return decodeURIComponent(segment).includes(credential) ? "[redacted]" : segment; }
        catch { return "[redacted]"; }
      }).join('/');
      if (url.hostname.includes(credential)) return undefined;
    }
    const result = url.toString();
    if (credential && (result.includes(credential) || result.includes(encodeURIComponent(credential)))) return undefined;
    return result.length <= 1024 ? result : undefined;
  } catch { return undefined; }
}

export function isModelDiagnosticEndpoint(value: string): boolean {
  return modelDiagnosticEndpoint(value) === value;
}

/** OpenAI sends the selected model in JSON, so the URL alone cannot diagnose a typo. */
export function modelDiagnosticId(value: string | undefined, credential: string): string | undefined {
  return value && /^[A-Za-z0-9._:/-]{1,200}$/.test(value) && (!credential || !value.includes(credential)) ? value : undefined;
}
