import type { Root, RootContent } from "mdast";
import type { ConversationReferenceRanges } from "../../shared/composer-shortcuts";

/** Keep titles literal while the surrounding message goes through Markdown. */
export function conversationReferenceMarkdown(text: string, ranges: ConversationReferenceRanges) {
  const usedPrefixes = new Set(text.match(/\uE000\d+:/g));
  let serial = 0;
  while (usedPrefixes.has(`\uE000${serial}:`)) serial++;
  const prefix = `\uE000${serial}:`;
  const token = (index: number) => `${prefix}${index}\uE001`;
  const pattern = new RegExp(`${prefix}(\\d+)\uE001`, "g");
  const labels: string[] = [];
  let offset = 0;
  const markdown = ranges.map(({ start, end }, index) => {
    labels.push(text.slice(start, end));
    const segment = text.slice(offset, start) + token(index);
    offset = end;
    return segment;
  }).join("") + text.slice(offset);

  function visit(node: Root | RootContent): void {
    if ("value" in node && typeof node.value === "string") {
      node.value = node.value.replace(pattern, (value, index: string) => labels[Number(index)] ?? value);
    }
    if (!("children" in node)) return;
    node.children = node.children.flatMap((child): RootContent[] => {
      if (child.type !== "text") {
        visit(child);
        return [child];
      }
      const result: RootContent[] = [];
      let start = 0;
      for (const match of child.value.matchAll(pattern)) {
        const index = Number(match[1]);
        const label = labels[index];
        const feedId = ranges[index]?.feedId;
        if (label === undefined) continue;
        if (match.index > start) result.push({ type: "text", value: child.value.slice(start, match.index) });
        result.push({
          type: "emphasis",
          data: { hName: "span", hProperties: {
            className: ["conversation-reference"],
            ...(feedId ? { "data-conversation-feed": feedId } : {}),
          } },
          children: [{ type: "text", value: label }],
        });
        start = match.index + match[0].length;
      }
      if (start < child.value.length) result.push({ type: "text", value: child.value.slice(start) });
      return result;
    }) as typeof node.children;
  }

  return { markdown, plugin: () => visit };
}
