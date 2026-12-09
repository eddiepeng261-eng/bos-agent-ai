import type { Root, RootContent } from "mdast";

export type PlainFileReference = { value: string; start: number; end: number };

/** Candidates only: Main still decides whether a workspace file is accessible. */
export function plainFileReferences(text: string): PlainFileReference[] {
  const references: PlainFileReference[] = [];
  // A whole table cell/text node may contain a filename with spaces.
  const trimmed = text.trim();
  if (/^[^\n\r|`*<>"“”‘’，。；：！？()\[\]]+\.[a-z][a-z\d._+-]*$/i.test(trimmed)) {
    const start = text.indexOf(trimmed);
    references.push({ value: trimmed, start, end: start + trimmed.length });
  }
  const pattern = /[^\s|`*<>"“”‘’，。；：！？()\[\]]+\.[a-z][a-z\d._+-]*(?=$|[\s|`*<>"“”‘’，。；：！？()\[\]])/gi;
  for (const match of text.matchAll(pattern)) {
    if (!references.some((item) => item.start === match.index && item.value === match[0]))
      references.push({ value: match[0], start: match.index, end: match.index + match[0].length });
  }
  return references;
}

/** Promote only validated prose references; never rewrite existing links or code. */
export function remarkWorkspaceFiles(options: { canOpen: (path: string) => boolean }) {
  return (tree: Root) => {
    const visit = (node: Root | RootContent): void => {
      if (node.type === "link" || node.type === "linkReference" || node.type === "code" || node.type === "inlineCode") return;
      if (!("children" in node)) return;
      node.children = node.children.flatMap((child): RootContent[] => {
        if (child.type !== "text") {
          visit(child);
          return [child];
        }
        const result: RootContent[] = [];
        let offset = 0;
        for (const reference of plainFileReferences(child.value)) {
          if (reference.start < offset || !options.canOpen(reference.value)) continue;
          if (reference.start > offset) result.push({ type: "text", value: child.value.slice(offset, reference.start) });
          result.push({ type: "link", url: reference.value, children: [{ type: "text", value: reference.value }] });
          offset = reference.end;
        }
        if (offset < child.value.length) result.push({ type: "text", value: child.value.slice(offset) });
        return result;
      }) as typeof node.children;
    };
    visit(tree);
  };
}
