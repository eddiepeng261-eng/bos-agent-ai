import { isRecord, type OmpServerFrame } from "../../shared/omp-protocol.js";
import { projectOmpFrame, type BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";
import type { ScheduledRunReport } from "../../shared/scheduled";
import { scheduledReportPrompt, scheduledRunReportRanges, withoutScheduledReportRanges, type ScheduledReportFormat } from "../scheduled-run-report.js";

function textBlock(value: unknown): value is Record<string, unknown> & { text: string } {
  return isRecord(value) && value.type === "text" && typeof value.text === "string";
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.filter(textBlock).map(block => block.text).join("") : "";
}

function projectMessageText(content: unknown, clean: (text: string, offset: number) => string): unknown {
  if (typeof content === "string") return clean(content, 0);
  if (!Array.isArray(content)) return content;
  let offset = 0;
  return content.map((block: unknown) => {
    if (!textBlock(block)) return block;
    const text = clean(block.text, offset);
    offset += block.text.length;
    return text === block.text ? block : { ...block, text };
  });
}

function projectScheduledInput(message: Record<string, unknown>) {
  const prompt = scheduledReportPrompt(messageText(message.content));
  if (!prompt) return { message, format: undefined };
  const content = projectMessageText(message.content, (text, offset) =>
    text.slice(0, Math.max(0, prompt.output.length - offset)));
  return { message: { ...message, content }, format: prompt.format };
}

function projectScheduledAnswer(message: Record<string, unknown>, format: ScheduledReportFormat, streaming = false) {
  const { ranges, report } = scheduledRunReportRanges(messageText(message.content), format, streaming);
  if (!ranges.length) return { message, report };
  const content = projectMessageText(message.content, (text, offset) => withoutScheduledReportRanges(text, ranges, offset));
  return { message: { ...message, content }, report };
}

/** Both the live projection and the SDK reply mirror consume the clean frame. */
export function projectScheduledOmpFrame(sessionId: string, frame: OmpServerFrame, jobId?: string): BosagentRuntimeEvent | undefined {
  if (!jobId || !isRecord(frame.message))
    return projectOmpFrame(sessionId, frame);
  if (frame.message.role === "user")
    return projectOmpFrame(sessionId, { ...frame, message: projectScheduledInput(frame.message).message });
  if (frame.message.role !== "assistant") return projectOmpFrame(sessionId, frame);

  const { message, report } = projectScheduledAnswer(frame.message, "marked", frame.type !== "message_end");
  const event = projectOmpFrame(sessionId, { ...frame, message });
  if (event?.type === "runtime.message" && report && frame.message.stopReason === "stop")
    return { ...event, scheduledReport: { jobId, report } };
  return event;
}

/** Match native history at the user-turn boundary, including on forked branches. */
export function projectScheduledHistory(entries: Record<string, unknown>[]): Record<string, unknown>[] {
  if (!entries.some(entry => isRecord(entry.message) && entry.message.role === "user" &&
    scheduledReportPrompt(messageText(entry.message.content)))) return entries;
  const formats = new Map<string, ScheduledReportFormat | undefined>();
  return entries.map(entry => {
    const message = isRecord(entry.message) ? entry.message : undefined;
    let format = typeof entry.parentId === "string" ? formats.get(entry.parentId) : undefined;
    let projected = message;
    if (message?.role === "user") {
      ({ message: projected, format } = projectScheduledInput(message));
    } else if (message?.role === "assistant" && format && (format === "marked" || message.stopReason === "stop")) {
      projected = projectScheduledAnswer(message, format).message;
    }
    if (typeof entry.id === "string") formats.set(entry.id, format);
    return projected === message ? entry : { ...entry, message: projected };
  });
}

/** A capture exists only while the owning scheduled prompt is pending. */
export class ScheduledReplyCapture {
  private readonly jobs = new Map<string, { sessionId: string; report?: ScheduledRunReport }>();

  track(sessionId: string, jobId: string | undefined): () => ScheduledRunReport | undefined {
    if (!jobId) return () => undefined;
    const capture: { sessionId: string; report?: ScheduledRunReport } = { sessionId };
    this.jobs.set(jobId, capture);
    return () => {
      if (this.jobs.get(jobId) === capture) this.jobs.delete(jobId);
      return capture.report;
    };
  }

  observe(event: BosagentRuntimeEvent): void {
    if (event.type !== "runtime.message" || !event.scheduledReport) return;
    const { jobId, report } = event.scheduledReport;
    const capture = this.jobs.get(jobId);
    if (capture?.sessionId === event.sessionId) capture.report = report;
  }
}
