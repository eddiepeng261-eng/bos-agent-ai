// Applies to voluntarily supplied text too. Consent never authorizes credentials.
// This detects known forms, not unknown secrets in prose, code or images.
const credentials: readonly RegExp[] = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk-[a-zA-Z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[0-9]{10,}-[a-zA-Z0-9-]{20,}\b/,
  /\b(?:authorization|proxy-authorization)["']?\s*[:=]\s*["']?\S+/i,
  /\bbearer\s+[a-zA-Z0-9_\-.]+/i,
  /\b(?:cookie|set-cookie)["']?\s*[:=]\s*["']?\S+/i,
  /(?:password|passwd|api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\s*["']?\s*[:=]\s*["']?\S+/i,
  /(?:^|\s)--(?:api-key|password|token|secret|user|cookie)(?:\s+|=)\S+/i,
  /(?:^|\s)-(?:u|b)\s+["']?\S+/i,
  /\bhttps?:\/\/[^\s/:@]+:[^\s/@]+@/i,
];
export function containsDiagnosticCredential(text: string): boolean {
  return credentials.some(pattern => pattern.test(text));
}
export function redactDiagnosticCredentials(text: string): { readonly text: string; readonly redacted: boolean } {
  if (!containsDiagnosticCredential(text)) return { text, redacted: false };
  // Remove complete (or unterminated) PEM blocks before line filtering. Keeping
  // the Base64 lines would leave a reconstructible private key after its header.
  let redacted = false;
  const withoutPrivateKeys = text.replace(
    /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/gi,
    () => { redacted = true; return '[private key omitted]'; },
  );
  const safe = withoutPrivateKeys.split(/\r?\n/).map(line => {
    if (!containsDiagnosticCredential(line)) return line;
    redacted = true;
    return '[credential-bearing line omitted]';
  }).join('\n');
  return { text: safe, redacted };
}
