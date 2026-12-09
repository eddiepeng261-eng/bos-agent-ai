import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { SubagentRecord } from "./subagent-storage";

const reference = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
export const subagentSdkAssociationSchema = z.strictObject({
  version: z.literal(1), scope: reference, generation: reference, runRef: reference,
  taskId: z.string().uuid(), attemptId: z.string().uuid(), rootTaskRef: reference,
  agentRef: z.string().uuid(), roundId: z.string().uuid(), entryRecordId: z.string().uuid(),
  state: z.enum(["registered", "entry_sending", "entry_accepted", "streaming", "sealing", "partial", "failed", "unknown", "saved"]),
  senderId: z.string().regex(/^[1-9]\d{0,63}$/).optional(), maxSeq: z.number().int().min(0).max(2_147_483_647),
  entryDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  threadId: z.string().regex(/^[1-9]\d{0,63}$/).optional(),
  detailFeedId: z.string().regex(/^[1-9]\d{0,63}$/).optional(),
  entryMessageId: z.string().min(1).max(200).optional(),
  confirmedSeq: z.number().int().min(0).max(2_147_483_647).default(0),
  sealRevision: z.number().int().min(0).max(2_147_483_647).default(0), sealRecordId: z.string().uuid().optional(),
  captureComplete: z.boolean().default(true), incompleteReason: z.enum(["buffer_overflow", "source_identity_missing", "source_boundary_unknown", "detail_truncated"]).optional(),
  inFlight: z.array(z.strictObject({recordId: z.string().uuid(), seq: z.number().int().min(1),
    kind: z.string().regex(/^[a-z_]{1,32}$/), digest: z.string().regex(/^[a-f0-9]{64}$/)})).max(256).default([]),
});
export type SubagentSdkAssociation = z.infer<typeof subagentSdkAssociationSchema>;

export function readSubagentSdkAssociation(records: readonly SubagentRecord[], input: {
  root: string; taskId: string; attemptId: string;
}): SubagentSdkAssociation | null {
  z.string().uuid().parse(input.root); z.string().uuid().parse(input.taskId); z.string().uuid().parse(input.attemptId);
  const matches = records.filter(record => record.snapshot.workflow.rootSessionId === input.root)
    .flatMap(record => record.sdkAssociations.filter(value => value.taskId === input.taskId && value.attemptId === input.attemptId));
  if (matches.length > 1) throw new Error("Ambiguous SDK subagent association");
  return matches[0] ?? null;
}

/** Create only for an already accepted started fact; callers commit through the Task owner. */
export function registerSubagentSdkAssociation(records: SubagentRecord[], input: {
  root: string; nativeId: string; scope: string; generation: string; runRef: string; attemptId?: string;
}): SubagentSdkAssociation | null {
  z.string().uuid().parse(input.root); reference.parse(input.scope); reference.parse(input.generation); reference.parse(input.runRef);
  const record = records.find(item => item.snapshot.workflow.rootSessionId === input.root && Object.values(item.nativeIds).includes(input.nativeId));
  const taskId = record && Object.entries(record.nativeIds).find(([, native]) => native === input.nativeId)?.[0];
  const task = record?.snapshot.tasks.find(item => item.id === taskId);
  const attemptId = input.attemptId ?? task?.currentAttemptId;
  const attempt = record?.snapshot.attempts.find(item => item.id === attemptId && item.taskId === taskId);
  if (!record || !task || !attempt || (!input.attemptId && task.status !== "running") ||
      !record.snapshot.events.some(event => event.taskId === task.id && event.attemptId === attemptId && event.type === "started")) return null;
  const prior = record.sdkAssociations.find(item => item.taskId === task.id && item.attemptId === attemptId);
  if (prior) return prior.scope === input.scope && prior.generation === input.generation && prior.runRef === input.runRef ? prior : null;
  if (record.sdkAssociations.length >= 1000) throw new Error("SDK subagent association limit reached");
  const rootTaskRef = `task:${createHash("sha256").update(record.snapshot.workflow.id).update("\0").update(record.call).digest("hex")}`;
  const instance = record.sdkAssociations.find(item => item.taskId === task.id && item.scope === input.scope && item.generation === input.generation);
  const association: SubagentSdkAssociation = {version: 1, scope: input.scope, generation: input.generation, runRef: input.runRef,
    taskId: task.id, attemptId: attempt.id, rootTaskRef, agentRef: instance?.agentRef ?? randomUUID(), roundId: randomUUID(),
    entryRecordId: randomUUID(), state: "registered", maxSeq: 0, confirmedSeq: 0, sealRevision: 0, captureComplete: true, inFlight: []};
  record.sdkAssociations.push(association);
  return association;
}

