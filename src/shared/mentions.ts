import { isDeniedReviewPath } from "./review";

export const MENTION_LIMIT = 20;
export const DIR_LISTING_LIMIT = 80;

// Rich-text Markdown escapes underscores; decode only inside a matched path.
const MENTION_PATTERN =
  /(^|[\s(])@((?:[A-Za-z0-9_.]|\\_)(?:[A-Za-z0-9_./-]|\\_)*)/g;

export function extractMentionPaths(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const raw = (match[2] ?? "").replaceAll("\\_", "_").replaceAll("\\", "/");
    const path = raw.replace(/\/+$/, "");
    if (!path || isDeniedReviewPath(path) || seen.has(path)) continue;
    seen.add(path);
    found.push(path);
    if (found.length >= MENTION_LIMIT) break;
  }
  return found;
}

export function mentionTrigger(text: string, cursor: number): string | null {
  const before = text.slice(0, Math.max(0, cursor));
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && /[A-Za-z0-9_./-]/.test(before.charAt(at - 1))) return null;
  const query = before.slice(at + 1);
  if (query.includes(" ") || query.includes("\n")) return null;
  return query;
}
