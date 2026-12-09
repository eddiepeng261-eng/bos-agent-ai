import { randomUUID } from "node:crypto";
import { encodeAgentActivity, type SdkAgentActivity } from "../../shared/sdk-agent-activity";
import { offerSdkReply } from "./assistant-reply-delivery";
import type { SdkCompleteSteps } from "./complete-steps";
import type { ReplySyncFailureContext } from "./reply-sync-diagnostics";
import type { SdkStreamBatcher } from "./stream-batcher";

export type CapturedAgentActivity = Readonly<Pick<SdkAgentActivity,
  "turn_id" | "run_ref" | "record_id" | "event_index"> & {
    anchor: Readonly<Exclude<SdkAgentActivity["anchor"], null>> | null;
  }>;
export type SdkActivityDetails = Pick<SdkAgentActivity, "agent_ref" | "round_id" | "entry_record_id" | "child_run_ref"> &
  ({kind: "started"} | {kind: "finished"; outcome: Extract<SdkAgentActivity, {kind: "finished"}>["outcome"]});
export type SdkActivityOwner = Readonly<{
  capture(): CapturedAgentActivity | null;
  publish(token: CapturedAgentActivity, details: SdkActivityDetails): Promise<boolean>;
}>;
export type ActivitySubmission = {wire?: string; activity?: ActivityView; pending?: Promise<boolean>};
type ActivityView<T = SdkAgentActivity> = T extends SdkAgentActivity
  ? Readonly<Omit<T, "anchor"> & {anchor: CapturedAgentActivity["anchor"]}> : never;
export type SdkLiveActivitySnapshot = Readonly<{
  feedId: string; turnId: string; runRef: string; generation: number | undefined;
  operations: NonNullable<ReturnType<SdkCompleteSteps["activityOperations"]>>;
  activities: readonly ActivityView[];
}>;

export type ActivitySessionState = {
  feedId: string;
  parent: Promise<string>;
  runId?: string | null;
  generation?: number;
  turnId?: string;
  runRef?: string;
  activityScope?: string | null;
  activityIndex?: number;
  activityTokens?: Map<CapturedAgentActivity, ActivitySubmission>;
  steps?: SdkCompleteSteps;
  process?: unknown;
  terminal?: boolean;
  settled?: boolean;
};

/** Acquire once at accepted child start. The closure deliberately retains this
 * turn, even after settlement/rebinding; never resolve a terminal via sessions. */
export function createActivityOwner(input: {
  session: ActivitySessionState | undefined;
  runId: string;
  closed(): boolean;
  currentScope(): string | null | undefined;
  streams: SdkStreamBatcher;
  notify(): void;
  failure(detail: ReplySyncFailureContext): void;
  track(operation: Promise<void>): void;
}): SdkActivityOwner | null {
  const { session, runId, closed, currentScope, streams, notify, failure, track } = input;
  if (!session?.process || session.terminal || session.settled || !session.turnId || !session.runRef || session.runId !== runId ||
    !session.activityScope || closed() || session.activityScope !== currentScope()) return null;
  const scope = session.activityScope;
  const tokens = session.activityTokens ??= new Map<CapturedAgentActivity, ActivitySubmission>();
  const valid = () => !closed() && scope === currentScope();
  return Object.freeze({
    capture: (): CapturedAgentActivity | null => {
      if (!valid() || tokens.size >= 4096 || (session.activityIndex ?? 0) >= 2_147_483_647) return null;
      const token = Object.freeze({
        turn_id: session.turnId!,
        run_ref: session.runRef!,
        record_id: randomUUID(),
        event_index: session.activityIndex = (session.activityIndex ?? 0) + 1,
        anchor: session.steps!.lastAnchor,
      });
      tokens.set(token, {});
      return token;
    },
    publish: (token: CapturedAgentActivity, details: SdkActivityDetails): Promise<boolean> => {
      const submission = tokens.get(token);
      if (!valid() || !submission) return Promise.resolve(false);
      let wire: string;
      try { wire = encodeAgentActivity({version: 1, ...details, ...token}); }
      catch { return Promise.resolve(false); }
      if (submission.pending) return submission.wire === wire ? submission.pending : Promise.resolve(false);
      submission.wire = wire;
      const activity = {...details, ...token, version: 1 as const};
      submission.activity = Object.freeze(activity);
      notify();
      // No automatic resend after a false/unknown SDK outcome. A retry of this
      // exact capture returns the original result, never a new record/index.
      const operation = offerSdkReply({
        streams, target: session, text: wire, kind: "activity",
        activity: { id: token.record_id, index: token.event_index, valid },
        failure,
      });
      submission.pending = operation;
      track(operation.then(() => undefined));
      return operation;
    },
  });
}

/** Main-only view of this exact retained turn. Accepted wire facts become
 * visible synchronously, before SDK I/O; transport success never retires them.
 * This is not SDK history or proof that a child entry has been persisted. */
export function buildActivitySnapshot(input: {
  current: ActivitySessionState | undefined;
  session: ActivitySessionState | undefined;
  runId: string | null;
  generation: number;
  closed: boolean;
  currentScope: string | null | undefined;
}): SdkLiveActivitySnapshot | null {
  const { current, session, runId, generation, closed, currentScope } = input;
  if (closed || !session?.process || !session.turnId || !session.runRef ||
      (runId === null ? current !== session || (!session.terminal && !session.settled) : session.runId !== runId) ||
      session.generation !== generation || !session.activityScope || session.activityScope !== currentScope) return null;
  const operations = session.steps?.activityOperations();
  if (!operations) return null;
  const activities: ActivityView[] = [];
  for (const submission of session.activityTokens?.values() ?? []) {
    const activity = submission.activity;
    if (activity) activities.push(activity);
  }
  return {
    feedId: session.feedId,
    turnId: session.turnId,
    runRef: session.runRef,
    generation: session.generation,
    operations,
    activities,
  };
}
