import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { createContext, useContext } from "react";

export const ShortcutSourceNavigation = createContext<((feedId: string) => void) | undefined>(undefined);

export function ShortcutChip({ node }: NodeViewProps) {
  const label = String(node.attrs.label);
  const open = useContext(ShortcutSourceNavigation);
  const conversation = node.attrs.kind === "conversation" || node.attrs.kind === "legacy-conversation";
  const source = conversation ? node.attrs.source as { feedId: string; through?: string } | undefined : undefined;
  const title = source?.through ? `${label} · ${source.through}` : label;
  return (
    <NodeViewWrapper as="span" className="conversation-reference" contentEditable={false} title={title}>
      {source && open ? <a role="button" tabIndex={0} className="composer-reference-source"
        onMouseDown={event => event.preventDefault()} onClick={() => open(source.feedId)}
        onKeyDown={event => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          open(source.feedId);
        }}>{label}</a> : label}
    </NodeViewWrapper>
  );
}
