/** Separate an explicit opening heading for presentation; never rewrite stored text. */
export function processNarrationPreview(text: string): { title: string | null; body: string; preview: string } {
  const heading = /^ {0,3}(?:【([^】\n]{1,100})】|\*\*([^*\n]{1,100})\*\*|#{1,4}[ \t]+([^\n]{1,100}))[ \t]*\r?\n[ \t]*\r?\n([\s\S]*)$/.exec(text);
  const title = heading ? (heading[1] ?? heading[2] ?? heading[3]).trim() : null;
  const body = heading ? heading[4] : text;
  return { title, body, preview: body.replace(/\s+/g, " ").trim() };
}
