import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { UiRequestView, ToolCardView } from "../../shared/agent";
import { isInlineToolApproval } from "../ui-requests/PendingRequest";
import { StructuredQuestion } from "../ui-requests/StructuredQuestion";
import { InlineChoice } from "../ui-requests/InlineChoice";
import { ApprovalBar } from "./ApprovalBar";
import { isWebsiteApproval, WebsiteApprovalCard } from "./WebsiteApprovalCard";
import "./request-composer-slot.css";

type Respond = (
  id: string,
  generation: number,
  value: string | boolean | null,
) => void | Promise<void>;

/** Only presentation lives here. Requests disappear through the Agent projection. */
export function RequestComposerSlot({
  requests,
  tools,
  onRespond,
  beforeComposer,
  children,
  workStatusCopy = false,
}: {
  requests: readonly UiRequestView[];
  workStatusCopy?: boolean;
  tools: readonly ToolCardView[];
  onRespond: Respond;
  beforeComposer?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const content = useRef<HTMLDivElement>(null);
  const question = useRef<HTMLDivElement>(null);
  const wasBlocked = useRef(false);
  const request = requests.find(
    (item) =>
      isInlineToolApproval(item) ||
      item.kind === "select" ||
      item.kind === "editor",
  );
  // Keep the card visible across OMP's remove → next-question event gap.
  // The retained card is inert; only the current projection can be answered.
  const [exitingRequest, setExitingRequest] = useState(request);
  useLayoutEffect(() => {
    if (request) {
      setExitingRequest(request);
      return;
    }
    const timer = window.setTimeout(() => setExitingRequest(undefined), 120);
    return () => window.clearTimeout(timer);
  }, [request]);
  const visibleRequest = request ?? exitingRequest;
  const requestKey = visibleRequest
    ? `${visibleRequest.id}:${visibleRequest.generation}`
    : null;

  useLayoutEffect(() => {
    const element = content.current;
    if (requestKey) {
      if (!question.current?.contains(document.activeElement)) {
        const target =
          question.current?.querySelector<HTMLElement>("textarea") ??
          question.current;
        target?.focus({ preventScroll: true });
      }
    } else if (
      wasBlocked.current &&
      (document.activeElement === document.body ||
        element?.contains(document.activeElement))
    ) {
      element
        ?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
        ?.focus({ preventScroll: true });
    }
    wasBlocked.current = Boolean(requestKey);
  }, [requestKey]);

  return (
    <div className="request-composer-slot" data-testid="request-composer-slot">
      {beforeComposer && (
        <div className="request-composer-before" hidden={Boolean(visibleRequest)}>
          {beforeComposer}
        </div>
      )}
      <div ref={content} className="request-composer-content">
        <div hidden={Boolean(visibleRequest)} inert={Boolean(visibleRequest)}>
          {children}
        </div>
        {visibleRequest && (
          <div
            ref={question}
            tabIndex={-1}
            role="group"
            aria-label={visibleRequest.title}
            inert={!request}
            aria-busy={!request}
            className="request-composer-request"
            data-request-type={
              isWebsiteApproval(visibleRequest) ? "website" : undefined
            }
            key={isInlineToolApproval(visibleRequest) ? requestKey : "question"}
          >
            {isInlineToolApproval(visibleRequest) ? (
              <ApprovalBar
                requests={request ? requests : [visibleRequest]}
                tools={tools}
                onRespond={onRespond}
              />
            ) : (
              <>
                <QuestionCard
                  request={visibleRequest}
                  onRespond={onRespond}
                  workStatusCopy={workStatusCopy}
                />
                <p className="approval-bar-footnote">
                  {t("approval.bar.footnote")}
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function QuestionCard({
  request,
  onRespond,
  workStatusCopy,
}: {
  request: UiRequestView;
  onRespond: Respond;
  workStatusCopy: boolean;
}) {
  const { t } = useTranslation();
  const [context, setContext] = useState(
    request.kind === "select" ? request : undefined,
  );
  useLayoutEffect(() => {
    if (request.kind === "select") setContext(request);
  }, [request]);
  const editorContext =
    request.kind === "editor" &&
    context?.title === request.title &&
    context.generation === request.generation &&
    context.workerContext?.taskId === request.workerContext?.taskId
      ? context
      : undefined;
  const sourceKey = editorContext?.id ?? request.id;
  const inFlight = useRef(new Set<string>());
  const key = `${request.id}:${request.generation}`;
  const [response, setResponse] = useState<{
    key: string;
    pending: boolean;
    error?: string;
  } | null>(null);
  const pending = response?.key === key && response.pending;
  const error = response?.key === key ? response.error : undefined;
  const respond = async (value: string | boolean | null) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setResponse({ key, pending: true });
    try {
      await onRespond(request.id, request.generation, value);
    } catch (failure) {
      setResponse((current) =>
        current?.key === key
          ? {
              key,
              pending: false,
              error:
                failure instanceof Error
                  ? failure.message
                  : t("approval.bar.responseFailed"),
            }
          : current,
      );
    } finally {
      inFlight.current.delete(key);
      setResponse((current) =>
        current?.key === key ? { ...current, pending: false } : current,
      );
    }
  };
  return (
    <div className="request-composer-question">
      <fieldset disabled={pending} inert={pending} aria-busy={pending}>
        {isWebsiteApproval(request) ? (
          <WebsiteApprovalCard
            key={key}
            request={request}
            pending={pending}
            respond={(value) => void respond(value)}
          />
        ) : request.questions ? (
          <StructuredQuestion
            key={request.id}
            request={request}
            onSubmit={(value) => void respond(value)}
            heading={
              workStatusCopy ? t("workStatus.waitingResponse") : undefined
            }
          />
        ) : (
          <InlineChoice
            key={sourceKey}
            request={request}
            context={editorContext}
            heading={
              workStatusCopy ? t("workStatus.waitingResponse") : undefined
            }
            respond={(value) => void respond(value)}
          />
        )}
      </fieldset>
      {error && (
        <p role="alert" className="approval-bar-error">
          {error}
        </p>
      )}
    </div>
  );
}
