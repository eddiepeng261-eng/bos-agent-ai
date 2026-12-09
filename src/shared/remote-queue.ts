import { z } from "zod";
import { remoteProtocol, remoteUint64 } from "./remote-command";

export const remoteQueueEventSchema = z.object({
  protocol: z.literal(remoteProtocol), name: z.literal("queue.state"),
  event_id: z.string().uuid(), pc_device_id: remoteUint64, feed_id: remoteUint64,
  args: z.object({state: z.record(z.string(), z.json())}).strict(),
}).strict().refine(value => JSON.stringify(value).length <= 100000);
export type RemoteQueueEvent = z.infer<typeof remoteQueueEventSchema>;
