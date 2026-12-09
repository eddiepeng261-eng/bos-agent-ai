import { useContext } from "react";
import { ConversationActivityFocus } from "./conversation-activity";
import { processNarrationPreview } from "./process-narration-preview";
import { CubeIcon } from "../ui/CubeIcon";
import { Markdown } from "./Markdown";
import { thinkingPreview, type AssistantPart } from "./tool-groups";
import { useTranscriptDisclosure } from "./use-transcript-disclosure";
import type { TranscriptReadingModel } from "./models/transcript-reading";
import type { ProjectFileResource } from "../../shared/review";

/** Process narration stays one row; the final answer is rendered separately. */
export function ProcessNarration({ part, owner, transcriptReading, onOpenHttpUrl, onOpenFile, fileReferenceResource }: {
  part: Extract<AssistantPart, { type: "text" }>;
  owner: string;
  transcriptReading: TranscriptReadingModel;
  onOpenHttpUrl?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
}) {
  const work = useContext(ConversationActivityFocus) !== undefined;
  const preview = work ? processNarrationPreview(part.text) : null;
  const disclosure = useTranscriptDisclosure(transcriptReading, owner, `narration:${part.key}`, false);
  if (!preview?.title) return <div className="process-narration process-narration-plain" data-testid="process-narration">
    <Markdown text={part.text} onOpenHttpUrl={onOpenHttpUrl} onOpenFile={onOpenFile} fileReferenceResource={fileReferenceResource} />
  </div>;
  return <details className="process-narration" open={disclosure.open} data-testid="process-narration" {...disclosure.bodyEvents}>
    <summary ref={disclosure.titleRef} className="process-narration-summary" aria-expanded={disclosure.open}
      onClick={event => { event.preventDefault(); disclosure.toggle(); }}>
      <CubeIcon name="face-robot" size={14} className="process-narration-icon" />
      <span className="process-narration-text">
        {preview?.title ? <>
          <span className="process-narration-title">{preview.title}</span>
          {!disclosure.open && preview.preview && <span className="process-narration-description">{preview.preview}</span>}
        </> : thinkingPreview(part.text)}
      </span>
      <CubeIcon name="chevron-right" size={12} className="process-narration-caret" />
    </summary>
    {disclosure.open && <div className="process-narration-body" {...disclosure.bodyEvents}>
      <Markdown text={preview?.title ? preview.body : part.text} onOpenHttpUrl={onOpenHttpUrl} onOpenFile={onOpenFile} fileReferenceResource={fileReferenceResource} />
    </div>}
  </details>;
}
