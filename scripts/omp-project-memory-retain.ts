import { z } from "zod";
import { knownMemoryPreferenceSchema, memoryEvidenceMatches,
  MEMORY_REVIEW_TEXT_LIMIT, memorySaveOutcomes, preferenceUserText,
  type ExplicitPreference, type MemorySaveOutcome, type PriorMemorySource } from "../src/shared/global-memory";
import { MEMORY_SECRET } from "../src/shared/memory-management";
import { reviewMemoryWrite, verifyMemoryClaims, type MemoryScope, type MemorySession, type WriteContext } from "./omp-memory-model";
import { knownProjectMemories, writeProjectMemory } from "./omp-project-memory-write";

const REVIEW_TIMEOUT_MS = 90_000;
const REQUEST_REQUIRED = "Project memory requires an explicit request from the current user.";
const REVIEW_UNAVAILABLE = "Memory authorization could not be verified. Nothing was saved.";
type Content = string | readonly { type: string; text?: string }[];
type RetainParams = { items: readonly { content: string; context?: string; scope?: "project" | "global" }[] };
type Branch = ReturnType<MemorySession["sessionManager"]["getBranch"]>;

function plainText(content: Content): string {
  return typeof content === "string" ? content : content.flatMap(part => part.type === "text" ? [part.text ?? ""] : []).join("\n");
}

export function memoryUserIndex(branch: Branch) {
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index];
    if (entry.type === "message" && entry.message.role === "user") return index;
  }
  return -1;
}

type ClosedClarification = "declined" | "canceled" | "timed_out";
const clarificationBySession = new WeakMap<MemorySession["sessionManager"], { userId: string; closed?: ClosedClarification }>();
const GLOBAL_LABEL = "Global memory";
const PROJECT_LABEL = "This project";
const DECLINE_LABEL = "Do not save";

export function memorySaveResult(outcome: MemorySaveOutcome, text: string, scope?: MemoryScope) {
  const success = outcome === "saved" || outcome === "already_saved";
  return { content: [{ type: "text" as const, text }], details: { outcome, ...(scope && { scope }), count: Number(success) },
    isError: !success };
}

async function askMemoryScope(ui: NonNullable<MemorySession["ui"]>, draft: string, projectAvailable: boolean, signal: AbortSignal) {
  const question = "Where should this be remembered?";
  const labels = projectAvailable ? [GLOBAL_LABEL, PROJECT_LABEL, DECLINE_LABEL] : [GLOBAL_LABEL, DECLINE_LABEL];
  if (ui.askDialog) {
    const result = await ui.askDialog([{ id: "memory-scope", question,
      options: labels.map(label => ({ label, ...(label !== DECLINE_LABEL && { preview: draft }) })) }], { signal });
    const answer = result?.kind === "submit" ? result.results.find(item => item.id === "memory-scope") : undefined;
    return answer && !answer.timedOut && answer.selectedOptions.length === 1 ? answer.selectedOptions[0] : undefined;
  }
  if (draft.length + question.length + 2 <= 500) return ui.select(`${draft}\n\n${question}`, labels, { signal });
}

