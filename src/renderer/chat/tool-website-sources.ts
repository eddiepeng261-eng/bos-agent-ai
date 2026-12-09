import { websiteOrigin } from "../../shared/site-icons";

/** Only explicit search-result records or the pinned OMP source-list format. Never scan prose links. */
export function toolWebsiteSources(name: string, output: string): string[] {
  if (
    !/(?:web_?search|search_?query)$/i.test(name) ||
    !output ||
    output.length > 200000
  )
    return [];
  const origins = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string") return;
    const origin = websiteOrigin(value);
    if (origin && origins.size < 8) origins.add(origin);
  };
  try {
    const data: unknown = JSON.parse(output);
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const key of ["sources", "results", "citations"]) {
        const records = (data as Record<string, unknown>)[key];
        if (!Array.isArray(records)) continue;
        for (const item of records.slice(0, 50)) {
          if (item && typeof item === "object" && !Array.isArray(item))
            add(item.url);
        }
      }
    }
  } catch {
    // @oh-my-pi/pi-coding-agent web/search/index.ts formatForLLM:
    // [1] Source title\n    https://source.example/page
    for (const match of output.matchAll(
      /^\[\d+\] [^\r\n]+\r?\n {4}(https:\/\/[^\s]+)\s*$/gm,
    ))
      add(match[1]);
  }
  return [...origins];
}