export function saveSubagentSdkAssociation(records: SubagentRecord[], input: {
  root: string; scope: string; generation: string; roundId: string;
  snapshot: import("../bos-sdk/subagent-writer").SubagentWriteSnapshot;
}): void {
  const record = records.find(item => item.snapshot.workflow.rootSessionId === input.root &&
    item.sdkAssociations.some(value => value.roundId === input.roundId));
  const association = record?.sdkAssociations.find(value => value.roundId === input.roundId);
  if (!association || association.scope !== input.scope || association.generation !== input.generation)
    throw new Error("SDK subagent association identity changed");
  const next = subagentSdkAssociationSchema.parse({...association, ...input.snapshot});
  const allowed = association.state === "registered" ? ["entry_sending"]
    : association.state === "entry_sending" ? ["entry_accepted"]
    : association.state === "entry_accepted" ? ["streaming"]
    : association.state === "streaming" ? ["streaming", "sealing"] : association.state === "sealing" ? ["sealing"] : [];
  const removed = next.confirmedSeq - association.confirmedSeq;
  if (!allowed.includes(next.state) || !next.entryDigest || (association.entryDigest && association.entryDigest !== next.entryDigest) ||
    !next.senderId || next.senderId === "10000" || (association.senderId && association.senderId !== next.senderId) ||
    (!association.captureComplete && next.captureComplete) || (next.captureComplete === !!next.incompleteReason) ||
    next.sealRevision < association.sealRevision || next.sealRevision > association.sealRevision + 1 ||
    (next.sealRevision === 0 ? !!next.sealRecordId : !next.sealRecordId) ||
    (next.sealRevision === association.sealRevision && next.sealRecordId !== association.sealRecordId) ||
    (next.sealRevision > association.sealRevision && !next.inFlight.some(value => value.recordId === next.sealRecordId && value.kind === "turn_end")) ||
    (next.state === "sealing" && next.sealRevision === 0) ||
    next.maxSeq < association.maxSeq || removed < 0 || removed > association.inFlight.length ||
    association.inFlight.slice(removed).some((value, index) => JSON.stringify(value) !== JSON.stringify(next.inFlight[index])) ||
    next.inFlight.some((value, index) => value.seq !== next.confirmedSeq + index + 1) || next.maxSeq !== next.confirmedSeq + next.inFlight.length)
    throw new Error("Invalid SDK subagent state transition");
  Object.assign(association, next);
}

/** Input is accepted only after SDK entry and root/Thread relationship checks. */
export function linkSubagentSdkThread(records: SubagentRecord[], input: {
  root: string; scope: string; generation: string; roundId: string;
  threadId: string; detailFeedId: string; entryMessageId: string;
}): void {
  const value = z.object({root: z.string().uuid(), scope: reference, generation: reference, roundId: z.string().uuid(),
    threadId: z.string().regex(/^[1-9]\d{0,63}$/), detailFeedId: z.string().regex(/^[1-9]\d{0,63}$/), entryMessageId: z.string().min(1).max(200)}).parse(input);
  const record = records.find(item => item.snapshot.workflow.rootSessionId === value.root && item.sdkAssociations.some(association => association.roundId === value.roundId));
  const association = record?.sdkAssociations.find(item => item.roundId === value.roundId);
  if (!association || association.scope !== value.scope || association.generation !== value.generation || !association.senderId || !association.entryDigest)
    throw new Error("SDK subagent association identity changed");
  association.threadId = value.threadId; association.detailFeedId = value.detailFeedId; association.entryMessageId = value.entryMessageId;
}