export async function authorizeProjectMemoryRetain(
  session: MemorySession, params: RetainParams, signal?: AbortSignal, projectAvailable = true,
) {
  const { sessionManager, model } = session;
  const branch = sessionManager.getBranch();
  const userIndex = memoryUserIndex(branch);
  const current = branch[userIndex];
  if (current?.type !== "message" || current.message.role !== "user" || current.message.attribution !== "user")
    throw new Error(REQUEST_REQUIRED);
  const earlierClarification = clarificationBySession.get(sessionManager);
  if (earlierClarification?.userId === current.id && earlierClarification.closed)
    return memorySaveResult(earlierClarification.closed, "This memory request ended without saving. Do not ask again in this turn.");

  const userText = preferenceUserText(plainText(current.message.content));
  if (!userText) throw new Error(REQUEST_REQUIRED);
  const items = JSON.stringify(params.items);
  if (userText.length >= MEMORY_REVIEW_TEXT_LIMIT || items.length > MEMORY_REVIEW_TEXT_LIMIT)
    throw new Error("Project memory authorization input is too long. Ask the user for a shorter request.");
  if (MEMORY_SECRET.test(userText) || MEMORY_SECRET.test(items))
    throw new Error("Project memory cannot store sensitive information.");
  if (!model) throw new Error(REVIEW_UNAVAILABLE);

  const history = branch.slice(0, userIndex);
  const priorUser = history[memoryUserIndex(history)];
  const previous = history.reverse().find(entry =>
    entry.type === "message" && (entry.message.role === "assistant" || entry.message.role === "user"));
  const previousText = previous?.type === "message" && previous.message.role === "assistant" && previous.message.stopReason === "stop"
    ? preferenceUserText(plainText(previous.message.content)) : "";
  const previousAssistant = previousText.length <= 2000 && !MEMORY_SECRET.test(previousText) ? previousText || undefined : undefined;
  const priorText = priorUser?.type === "message" && priorUser.message.role === "user" && priorUser.message.attribution === "user"
    ? preferenceUserText(plainText(priorUser.message.content)) : "";
  const previousUserText = priorText && priorText.length < MEMORY_REVIEW_TEXT_LIMIT && !MEMORY_SECRET.test(priorText) ? priorText : undefined;
  const writeContext: WriteContext = { userText, previousAssistant };
  const sessionId = sessionManager.getSessionId();
  const deadline = AbortSignal.timeout(REVIEW_TIMEOUT_MS);
  const reviewSignal = signal ? AbortSignal.any([deadline, signal]) : deadline;
  const authorization = process.env.BOSAGENT_GLOBAL_MEMORY_URL
    ? await globalMemoryRequest({ action: "beginSave", text: userText, includeKnown: true }, reviewSignal).catch(() => undefined)
    : undefined;
  const known = (Array.isArray(authorization?.known) ? authorization.known.slice(0, 80) as unknown[] : [])
    .flatMap(item => knownMemoryPreferenceSchema.safeParse(item).data ?? []);
  const projectState = projectAvailable ? session.getMnemopiSessionState?.() : undefined;
  const projectRows = projectState && !projectState.aliasOf ? knownProjectMemories(projectState) : [];
  const knownProject = projectRows.map(({ id, content }) => ({ id, content: content.slice(0, 360) }));
  const review = () => reviewMemoryWrite(session, model, sessionId, JSON.stringify({
    ...writeContext, previousUserText, items: params.items, knownPreferences: known, knownProjectMemories: knownProject,
  }), reviewSignal).catch(() => undefined);
  const turnIsCurrent = () => {
    const latest = sessionManager.getBranch();
    return sessionManager.getSessionId() === sessionId && latest[memoryUserIndex(latest)]?.id === current.id;
  };
  const interrupted = () => signal?.aborted || !turnIsCurrent()
    ? memorySaveResult("canceled", "Memory verification was canceled. Nothing was saved.")
    : deadline.aborted ? memorySaveResult("timed_out", "Memory verification timed out. Nothing was saved.") : undefined;
  let verdict = await review();
  let interruption = interrupted();
  if (interruption) return interruption;
  if (verdict?.decision === "clarify-scope") {
    const ui = session.ui ?? session.extensionRunner?.createCommandContext().ui;
    if (!userText.includes(verdict.evidence))
      return memorySaveResult("not_authorized", REQUEST_REQUIRED);
    if (ui && clarificationBySession.get(sessionManager)?.userId !== current.id) {
      const request: { userId: string; closed?: ClosedClarification } = { userId: current.id };
      clarificationBySession.set(sessionManager, request);
      const draft = params.items.map(({ content, context }) => context ? `${content}\n${context}` : content).join("\n\n");
      const scope = await askMemoryScope(ui, draft, projectAvailable && Boolean(process.env.BOSAGENT_PROJECT_MEMORY_ROOT), reviewSignal)
        .catch(() => undefined);
      interruption = interrupted();
      if (interruption) {
        request.closed = deadline.aborted && !signal?.aborted ? "timed_out" : "canceled";
        return interruption;
      }
      if (scope !== GLOBAL_LABEL && scope !== PROJECT_LABEL) {
        request.closed = scope === DECLINE_LABEL ? "declined" : "canceled";
        return memorySaveResult(request.closed, "Memory was not saved. Do not ask again in this turn.");
      }
      writeContext.selectedScope = scope === GLOBAL_LABEL ? "global" : "project";
      verdict = await review();
      interruption = interrupted();
      if (interruption) return interruption;
    }
  }
  if (!verdict || !turnIsCurrent())
    return memorySaveResult("unverified", REVIEW_UNAVAILABLE);

  if (verdict.decision === "split-scopes")
    return memorySaveResult("split_required", "The proposals have different scopes. Submit the global preferences and project memories separately without asking the user again. Nothing has been saved.");
  if (verdict.decision === "clarify" || verdict.decision === "clarify-scope")
    return clarificationBySession.get(sessionManager)?.userId === current.id
      ? memorySaveResult("unverified", "Memory was not saved. The authorization review could not verify the request after the user selected the scope. Do not ask for the scope again.")
      : memorySaveResult("needs_clarification", "Memory was not saved. Ask the user to confirm the missing content or scope in one chat question. Wait for a new reply before saving.");
  const decidedScope = verdict.decision === "global-batch" ? "global" : verdict.decision;
  if (writeContext.selectedScope && decidedScope !== writeContext.selectedScope)
    return memorySaveResult("unverified", REVIEW_UNAVAILABLE);
  if (verdict.decision === "global" || verdict.decision === "global-batch") {
    if (typeof authorization?.receipt !== "string") return memorySaveResult("unavailable", "Global memory is unavailable or disabled.");
    if (verdict.decision === "global" && params.items.length !== 1)
      return memorySaveResult("unverified", REVIEW_UNAVAILABLE);
    const proposed = verdict.decision === "global-batch" ? verdict.preferences : [{ ...verdict, index: 0 }];
    const unique = new Set(proposed.map(item => item.index));
    if (unique.size !== proposed.length || proposed.some(item => item.index >= params.items.length))
      return memorySaveResult("unverified", REVIEW_UNAVAILABLE);
    const sources = [{ type: "user" as const, text: userText }, ...(previousUserText ? [{ type: "user" as const, text: previousUserText }] : [])];
    const candidates = proposed.flatMap(({ index, authorization: quote, ...raw }) => {
      if (quote && (!previousUserText || !userText.includes(quote))) return [];
      const source = quote ? 1 : 0;
      const priorSource = quote ? { text: sources[source].text, authorization: quote } : undefined;
      const { aspect, evidence, condition, content, existing, restore } = raw;
      const preference = { aspect, evidence, condition, content, existing, restore };
      if (!memoryEvidenceMatches(sources[source].text, preference) || MEMORY_SECRET.test(content) ||
          (existing && !known.some(item => item.id === existing))) return [];
      return [{ index, priorSource, preference, claim: { ...preference, source, proposedContent: params.items[index].content,
        certainty: "explicit" as const } }];
    });
    const claims = candidates.map(item => item.claim);
    const verified = await verifyMemoryClaims(session, model, sessionId, reviewSignal, {
      scope: "global", sources, claims, known, writeContext,
    }).catch((): typeof claims => []);
    const stopped = interrupted();
    if (stopped) return stopped;
    if (!verified.length) return memorySaveResult("unverified", REVIEW_UNAVAILABLE, "global");
    const results: MemorySaveOutcome[] = params.items.map(() => "unverified");
    for (const item of candidates) {
      if (!verified.includes(item.claim)) continue;
      const halt = interrupted();
      results[item.index] = halt?.details.outcome ??
        await saveGlobalPreference(authorization.receipt, item.preference, item.priorSource, reviewSignal);
    }
    return results.length === 1 ? globalSaveResult(results[0]) : memoryBatchResult(results, "global");
  }
  if (verdict.decision !== "project")
    return memorySaveResult("not_authorized", REQUEST_REQUIRED);
  const projectSource = verdict.authorization && userText.includes(verdict.authorization) ? previousUserText : userText;
  if (!projectSource?.includes(verdict.evidence) || (verdict.authorization && !userText.includes(verdict.authorization)))
    return memorySaveResult("not_authorized", REQUEST_REQUIRED);
  if (!projectAvailable) {
    const guide = process.env.BOSAGENT_PROJECT_MEMORY_ROOT
      ? "For this explicit save request, call retain with the items array."
      : "Project memory is unavailable in this session.";
    return memorySaveResult("unavailable", `The request applies to project memory. No memory was saved. ${guide} Do not edit project files to simulate memory.`, "project");
  }
  if (!projectState || projectState.aliasOf)
    return memorySaveResult("unavailable", "Project memory is unavailable in this session.", "project");
  const replacements = new Map((verdict.replacements ?? []).map(item => [item.index, item.id]));
  if (replacements.size !== (verdict.replacements?.length ?? 0) || [...replacements.keys()].some(index => index >= params.items.length))
    return memorySaveResult("unverified", REVIEW_UNAVAILABLE, "project");
  const claims = params.items.map(({ content, context }, index) => ({
    source: 0, evidence: verdict.evidence, content, context, existing: replacements.get(index),
  }));
  const verified = await verifyMemoryClaims(session, model, sessionId, reviewSignal, {
    scope: "project", sources: [{ type: "user", text: projectSource }, ...(previousUserText && projectSource === userText ? [{ type: "user" as const, text: previousUserText }] : [])],
    claims, writeContext, known: knownProject,
  }).catch((): typeof claims => []);
  const stopped = interrupted();
  if (stopped) return stopped;
  if (!verified.length) return memorySaveResult("unverified", REVIEW_UNAVAILABLE, "project");
  const results = params.items.map((item, index) => {
    if (!verified.includes(claims[index])) return "unverified";
    const id = claims[index].existing;
    const previous = id ? projectRows.find(row => row.id === id) : undefined;
    return id && !previous ? "conflict" : writeProjectMemory(projectState, sessionManager.getCwd(), item, verdict.evidence, previous);
  });
  return memoryBatchResult(results, "project");
}

