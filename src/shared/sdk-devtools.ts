import type { SdkDevtoolsMethod, SdkDevtoolsArgs, sdkDevtoolsMethods } from "./sdk-devtools-call";
import { z } from "zod";
import {
  SdkDevtoolsKind,
  SdkDevtoolsStatus,
  SdkDevtoolsAction,
} from "./enums/main";

export const sdkDevtoolsKindSchema = z.enum(SdkDevtoolsKind);
export const sdkDevtoolsCommandSchema = z
  .object({
    direction: z.enum(["mobile-to-pc", "pc-to-mobile"]),
    name: z.string().optional(),
    requestId: z.string().optional(),
    eventId: z.string().optional(),
    feedId: z.string().optional(),
    pushId: z.string().optional(),
    pushIndex: z.number().int().nonnegative().optional(),
    pcDeviceId: z.string().optional(),
    runId: z.string().optional(),
    operation: z.string().optional(),
    outcome: z.string().optional(),
    code: z.string().optional(),
  })
  .readonly();
export type SdkDevtoolsCommand = z.infer<typeof sdkDevtoolsCommandSchema>;
// Independent retention budgets keep state polling and general SDK traffic
// from evicting control commands. Each bucket may retain one oversized body.
export const sdkDevtoolsRetention = {
  call: { count: 200, characters: 4 * 1024 * 1024 },
  push: { count: 200, characters: 4 * 1024 * 1024 },
  command: { count: 1000, characters: 6 * 1024 * 1024 },
  query: { count: 200, characters: 2 * 1024 * 1024 },
} as const;
export function isSdkStateQuery(command?: SdkDevtoolsCommand): boolean {
  return (
    command?.name === "task.get_state" ||
    (command?.name === "task.ack" && command.operation === "task.get_state")
  );
}

export type SdkRemoteStopResult = Readonly<{
  outcome: "stopped" | "rejected" | "unknown";
  code:
    | "stopped"
    | "invalid_arguments"
    | "binding_changed"
    | "foreign_device"
    | "stale_run"
    | "feed_unavailable"
    | "duplicate"
    | "claim_storage_unavailable"
    | "stop_failed"
    | "stop_not_confirmed"
    | "queue_full"
    | "disposed";
}>;

export const sdkDevtoolsRecordSchema = z
  .object({
    id: z.number().int().positive(),
    kind: sdkDevtoolsKindSchema,
    name: z.string().max(120),
    startedAt: z.number(),
    durationMs: z.number().nonnegative().nullable(),
    status: z.enum(SdkDevtoolsStatus),
    input: z.string().nullable(),
    output: z.string().nullable(),
    command: sdkDevtoolsCommandSchema.optional(),
  })
  .readonly();
export const sdkDevtoolsSnapshotSchema = z
  .object({
    version: z.number().int().nonnegative(),
    records: z
      .array(sdkDevtoolsRecordSchema)
      .max(
        Object.values(sdkDevtoolsRetention).reduce(
          (total, limit) => total + limit.count,
          0,
        ),
      )
      .readonly(),
  })
  .readonly();
export const sdkDevtoolsClearSchema = z
  .object({
    action: z.literal(SdkDevtoolsAction.Clear),
    kind: sdkDevtoolsKindSchema,
  })
  .strict();
export type SdkDevtoolsRecord = z.infer<typeof sdkDevtoolsRecordSchema>;
export type SdkDevtoolsSnapshot = z.infer<typeof sdkDevtoolsSnapshotSchema>;
export type SdkDevtoolsDirectCalls = {
  readonly [M in SdkDevtoolsMethod]: (...args: SdkDevtoolsArgs<M>) => Promise<unknown>;
};

export interface SdkDevtoolsBridge extends SdkDevtoolsDirectCalls {
  methods(): Readonly<typeof sdkDevtoolsMethods>;
  version(): number | null;
  snapshot(): SdkDevtoolsSnapshot | null;
  clear(kind: SdkDevtoolsKind): void;
}

/** Preload-only projection for synchronous Chrome inspectedWindow reads. */
export class SdkDevtoolsProjection {
  private value: SdkDevtoolsSnapshot | null = null;
  apply(raw: unknown): void {
    const parsed = sdkDevtoolsSnapshotSchema.safeParse(raw);
    if (
      parsed.success &&
      (!this.value || parsed.data.version > this.value.version)
    )
      this.value = parsed.data;
  }
  snapshot(): SdkDevtoolsSnapshot | null {
    return this.value;
  }
}
