import type { AgentState, TurnPart } from "../../shared/agent";
import type { HistoryEntry } from "../../shared/workspace";
import { createHash } from "node:crypto";
import { isGenerateImageToolCard } from "../../shared/generated-image";
import { associateRuntimeProcess } from "./runtime-process-identity";

type Run = {
  sessionId: string;
  runId: string;
  parent: Promise<string>;
  parentId: string;
  generation?: number;
  state?: Pick<AgentState, "busy" | "turnParts" | "tools">;
  ambiguous?: boolean;
};

type UserDelivery = {
  sessionId: string;
  runId: string;
  queueId: string;
  sdkId?: string;
  native?: { messageKey: string; textHash: string };
};

/** Bounded delivery and identity links only. Visible history always remains SDK-owned. */
export class SdkRuntimeHistory {
  private readonly active = new Map<string, Run>();
  private readonly runs = new Set<Run>();
  private readonly users = new Set<UserDelivery>();
  private deliveredViews = new WeakSet<AgentState["deliveredUsers"]>();

  bind(
    sessionId: string,
    runId: string,
    parent: Promise<string>,
    queueId?: string,
  ): void {
    if (queueId) {
      const user: UserDelivery = { sessionId, queueId, runId };
      this.users.add(user);
      if (this.users.size > 512)
        this.users.delete(this.users.values().next().value!);
      void parent.then(
        (id) => {
          user.sdkId = id;
        },
        () => {},
      );
    }
    const previous = this.active.get(sessionId);
    // Steering can change the SDK parent inside one native run. Until there
    // is an exact per-user boundary, do not assign the whole run to either.
    if (previous?.runId === runId) {
      void Promise.all([previous.parent, parent]).then(
        ([oldId, newId]) => {
          if (oldId !== newId) previous.ambiguous = true;
        },
        () => {},
      );
      return;
    }
    const run: Run = { sessionId, runId, parent, parentId: "" };
    this.active.set(sessionId, run);
    this.runs.add(run);
    if (this.runs.size > 512) {
      const oldest = this.runs.values().next().value!;
      this.runs.delete(oldest);
      if (this.active.get(oldest.sessionId) === oldest)
        this.active.delete(oldest.sessionId);
    }
    void parent.then(
      (id) => {
        run.parentId = id;
      },
      () => {},
    );
  }

  observe(state: AgentState): void {
    if (!state.sessionId) return;
    if (!this.deliveredViews.has(state.deliveredUsers)) {
      this.deliveredViews.add(state.deliveredUsers);
      // The queue ID comes from the same accepted send as its SDK receipt.
      // Text is only a content guard, never the identity of a delivery.
      for (const user of this.users) {
        if (user.sessionId !== state.sessionId || user.native) continue;
        const delivered = state.deliveredUsers.find(
          (delivered) => delivered.queueId === user.queueId,
        );
        if (delivered?.messageKey)
          user.native = {
            messageKey: delivered.messageKey,
            textHash: createHash("sha256").update(delivered.text).digest("hex"),
          };
      }
    }
    const run = this.active.get(state.sessionId);
    if (!run) return;
    if (state.runId === run.runId) run.generation ??= state.generation;
    else if (state.runId || state.busy || run.generation !== state.generation)
      return;
    // Projection snapshots are immutable; retain references rather than copy
    // or serialize full tool output on every token.
    run.state = {
      busy: state.busy,
      turnParts: state.turnParts,
      tools: state.tools,
    };
  }

  enrich(sessionId: string, entries: HistoryEntry[]): HistoryEntry[] {
    let result = entries;
    for (const run of this.runs) {
      const state = run.state;
      if (run.sessionId === sessionId && state)
        result = associateRuntimeProcess(
          result,
          run.runId,
          run.generation,
          new Set([
            run.parentId,
            ...[...this.users]
              .filter(
                (user) =>
                  user.sessionId === sessionId &&
                  user.runId === run.runId &&
                  user.sdkId,
              )
              .map((user) => user.sdkId!),
          ]),
          state,
        );
    }
    const userKeys = new Map<string, UserDelivery>();
    for (const user of this.users)
      if (user.sessionId === sessionId && user.sdkId && user.native?.messageKey)
        userKeys.set(user.sdkId, user);
    const generations = new Map<string, number>();
    for (const run of this.runs)
      if (
        run.sessionId === sessionId &&
        run.parentId &&
        run.generation !== undefined
      )
        generations.set(run.parentId, run.generation);
    return result.map((entry, depth) => {
      const native =
        entry.kind === "user" ? userKeys.get(entry.id)?.native : undefined;
      return {
        ...entry,
        ...(entry.kind === "user" && generations.has(entry.id)
          ? { runtimeGeneration: generations.get(entry.id) }
          : {}),
        ...(native &&
        native.textHash ===
          createHash("sha256").update(entry.text).digest("hex")
          ? { messageKey: native.messageKey }
          : {}),
        depth,
        parentId: result[depth - 1]?.id ?? null,
      };
    });
  }

  /** Resource queries only inspect calls actually observed in this session's current run. */
  imageCalls(sessionId: string, runId?: string | null): string[] {
    const run = this.active.get(sessionId);
    if (!run || run.runId !== runId || run.ambiguous) return [];
    return (run.state?.tools ?? [])
      .filter((tool) => tool.status === "done" && isGenerateImageToolCard(tool))
      .map((tool) => tool.id);
  }

  clear(): void {
    this.active.clear();
    this.runs.clear();
    this.users.clear();
    this.deliveredViews = new WeakSet();
  }
}

/** Bounded links from persisted SDK answers to their original live message keys. */
export class SdkNativeReplyLinks {
  private readonly values = new Map<
    string,
    { parentId: string; messageKey: string; textHash: string }
  >();
  link(
    sessionId: string,
    tree: readonly HistoryEntry[],
    parent: { runId: string; messageId: string } | undefined,
    liveRunId: string | null | undefined,
    turnParts: readonly TurnPart[],
  ): void {
    // Thinking may be a separate part. Only one nonempty answer is unambiguous.
    const answers = turnParts.filter(
      (part): part is Extract<TurnPart, { type: "text" }> =>
        part.type === "text" && !!part.text.trim(),
    );
    const part = answers.length === 1 ? answers[0] : undefined;
    if (
      parent &&
      (!liveRunId || parent.runId === liveRunId) &&
      part?.messageKey
    )
      this.remember(sessionId, tree, parent.messageId, part);
    this.restore(sessionId, tree);
  }
  private remember(
    sessionId: string,
    tree: readonly HistoryEntry[],
    parentId: string,
    part: Extract<TurnPart, { type: "text" }>,
  ): void {
    for (const entry of tree)
      if (
        entry.kind === "assistant" &&
        entry.sdkReplyTo === parentId &&
        entry.text === part.text
      ) {
        this.values.set(`${sessionId}:${entry.id}`, {
          parentId,
          messageKey: part.messageKey!,
          textHash: createHash("sha256").update(entry.text).digest("hex"),
        });
        if (this.values.size > 512)
          this.values.delete(this.values.keys().next().value!);
      }
  }
  private restore(sessionId: string, tree: readonly HistoryEntry[]): void {
    for (const entry of tree) {
      const native = this.values.get(`${sessionId}:${entry.id}`);
      if (
        native &&
        entry.sdkReplyTo === native.parentId &&
        createHash("sha256").update(entry.text).digest("hex") ===
          native.textHash
      )
        entry.messageKey = native.messageKey;
    }
  }
  clear(): void {
    this.values.clear();
  }
}
