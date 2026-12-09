import { z } from "zod";
import { historyEntrySchema } from "./conversation-history";

export const SDK_WORK_TIMELINE_CHANNEL = "bosagent:sdk-work-timeline";

const identity = {
  sessionId: z.string().uuid(),
  scope: z.string().min(1).max(32),
  version: z.number().int().nonnegative(),
};
const id = z.string().min(1).max(240);
const position = z.number().int().min(-2147483648).max(2147483647);
export const sdkWorkTimelineRequestSchema = z.discriminatedUnion("action", [
  z.object({...identity, action: z.literal("index")}).strict(),
  z.object({...identity, action: z.literal("around"), target: z.object({id, position}).strict()}).strict(),
]);
export const sdkWorkTimelineResultSchema = z.discriminatedUnion("kind", [
  z.object({kind: z.literal("index"), markers: z.array(z.object({id, position: position.nullable()}).strict()).max(50_000)}).strict(),
  z.object({kind: z.literal("page"), entries: z.array(historyEntrySchema)}).strict(),
]);
export type SdkWorkTimelineRequest = z.infer<typeof sdkWorkTimelineRequestSchema>;
export type SdkWorkTimelineResult = z.infer<typeof sdkWorkTimelineResultSchema>;
export type SdkWorkTimelineMarker = Extract<SdkWorkTimelineResult, {kind: "index"}>["markers"][number];
export type SdkWorkTimelineRead = (request: SdkWorkTimelineRequest) => Promise<SdkWorkTimelineResult>;
