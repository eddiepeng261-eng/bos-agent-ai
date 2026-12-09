import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { explicitPreferenceSchema, MEMORY_LIST_PAGE_SIZE, preferenceSchema, priorMemorySourceSchema } from "../src/shared/global-memory";
import { GlobalPreferenceStore } from "./omp-global-memory-store";
import { memoryChangeSchema, memoryOffsetSchema } from "../src/shared/memory-management";
import { ProjectMemoryStore } from "./omp-project-memory-store";

const commandSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("project"), source: z.string(), folderId: z.string().regex(/^[a-f0-9]{64}$/),
    identity: z.object({ dev: z.string(), ino: z.string(), birthtimeNs: z.string() }).strict(),
    revision: z.string().optional(), change: memoryChangeSchema.optional(), offset: memoryOffsetSchema.optional() }).strict(),
  z.object({ operation: z.literal("snapshot") }).strict(),
  z.object({ operation: z.literal("write-context") }).strict(),
  z.object({ operation: z.literal("change"), revision: z.string(), change: memoryChangeSchema }).strict(),
  z.object({ operation: z.literal("recall"), text: z.string().max(6000), contextual: z.literal(true).optional(),
    includeKnown: z.literal(false).optional() }).strict(),
  z.object({ operation: z.literal("learn"), preferences: z.array(preferenceSchema).max(3),
    session: z.string().max(200), text: z.string().max(6000), version: z.number().int().nonnegative() }).strict(),
  z.object({ operation: z.literal("save"), preference: explicitPreferenceSchema, priorSource: priorMemorySourceSchema.optional(),
    session: z.string().max(200), text: z.string().max(6000), version: z.number().int().nonnegative() }).strict(),
  z.object({ operation: z.literal("list"), offset: z.number().int().min(0).max(200).optional() }).strict(),
  z.object({ operation: z.literal("forget"), id: z.string().min(1).max(100), target: z.string().min(1).max(6000) }).strict(),
  z.object({ operation: z.enum(["clear", "enable", "disable"]) }).strict(),
]);
async function main() {
const path = process.env.BOSAGENT_GLOBAL_MEMORY_DB;
if (!path || !isAbsolute(path)) throw new Error("Global memory path unavailable");
let input = "";
const decoder = new TextDecoder();
for await (const chunk of Bun.stdin.stream()) {
  input += decoder.decode(chunk, { stream: true });
  if (input.length > 64000) throw new Error("Memory command too large");
}
input += decoder.decode();
const command = commandSchema.parse(JSON.parse(input));
if (command.operation === "project") {
  const root = join(dirname(path), "projects", command.folderId);
  const project = new ProjectMemoryStore(command.source, root, command.identity);
  try {
    const result = command.change ? project.change(command.revision ?? "", command.change) : project.snapshot(command.offset);
    console.log(JSON.stringify({ ok: true, result }));
  } finally { project.close(); }
  return;
}
const store = new GlobalPreferenceStore(path);
try {
  let result: unknown;
  if (command.operation === "snapshot") result = store.snapshot();
  else if (command.operation === "write-context") result = { known: store.list().map(({ id, aspect, condition, content }) =>
    ({ id, aspect: aspect || "other", condition, content: content.slice(0, 160) })) };
  else if (command.operation === "change") result = store.change(command.revision, command.change);
  else if (command.operation === "recall") result = { ...store.status(), items: await store.recall(command.text, command.contextual),
    known: command.includeKnown === false ? [] : store.list().filter(item => item.enabled).slice(0, 12).map(({ id, topic, aspect, condition, content, status, evidence, validation, updated }) => ({ id, topic, aspect, condition, content,
      status, validation, updated, sourceCount: evidence.length, evidence: evidence.at(-1)?.quote.slice(0, 160) ?? "" })) };
  else if (command.operation === "learn") result = store.learn(command.preferences, command);
  else if (command.operation === "save") result = store.save(command.preference, command);
  else if (command.operation === "list") {
    const items = store.list(), offset = command.offset ?? 0;
    const next = offset + MEMORY_LIST_PAGE_SIZE;
    result = { ...store.status(), items: items.slice(offset, next), total: items.length, nextOffset: next < items.length ? next : null };
  } else if (command.operation === "forget") result = store.manage(command.operation, command.id, command.target);
  else result = store.manage(command.operation);
  console.log(JSON.stringify({ ok: true, result }));
} finally { store.close(); }

}
void main().catch(error => {
  const message = error instanceof Error ? error.message : "";
  const code = /^memory\.(conflict|sensitive|projectUnavailable|limit|retired)$/.test(message) ? message : "memory.readFailed";
  console.log(JSON.stringify({ ok: false, error: code }));
  process.exitCode = 1;
});
