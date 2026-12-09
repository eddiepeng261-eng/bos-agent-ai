import { z } from "zod";
import { thinkingSchema } from "./model-config";

export const remoteProtocol = "bosagent.remote.v1" as const;
export const remoteResultPrefix = "BOSAGENT_REMOTE_RESULT_V1\n";
export const remoteUint64 = z.string().refine(value =>
  /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const queueTarget = { queue_id: z.string().min(1).max(200), instance_id: z.string().uuid(), expected_queue_revision: revision };
const message = {
  text: z.string().min(1).max(100000).refine(value => value.trim().length > 0),
  mode: z.enum(["ask", "plan", "agent"]).optional(),
};
const unspecified = (value: unknown) => value === null || (typeof value === "string" && !value.trim()) ? undefined : value;
const startMessage = {
  ...message,
  model_id: z.preprocess(unspecified, z.string().trim().min(1).max(200).optional()),
  permission_tiers: z.preprocess(unspecified, z.enum(["readonly", "ask", "auto"]).optional()),
};
const run = { expected_run_id: remoteUint64.optional() };
const configurationRevision = z.string().uuid();
const base = {
  protocol: z.literal(remoteProtocol),
  request_id: z.string().uuid(),
};
const feedTarget = { ...base, feed_id: remoteUint64 };
export const remoteCommandSchema = z.discriminatedUnion("name", [
  z.object({ ...base, project_id: z.union([z.literal("0"), remoteUint64]), chat_work: z.union([z.literal(1), z.literal(2)]),
    name: z.literal("task.start"), args: z.object(startMessage).strict() }).strict()
    .refine(value => value.chat_work === 1 || value.project_id !== "0", "Work requires a project"),
  z.object({ ...feedTarget, name: z.literal("task.send"), args: z.object({ ...message, text: z.string().max(100000),
    attachment_ids: z.array(z.string().uuid()).max(10).optional(), folder_ids: z.array(z.string().uuid()).max(10).optional(),
    queue_disposition: z.enum(["keep", "clear"]).optional(), expected_queue_revision: revision.optional(), instance_id: z.string().uuid().optional(),
  }).strict().refine(value => !!value.text.trim() || !!value.attachment_ids?.length || !!value.folder_ids?.length) }).strict(),
  z.object({ ...feedTarget, name: z.literal("task.set_permissions"), args: z.object({ tier: z.enum(["readonly", "ask", "auto"]), revision: configurationRevision }).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("task.set_thinking"), args: z.object({ provider: z.string().trim().min(1).max(200), model: z.string().trim().min(1).max(200), thinking: thinkingSchema, revision: configurationRevision }).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("task.set_model"), args: z.object({ provider: z.string().trim().min(1).max(200), model: z.string().trim().min(1).max(200), revision: configurationRevision }).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("task.stop"), args: z.object(run).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("interaction.respond"), args: z.object({ interaction_id: z.string().uuid(), generation: revision, value: z.union([z.string().max(100000), z.boolean(), z.null()]), other_text: message.text.optional() }).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("queue.withdraw"), args: z.object(queueTarget).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("queue.send"), args: z.object(queueTarget).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("queue.interject"), args: z.object({ ...queueTarget, expected_run_id: remoteUint64, expected_generation: revision }).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("queue.get_result"), args: z.object({ operation_id: z.string().uuid() }).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("task.get_state"), args: z.object({}).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("pc.get_capabilities"), args: z.object({}).strict() }).strict(),
  z.object({ ...feedTarget, name: z.literal("task.cancel_waiting"), args: z.object({ waiting_request_id: z.string().uuid(), revision }).strict() }).strict(),
]);
export type RemoteCommand = z.infer<typeof remoteCommandSchema>;
export type RemoteFeedCommand = Exclude<RemoteCommand, { name: "task.start" }>;
export type RemoteCommandName = RemoteCommand["name"];
export const remoteCommandNames = [
  "task.start", "task.send", "task.stop", "task.set_permissions", "task.set_model", "task.set_thinking",
  "interaction.respond", "task.get_state", "pc.get_capabilities", "task.cancel_waiting",
  "queue.withdraw", "queue.interject", "queue.send", "queue.get_result",
] as const satisfies readonly RemoteCommandName[];
// PC → App control transport. Kept separate from the legacy Feed text parser.
export const remoteAckSchema = z.object({
  ...base,
  name: z.literal("task.ack"),
  feed_id: remoteUint64.optional(),
  args: z.object({
    command: z.enum(remoteCommandNames),
    pc_device_id: remoteUint64,
    outcome: z.enum(["accepted", "rejected", "unknown"]),
    code: z.string().regex(/^[a-z_]{1,80}$/),
    message: z.string().max(2000).optional(),
    message_id: remoteUint64.optional(),
    queue_id: z.string().min(1).max(200).optional(),
    result_ack: z.record(z.string(), z.json()).optional(),
    withdrawn: z.record(z.string(), z.json()).optional(),
    project_id: z.union([z.literal("0"), remoteUint64]).optional(),
    chat_work: z.union([z.literal(1), z.literal(2)]).optional(),
    state: z.record(z.string(), z.json()).optional(),
    capabilities: z.record(z.string(), z.json()).optional(),
    state_error: z.string().max(200).optional(),
  }).strict(),
}).strict();
export type RemoteAck = z.infer<typeof remoteAckSchema>;

// Control data is transported as a reserved text frame, never as model input.
// Correlation/authority is checked by the receiver, not by this framing parser.
export const remoteResultSchema = z.object({
  protocol: z.literal(remoteProtocol),
  request_id: z.string().uuid(),
  feed_id: remoteUint64,
  pc_device_id: remoteUint64,
  outcome: z.enum(["accepted", "rejected", "unknown"]),
  code: z.string().regex(/^[a-z_]{1,80}$/),
  data: z.record(z.string(), z.json()),
}).strict();
export type RemoteResult = z.infer<typeof remoteResultSchema>;
export function parseRemoteResult(text: string): RemoteResult | null {
  if (!text.startsWith(remoteResultPrefix) || text.length > 100000) return null;
  try {
    const result = remoteResultSchema.safeParse(JSON.parse(text.slice(remoteResultPrefix.length)));
    return result.success ? result.data : null;
  } catch { return null; }
}
