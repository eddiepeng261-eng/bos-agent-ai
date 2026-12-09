import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readOptionalTextAsync, writeAtomicFileAsync } from "../../infrastructure/atomic-file.js";
import { orchestrationSnapshotSchema } from "../../shared/orchestration";
import { subagentResultBodySchema } from "../../shared/subagent-results";
import { subagentSdkAssociationSchema } from "./subagent-sdk-association";

const recordSchema = z.object({
  call: z.string().min(1).max(200),
  objective: z.string().min(1).max(20_000),
  snapshot: orchestrationSnapshotSchema,
  nativeIds: z.record(z.string().uuid(), z.string().min(1).max(200)),
  agentNames: z.record(z.string().uuid(), z.string().min(1).max(120)).default({}),
  outputs: z.record(z.string(), z.string().max(12_000)).default({}),
  tools: z.record(z.string(), z.string().max(200)).default({}),
  sdkAssociations: z.array(subagentSdkAssociationSchema).max(1000).default([]),
  // Private native result locations never become Renderer-supplied paths.
  resultFiles: z.record(z.string().uuid(), z.object({
    path: z.string().min(1).max(4096),
    body: subagentResultBodySchema.optional(),
  }).strict()).default({}),
}).strict();
const fileSchema = z.object({ version: z.literal(1), records: z.array(recordSchema).max(1000) }).strict();
export type SubagentRecord = z.infer<typeof recordSchema>;
const STATE_BYTES = 8 * 1024 * 1024;

export async function loadSubagentRecords(directory: string): Promise<SubagentRecord[]> {
  const path = join(directory, "subagents.json");
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > STATE_BYTES) throw new Error("OMP Task 状态文件无效。");
    const raw = await readOptionalTextAsync(path);
    return raw === undefined ? [] : fileSchema.parse(JSON.parse(raw)).records;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function persistSubagentRecords(directory: string, records: SubagentRecord[]): Promise<void> {
  const data = JSON.stringify(fileSchema.parse({ version: 1, records }));
  if (Buffer.byteLength(data) > STATE_BYTES) throw new Error("OMP Task 状态超出保存上限。");
  await writeAtomicFileAsync(join(directory, "subagents.json"), data + "\n");
}
