import { Disclosure } from "@heroui/react";
import { Fragment, useContext } from "react";
import { ConversationActivityFocus } from "./conversation-activity";
import { CubeIcon } from "../ui/CubeIcon";
import { CodeBlock, toolOutputLanguage } from "./CodeBlock";

/** Raw payload disclosure uses the same Cube Work variant as its parent tool. */
export function JsonBlock({ label, text, truncatedNote, error = false }: {
  label: string;
  text: string;
  truncatedNote: string;
  error?: boolean;
}) {
  const work = useContext(ConversationActivityFocus) !== undefined;
  if (!text) return null;
  const Root = work ? Disclosure.Root : "details";
  const Trigger = work ? Disclosure.Trigger : "summary";
  const Content = work ? Disclosure.Content : Fragment;
  return (
    <Root className={`conversation-tool-data ${work ? "work-disclosure" : ""}`}>
      <Trigger className="work-disclosure-trigger cursor-pointer list-none text-[11px] font-medium text-muted outline-none select-none [&::-webkit-details-marker]:hidden [&::marker]:hidden">
        <span className="conversation-tool-data-label">{label}</span>
        <CubeIcon name="chevron-right" size={13} className="conversation-tool-data-caret" />
      </Trigger>
      <Content>
        <CodeBlock
          code={text.slice(0, 30000) + (text.length > 30000 ? truncatedNote : "")}
          copyText={text}
          tone={error ? "error" : "neutral"}
          language={toolOutputLanguage(text)}
          surface="tool"
        />
      </Content>
    </Root>
  );
}
