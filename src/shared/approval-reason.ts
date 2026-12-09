/** The reviewer answers in prose; surfaces show its conclusion, not the reply. */
export function splitReviewReason(text: string): { head: string; rest: string } {
  const clean = text.trim();
  const sentence = clean.match(/^[\s\S]*?(?:[。！？]|[.!?](?=\s|$))/u)?.[0];
  if (sentence && sentence.length <= 160)
    return { head: sentence, rest: clean.slice(sentence.length).trim() };
  if (clean.length <= 160) return { head: clean, rest: "" };
  return { head: `${clean.slice(0, 160).trimEnd()}…`, rest: clean.slice(160).trim() };
}