function memoryBatchResult(results: readonly MemorySaveOutcome[], scope: MemoryScope) {
  const count = results.filter(outcome => outcome === "saved" || outcome === "already_saved").length;
  const detail = results.map((outcome, index) => ({ item: index + 1, outcome }));
  const allNew = results.every(outcome => outcome === "saved");
  const text = allNew ? scope === "project" ? `${count} ${count === 1 ? "memory" : "memories"} stored.`
    : `${count} ${count === 1 ? "preference" : "preferences"} saved to global memory.`
    : `Memory outcomes (${scope}): ${detail.map(({ item, outcome }) => `${item} ${outcome}`).join(", ")}. Do not retry the unsuccessful items automatically.`;
  return { content: [{ type: "text" as const, text }], details: { scope, count, items: detail }, isError: count === 0 };
}

export async function globalMemoryRequest(body: unknown, signal?: AbortSignal) {
  const url = process.env.BOSAGENT_GLOBAL_MEMORY_URL, token = process.env.BOSAGENT_GLOBAL_MEMORY_TOKEN;
  if (!url || !/^http:\/\/127\.0\.0\.1:\d+$/u.test(url) || !/^[a-f0-9]{64}$/u.test(token ?? ""))
    throw new Error("Global memory capability unavailable");
  const response = await fetch(url + "/memory", { method: "POST", redirect: "error",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]) });
  if (!response.ok) throw new Error("Global memory unavailable");
  return await response.json();
}

async function saveGlobalPreference(receipt: string, preference: ExplicitPreference, priorSource: PriorMemorySource | undefined, signal?: AbortSignal) {
  const result = await globalMemoryRequest({ action: "save", receipt, preference, priorSource }, signal).catch(() => undefined);
  const outcome = z.enum(memorySaveOutcomes).safeParse(result?.outcome).data;
  return outcome && (outcome !== "saved" && outcome !== "already_saved" || result?.saved === true) ? outcome : "unconfirmed";
}

function globalSaveResult(outcome: MemorySaveOutcome) {
  const notices: Partial<Record<MemorySaveOutcome, string>> = {
    saved: "1 preference saved to global memory.",
    already_saved: "The same preference is already in global memory.",
    forgotten: "This preference was previously forgotten. A new explicit request to restore it is required.",
    disabled: "The preference or global memory is disabled.",
    capacity: "Global memory has reached its capacity.",
    conflict: "Global memory changed while this request was in progress.",
    unverified: REVIEW_UNAVAILABLE,
  };
  return memorySaveResult(outcome, notices[outcome] ?? "Global memory did not confirm the save. Do not report success or retry automatically.", "global");
}
