import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";

/** A pasted multi-line block stays one unit and keeps its verbatim text in the
 * document: collapsed to a command-line style chip by default, expandable in
 * place. `code` keeps newlines literal and rich-markdown shortcuts inert. */
/** tiptap-markdown hands renderMarkdown plain JSON nodes; extract the verbatim text. */
function markdownNodeText(node: { content?: { text?: string; content?: unknown[] }[] }): string {
  return (node.content ?? []).map((child) => child.text ?? markdownNodeText(child as never)).join("");
}

export const PastedTextNode = Node.create({
  name: "pastedText",
  group: "block",
  content: "text*",
  code: true,
  defining: true,
  selectable: true,
  addAttributes: () => ({ index: { default: 1 } }),
  parseHTML: () => [{ tag: "div[data-pasted-text]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "div",
    mergeAttributes(HTMLAttributes, { "data-pasted-text": "" }),
    0,
  ],
  addNodeView: () => ReactNodeViewRenderer(PastedTextView),
  renderText: ({ node }) => node.textContent,
  renderMarkdown: (node) => markdownNodeText(node),
  addKeyboardShortcuts() {
    return {
      // One backspace inside or right after the chip removes the whole block,
      // like a command line chip; forward delete works from its front edge.
      Backspace: ({ editor }) => {
        const { empty, $from } = editor.state.selection;
        if (!empty) return false;
        for (let depth = $from.depth; depth > 0; depth--) {
          if ($from.node(depth).type.name === "pastedText")
            return editor.commands.deleteRange({ from: $from.before(depth), to: $from.after(depth) });
        }
        // An empty block right after a chip drops both in one backspace.
        if ($from.parentOffset === 0 && $from.parent.content.size === 0) {
          const parent = $from.node($from.depth - 1);
          const previous = parent.childBefore($from.before($from.depth));
          if (previous.node?.type.name === "pastedText")
            return editor.commands.deleteRange({
              from: $from.before($from.depth) - previous.node.nodeSize,
              to: $from.after($from.depth),
            });
        }
        const before = $from.nodeBefore;
        if (before?.type.name === "pastedText")
          return editor.commands.deleteRange({ from: $from.pos - before.nodeSize, to: $from.pos });
        return false;
      },
      Delete: ({ editor }) => {
        const { empty, $to } = editor.state.selection;
        if (!empty) return false;
        const after = $to.nodeAfter;
        if (after?.type.name === "pastedText")
          return editor.commands.deleteRange({ from: $to.pos, to: $to.pos + after.nodeSize });
        // An empty block right before a chip drops both in one forward delete.
        if ($to.parentOffset === $to.parent.content.size && $to.parent.content.size === 0) {
          const parent = $to.node($to.depth - 1);
          const next = parent.childAfter($to.after($to.depth));
          if (next.node?.type.name === "pastedText")
            return editor.commands.deleteRange({
              from: $to.before($to.depth),
              to: $to.after($to.depth) + next.node.nodeSize,
            });
        }
        return false;
      },
    };
  },
});

function PastedTextView({ node, deleteNode }: NodeViewProps) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(true);
  const lines = node.textContent.split("\n").length;
  return (
    <NodeViewWrapper className="pasted-text" data-collapsed={collapsed}>
      <div className="pasted-text-row" contentEditable={false}>
        <button
          type="button"
          className="pasted-text-toggle"
          aria-expanded={!collapsed}
          title={String(node.textContent)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setCollapsed(!collapsed)}
        >
          <span aria-hidden="true">{collapsed ? "›" : "⌄"}</span>
          {t("message.pastedText", { index: node.attrs.index, count: lines })}
        </button>
        <button
          type="button"
          className="pasted-text-remove"
          aria-label={t("chatMode.remove")}
          title={t("chatMode.remove")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={deleteNode}
        >
          <CubeIcon name="xmark" size={11} />
        </button>
      </div>
      <NodeViewContent className="pasted-text-body" />
    </NodeViewWrapper>
  );
}
