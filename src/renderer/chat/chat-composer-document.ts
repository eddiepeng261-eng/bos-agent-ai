import type { Editor, JSONContent } from "@tiptap/core";
import { parseShortcutMarker, shortcutChoiceSchema, shortcutMarker } from "../../shared/composer-shortcuts";

export function chatComposerDocument(value: string, allowSkill = false): JSONContent {
  return {
    type: "doc",
    content: value.split("\n").map(line => {
      const content: JSONContent[] = [];
      let last = 0;
      for (const match of line.matchAll(/\[bos-ref:([^\]\s]+)\]/g)) {
        const choice = parseShortcutMarker(match[1]!);
        if (!choice) continue;
        const at = match.index!;
        if (at > last) content.push({ type: "text", text: line.slice(last, at) });
        content.push(choice.kind === "skill" && !allowSkill
          ? { type: "text", text: choice.label }
          : { type: "composerShortcut", attrs: choice });
        last = at + match[0].length;
      }
      if (last < line.length) content.push({ type: "text", text: line.slice(last) });
      return { type: "paragraph", content };
    }),
  };
}

export function chatComposerText(doc: Editor["state"]["doc"]): string {
  return doc.textBetween(0, doc.content.size, "\n", node =>
    node.type.name === "composerShortcut"
      ? shortcutMarker(shortcutChoiceSchema.parse(node.attrs))
      : node.type.name === "hardBreak" ? "\n" : "",
  );
}
