import { Disclosure } from "@heroui/react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { ToolCardView, UiRequestView } from "../../shared/agent";
import { ToolView, ToolActionIcon, toolAction } from "./ToolView";
import { ComputerScreenshots } from "./ComputerScreenshot";
import { ProcessSummary } from "./ProcessSummary";
import { groupProcessTools } from "./process-tool-groups";
import type { TranscriptReadingModel } from "./models/transcript-reading";
import {
  TranscriptDisclosureScope,
  useTranscriptDisclosure,
} from "./use-transcript-disclosure";

type Props = {
  tools: readonly ToolCardView[];
  owner: string;
  transcriptReading: TranscriptReadingModel;
  approvals: readonly UiRequestView[];
};
function ToolGroup({ tools, owner, transcriptReading, approvals }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const disclosure = useTranscriptDisclosure(
    transcriptReading,
    owner,
    `tool-group:${tools[0]!.id}`,
    tools.some(
      (tool) => transcriptReading.choice(owner, `tool:${tool.id}`) === true,
    ),
  );
  const rows = () =>
    tools.map((tool) => (
      <div key={tool.id}>
        <ToolView
          tool={tool}
          approval={approvals.find((request) => request.toolCallId === tool.id)}
          disclosure={{ model: transcriptReading, owner, key: tool.id }}
        />
        <ComputerScreenshots tools={[tool]} />
      </div>
    ));
  if (tools.length === 1) return rows();
  return (
    <Disclosure.Root className="work-disclosure work-tool-group group/process-segment" isExpanded={disclosure.open} onExpandedChange={disclosure.toggle}>
      <ProcessSummary work
        titleRef={disclosure.titleRef}
        open={disclosure.open}
        detailsId={id}
        toggle={disclosure.toggle}
        active={false}
        label={<span className="process-tool-group-label"><ToolActionIcon action={toolAction(tools[0]!.name)} name={tools[0]!.name} /><span>{tools[0]!.name}</span></span>}
      >
        <span className="text-muted">
          {t("process.toolCount", { count: tools.length })}
        </span>
      </ProcessSummary>
      {disclosure.present && (
        <Disclosure.Content id={id} inert={!disclosure.open} aria-hidden={!disclosure.open} className="work-tool-group-list" {...disclosure.bodyEvents}>
          <TranscriptDisclosureScope claim={disclosure.claim}>
            {rows()}
          </TranscriptDisclosureScope>
        </Disclosure.Content>
      )}
    </Disclosure.Root>
  );
}
export function ProcessToolList(props: Props) {
  // Child expansion must not change the identity or heading of its tool group.
  return groupProcessTools(props.tools, new Set()).map((tools) => (
    <ToolGroup {...props} tools={tools} key={tools[0]!.id} />
  ));
}
