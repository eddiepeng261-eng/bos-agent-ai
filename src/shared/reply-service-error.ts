import { replyErrorsZh } from "./locales/reply-errors";

type ServiceErrorKey = keyof typeof replyErrorsZh;

export function modelAccessBlockMessage(error: string, httpStatus?: unknown): string | undefined {
  if (httpStatus !== undefined && httpStatus !== 403) return;
  // The page includes inline styles and a logo ahead of the denial message.
  const page = error.slice(0, 16_384);
  if (
    /^\s*(?:(?:Error:\s*)?(?:HTTP(?:\/\d(?:\.\d)?)?\s+)?403(?:\s+Forbidden)?[\s:]+)?(?:<!doctype\s+html\b|<html[\s>])/i.test(page) &&
    /<p(?:\s[^>]*)?>\s*Unable to load site\s*<\/p>/i.test(page) &&
    /\bRay ID\s*:\s*[0-9a-f]{16}\b/i.test(page)
  ) {
    return replyErrorsZh.access_blocked;
  }
}

// Diagnostic classification deliberately accepts broad hints. User-facing
// causes need narrower signatures: a disk quota or process exit code is not
// evidence of a model-service quota or HTTP failure.
function serviceErrorKey(text: string): ServiceErrorKey | undefined {
  const status = Number(/(?:^\s*(?:Error:\s*)?|\bHTTP(?:\/\d(?:\.\d)?)?\s+|\bstatus(?:\s*code)?\s*[:=]?\s*)([45]\d\d)\b/i.exec(text)?.[1]);
  if (/ChatGPT usage limit/i.test(text)) return "chatGptQuota";
  if (status === 402 || /insufficient[_ -](?:quota|balance|credits)|exceeded your current quota|usage[_ -]limit|credit balance (?:is )?too low|credits? (?:exhausted|depleted)/i.test(text)) return "quota";
  if (/context[_ -](?:length_exceeded|limit|window)|maximum context (?:length|window)|prompt.{0,20}too long/i.test(text)) return "context_limit";
  if (status === 401 || /invalid[_ -](?:api[_ -])?key|invalid_api_key|authentication[_ -](?:error|failed)|token[_ -]expired/i.test(text)) return "authentication";
  if (status === 429 || /rate[_ -]limit|too many requests/i.test(text)) return "rate_limit";
  if (status === 403) return "permission";
  // Existing timeout handling owns gateway timeouts.
  if (status >= 500 && status !== 504) return "upstream";
}

/** Share known causes between live presentation and safe SDK persistence.
 * Only fixed messages leave this boundary; provider bodies, plan names and
 * relative retry estimates must not become persistent account facts. */
export function replyServiceError(error: string) {
  const text = error.slice(0, 4096);
  let key = (Object.keys(replyErrorsZh) as ServiceErrorKey[])
    .find(candidate => text === replyErrorsZh[candidate]);
  key ??= modelAccessBlockMessage(error) ? "access_blocked" : serviceErrorKey(text);
  if (!key) return;
  return {
    code: key === "chatGptQuota" ? "quota" : key === "access_blocked" ? "permission" : key,
    message: replyErrorsZh[key],
    displayKey: `replyErrors.${key}`,
  };
}
