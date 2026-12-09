export const DIAGNOSTIC_FAILURE_REASONS = Object.freeze([
  'authentication', 'rate_limit', 'quota', 'context_limit', 'timeout', 'network',
  'permission', 'not_found', 'invalid_request', 'upstream', 'empty_reply', 'stdout_closed', 'protocol_invalid', 'process_exit', 'schema_invalid', 'unknown',
] as const);
export type DiagnosticFailureReason = typeof DIAGNOSTIC_FAILURE_REASONS[number];
export type DiagnosticFailureClassification = Readonly<{ reasonCode: DiagnosticFailureReason; httpStatus?: number }>;

export const DIAGNOSTIC_ERROR_NAMES = Object.freeze(['Error', 'TypeError', 'SyntaxError', 'AbortError', 'TimeoutError', 'FetchError', 'SocketError', 'ZodError'] as const);
export const DIAGNOSTIC_ERROR_CODES = Object.freeze([
  'EACCES', 'EPERM', 'EBUSY', 'ENOENT', 'ENOSPC', 'EROFS', 'EEXIST', 'EISDIR', 'ENOTDIR', 'EMFILE', 'ENFILE',
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_ABORTED', 'UND_ERR_DESTROYED', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED', 'ABORT_ERR', 'ERR_CANCELED',
] as const);
export type DiagnosticErrorFact = Readonly<{ name?: typeof DIAGNOSTIC_ERROR_NAMES[number]; code?: typeof DIAGNOSTIC_ERROR_CODES[number] }>;

/** Bounded, content-free error provenance shared by operation boundaries. */
export function captureDiagnosticErrorChain(error: unknown): readonly DiagnosticErrorFact[] {
  const chain: DiagnosticErrorFact[] = [];
  const seen = new Set<object>();
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object' && !seen.has(current); depth++) {
    seen.add(current);
    try {
      const value = current as { name?: unknown; code?: unknown; cause?: unknown; error?: unknown };
      const name = DIAGNOSTIC_ERROR_NAMES.find(candidate => candidate === value.name);
      const code = DIAGNOSTIC_ERROR_CODES.find(candidate => candidate === value.code);
      if (name || code) chain.push({ ...(name ? { name } : {}), ...(code ? { code } : {}) });
      current = value.cause ?? value.error;
    } catch { break; }
  }
  return chain;
}

// Inspect only fixed error members, with bounded depth and text. Never serialize
// an error/frame, traverse response bodies, or return any inspected text.
function inspect(error: unknown, depth = 0): { text: string; httpStatus?: number; cancelled: boolean } {
  if (typeof error === 'string') return { text: error.slice(0, 2048), cancelled: false };
  if (!error || typeof error !== 'object' || depth >= 3) return { text: '', cancelled: false };
  const value = error as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ['name', 'code', 'type', 'message', 'errorMessage']) {
    if (typeof value[key] === 'string') parts.push((value[key] as string).slice(0, 512));
  }
  let httpStatus: number | undefined;
  for (const key of ['status', 'statusCode', 'httpStatus']) {
    const status = value[key];
    const numeric = typeof status === 'string' && /^\d{3}$/.test(status) ? Number(status) : status;
    if (typeof numeric === 'number' && Number.isInteger(numeric) && numeric >= 400 && numeric <= 599) { httpStatus = numeric; break; }
  }
  let cancelled = value.name === 'AbortError' || value.code === 'ABORT_ERR' || value.code === 'ERR_CANCELED' || value.code === 'cancelled' || value.type === 'cancelled';
  for (const key of ['error', 'cause', 'response']) {
    const nested = inspect(value[key], depth + 1);
    if (nested.text) parts.push(nested.text);
    httpStatus ??= nested.httpStatus;
    cancelled ||= nested.cancelled;
  }
  return { text: parts.join(' ').slice(0, 4096), ...(httpStatus !== undefined ? { httpStatus } : {}), cancelled };
}

export function isDiagnosticCancellation(error: unknown): boolean {
  const inspected = inspect(error);
  return inspected.cancelled ||
    /(?:^|\s)(?:AbortError|ABORT_ERR|ERR_CANCELED)(?::|\s|$)/.test(inspected.text) ||
    /^(?:Error[: ]+)?(?:request |operation |tool execution )?(?:was )?(?:aborted|cancelled|canceled)(?: by (?:the )?user)?[.!]?$/i.test(inspected.text);
}

export function classifyDiagnosticFailure(error: unknown): DiagnosticFailureClassification {
  const inspected = inspect(error);
  const text = inspected.text;
  const status = inspected.httpStatus ?? Number(/\b(?:HTTP(?:\/\d(?:\.\d)?)?\s*|status(?:\s*code)?[\s:=]*)([45]\d\d)\b/i.exec(text)?.[1] ?? /\b(401|402|403|408|429|5\d\d)\b/.exec(text)?.[1] ?? 0);
  let reasonCode: DiagnosticFailureReason = 'unknown';
  if (/OMP RPC process closed stdout/i.test(text)) reasonCode = 'stdout_closed';
  else if (/OMP.*(?:invalid JSON|invalid.*frame|protocol)|OMP RPC (?:response is invalid|(?:frame|chunk|stdout).*(?:invalid|incomplete|exceeds|missing|interrupted|must be))|protocol.*(?:invalid|malformed)/i.test(text)) reasonCode = 'protocol_invalid';
  else if (/OMP process exited/i.test(text)) reasonCode = 'process_exit';
  else if (/ZodError/.test(text)) reasonCode = 'schema_invalid';
  else if (status === 402 || /insufficient[_ -](?:quota|balance)|quota|credit(?:s)? (?:exhausted|balance)|billing|usage limit/i.test(text)) reasonCode = 'quota';
  else if (/context[_ -](?:length|limit|window)|maximum context|too many tokens|prompt.{0,20}too long/i.test(text)) reasonCode = 'context_limit';
  else if (status === 401 || /authentication|unauthorized|invalid[_ -](?:api[_ -])?key|invalid_api_key/i.test(text)) reasonCode = 'authentication';
  else if (status === 429 || /rate[_ -]limit|too many requests/i.test(text)) reasonCode = 'rate_limit';
  else if (status === 403 || /permission|forbidden|EACCES|EPERM/i.test(text)) reasonCode = 'permission';
  // A stream watchdog firing reports a stall, not the word timeout: providers
  // word it "stream stalled while waiting for the next event". Treat it as the
  // elapsed deadline it is, so reports stop filing a real hang as `unknown`.
  else if (status === 408 || status === 504 || /time(?:d)?[ _-]?out|ETIMEDOUT|stream stall|stalled while waiting/i.test(text)) reasonCode = 'timeout';
  else if (/ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|fetch failed|network|socket|connection (?:closed|lost|reset)/i.test(text)) reasonCode = 'network';
  else if (status === 404 || /not[_ -]found|ENOENT/i.test(text)) reasonCode = 'not_found';
  else if (status >= 500) reasonCode = 'upstream';
  else if ((status >= 400 && status < 500) || /invalid[_ -]request|bad request/i.test(text)) reasonCode = 'invalid_request';
  return { reasonCode, ...(status >= 400 && status <= 599 ? { httpStatus: status } : {}) };
}
