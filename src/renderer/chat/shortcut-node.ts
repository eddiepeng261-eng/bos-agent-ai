import { Node } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { ShortcutChip } from "./ShortcutChip";
import { parseShortcutMarker, shortcutMarker, shortcutChoiceSchema } from "../../shared/composer-shortcuts";

export const ShortcutNode = Node.create({
  name: "composerShortcut",
  inline: true,
  group: "inline",
  atom: true,
  selectable: true,
  addAttributes: () => ({ kind: { default: null }, id: { default: null }, label: { default: "" }, source: { default: undefined } }),
  renderHTML: ({ node }) => ["span", {
    class: "conversation-reference",
    title: node.attrs.label,
  }, node.attrs.label],
  addKeyboardShortcuts() {
    const adjacentReference = (direction: -1 | 1) => {
      if (!this.editor.isEditable || this.editor.view.composing) return;
      const { selection } = this.editor.state;
      if (!(selection instanceof TextSelection) || !selection.empty) return;
      const cursor = selection.$from;
      const node = direction < 0 ? cursor.nodeBefore : cursor.nodeAfter;
      if (node?.type !== this.type) return;
      const from = direction < 0 ? cursor.pos - node.nodeSize : cursor.pos;
      return { from, to: from + node.nodeSize };
    };
    const deleteReference = (direction: -1 | 1) => {
      const range = adjacentReference(direction);
      return range ? this.editor.commands.deleteRange(range) : false;
    };
    const movePastReference = (direction: -1 | 1) => {
      const range = adjacentReference(direction);
      if (!range) return false;
      // The default arrow handler selects an inline atom before crossing it.
      return this.editor.chain()
        .setTextSelection(direction < 0 ? range.from : range.to)
        .scrollIntoView()
        .run();
    };
    return {
      ArrowLeft: () => movePastReference(-1),
      ArrowRight: () => movePastReference(1),
      Backspace: () => deleteReference(-1),
      Delete: () => deleteReference(1),
    };
  },
  addNodeView: () => ReactNodeViewRenderer(ShortcutChip),
  renderText: ({ node }) => node.attrs.label,
  markdownTokenizer: {
    name: "composerShortcut",
    level: "inline",
    start: "[bos-ref:",
    tokenize(source) {
      const match = /^\[bos-ref:([^\]\s]+)\]/.exec(source);
      const choice = match && parseShortcutMarker(match[1]!);
      return choice && match ? { type: "composerShortcut", raw: match[0], choice } : undefined;
    },
  },
  parseMarkdown: (token, helpers) => helpers.createNode("composerShortcut", token.choice),
  renderMarkdown: (node) => shortcutMarker(shortcutChoiceSchema.parse(node.attrs)),
});
