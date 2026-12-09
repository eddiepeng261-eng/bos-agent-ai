import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { SUBAGENT_RESULT_PAGE_BYTES, type ReadSubagentResult, type SubagentResultBody, type SubagentResultPage } from "../../shared/subagent-results";
import type { SubagentRecord } from "./subagent-storage";
import type { FileOperationFact } from "../../shared/workspace-files";
import { agentResultText } from "../../shared/agent-result-text";

export interface SubagentResultAccess {
  isOwned(id: string): Promise<boolean>;
  sessionDirectory?(id: string): string;
  observeResultRead?(root: string | undefined, fact: FileOperationFact): void;
}
interface ResultTarget {
  readonly rootSessionId: string;
  readonly nativeId: string;
  readonly summary: string;
  readonly source?: { readonly path: string; readonly body?: SubagentResultBody };
}

/** Select only the committed facts needed by this request while the projection
 * queue is held. File I/O and access checks run after releasing that queue. */
export function selectSubagentResult(records: readonly SubagentRecord[], command: ReadSubagentResult): ResultTarget | undefined {
  const record = records.find(item => item.snapshot.workflow.id === command.workflowId);
  const task = record?.snapshot.tasks.find(item => item.id === command.taskId);
  const result = record?.snapshot.results.find(item => item.taskId === command.taskId && item.attemptId === command.attemptId);
  if (!record || !task || task.currentAttemptId !== command.attemptId || !result || task.status !== "succeeded") return undefined;
  const source = record.resultFiles[task.id];
  return {
    rootSessionId: record.snapshot.workflow.rootSessionId, nativeId: record.nativeIds[task.id], summary: result.summary,
    ...(source ? { source: { path: source.path, ...(source.body ? { body: { ...source.body } } : {}) } } : {}),
  };
}
function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}
/** Model output is often fenced while OMP's own artifact holds the same text
 * unfenced. Compare the readable text without that wrapper. */
function comparable(text: string): string {
  return text.trim().replace(/^```[\w-]*[ \t]*\r?\n/, "").replace(/\r?\n```$/, "").trim();
}
/** True when the two readable texts agree over their shared length, so a
 * truncated preview still matches the artifact it came from. */
function sharesStart(expected: string, available: string): boolean {
  const shared = Math.min(expected.length, available.length);
  return expected.length > 0 && shared >= Math.min(256, expected.length) &&
    expected.slice(0, shared) === available.slice(0, shared);
}
async function describe(file: FileHandle): Promise<SubagentResultBody> {
  const stat = await file.stat({ bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.size === 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("Invalid child result file");
  const version = createHash("sha256")
    .update([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"))
    .digest("hex");
  return { version, byteLength: Number(stat.size) };
}
async function openResult(directory: string, path: string, nativeId: string): Promise<FileHandle> {
  if (!nativeId || /[/\\]/.test(nativeId) || nativeId === "." || nativeId === ".." ||
      basename(path) !== nativeId + ".md" || !within(resolve(directory), resolve(path)))
    throw new Error("Child result is outside its owning session");
  const root = await realpath(directory);
  const expected = resolve(root, relative(resolve(directory), resolve(path)));
  const before = await lstat(expected, { bigint: true });
  // Refuse symlinked ancestors as well as a symlinked leaf. Renderer never
  // chooses this path; the leaf is the exact native child id observed by Main.
  if (await realpath(dirname(expected)) !== dirname(expected) ||
      !within(root, expected) || !before.isFile() || before.isSymbolicLink())
    throw new Error("Invalid child result location");
  const file = await open(expected, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const after = await file.stat({ bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino)
      throw new Error("Child result location changed");
    return file;
  } catch (error) { await file.close(); throw error; }
}

/** Recover old preview-only projections from exact native artifact names.
 * Inspect filenames only; SDK conversation history is never reconstructed
 * from OMP transcripts. Ambiguous candidates remain unavailable. */
async function locateNativeResult(directory: string, nativeId: string): Promise<string | undefined> {
  if (!nativeId || /[/\\]/.test(nativeId)) return undefined;
  let candidate: string | undefined;
  const entries = await opendir(directory);
  for await (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const artifacts = join(directory, entry.name.slice(0, -6));
    const path = join(artifacts, nativeId + ".md");
    try {
      if (!(await lstat(join(artifacts, nativeId + ".jsonl"))).isFile()) continue;
      const file = await openResult(directory, path, nativeId);
      try { await describe(file); } finally { await file.close(); }
      if (candidate) return undefined;
      candidate = path;
    } catch { /* Missing or invalid candidates cannot grant read access. */ }
  }
  return candidate;
}

export async function captureSubagentResult(record: SubagentRecord, taskId: string, access: SubagentResultAccess): Promise<void> {
  const result = record.snapshot.results.find(item => item.taskId === taskId);
  const directory = access.sessionDirectory?.(record.snapshot.workflow.rootSessionId);
  if (!result || !directory) return;
  delete result.body;
  const known = record.resultFiles[taskId];
  if (known) delete known.body;
  try {
    // Keep native filesystem paths out of the public runtime event contract.
    // Source locations come from Main's owning session directory and exact
    // observed native id, never from an event- or Renderer-supplied path.
    const path = known?.path ?? await locateNativeResult(directory, record.nativeIds[taskId]);
    if (!path) return;
    const file = await openResult(directory, path, record.nativeIds[taskId]);
    try {
      const body = await describe(file);
      record.resultFiles[taskId] = { path, body };
      result.body = body;
    } finally { await file.close(); }
  } catch { /* Preserve accepted output; the reader reports missing full text. */ }
}

async function readResult(
  target: ResultTarget | undefined, command: ReadSubagentResult, access: SubagentResultAccess,
): Promise<SubagentResultPage> {
  if (!target || !await access.isOwned(target.rootSessionId))
    throw new Error("Child result was not found or is not owned");
  if ((command.offset ?? 0) > 0 && !command.version) throw new Error("A result version is required");
  const directory = access.sessionDirectory?.(target.rootSessionId);
  if (!directory) return { kind: "unavailable" };
  const source = target.source;
  let path: string | undefined = source?.path;
  try { path ??= await locateNativeResult(directory, target.nativeId); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (!path) return { kind: "unavailable" };
  let file: FileHandle;
  try { file = await openResult(directory, path, target.nativeId); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "unavailable" };
    throw error;
  }
  try {
    const body = await describe(file);
    const sourceChanged = Boolean(source?.body && source.body.version !== body.version);
    if ((command.version && command.version !== body.version) || (command.offset ?? 0) > body.byteLength)
      throw new Error("Child result changed; reload its latest result");
    const offset = command.offset ?? 0;
    const backwards = command.direction === "before";
    const start = backwards ? Math.max(0, offset - SUBAGENT_RESULT_PAGE_BYTES) : offset;
    const end = backwards ? offset : Math.min(body.byteLength, offset + SUBAGENT_RESULT_PAGE_BYTES);
    const buffer = Buffer.alloc(end - start);
    let received = 0;
    while (received < buffer.length) {
      const { bytesRead } = await file.read(buffer, received, buffer.length - received, start + received);
      if (!bytesRead) break;
      received += bytesRead;
    }
    if (received !== buffer.length || (await describe(file)).version !== body.version)
      throw new Error("Child result changed while reading");
    // Keep page boundaries on complete UTF-8 code points. Invalid bytes in the
    // middle or at EOF are errors rather than replacement characters.
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let head = 0;
    if (backwards && start > 0)
      while (head < 3 && (buffer[head] & 0xc0) === 0x80) head++;
    let length = received;
    let text: string | undefined;
    for (let trim = 0; trim <= 3 && length >= 0; trim++, length--) {
      try { text = decoder.decode(buffer.subarray(head, length)); break; }
      catch { if (backwards || end === body.byteLength) break; }
    }
    if (text === undefined || (received > 0 && length === 0)) throw new Error("Child result is not valid UTF-8 text");
    if ((!source?.body || sourceChanged) && start === 0) {
      // Old projections and artifacts finalized after the terminal event have
      // no matching file version. Bind recovery to the accepted preview as
      // well as the exact native child identity before trusting the new file.
      // The raw comparison carries a truncated preview across its cut; the
      // readable one covers results whose stored text is only a summary.
      const readable = (value: string) => comparable(value.replace(/\n…$/, ""));
      const page = text + (end < body.byteLength && text.trimStart().startsWith("{") ? "\n…" : "");
      const expected = readable(agentResultText(target.summary));
      const available = comparable(agentResultText(page));
      const expectedRaw = readable(target.summary);
      const availableRaw = comparable(text);
      if (!expected || (!sharesStart(expected, available) && !sharesStart(expectedRaw, availableRaw)))
        return { kind: "unavailable" };
    }
    const next = start + length;
    return { kind: "page", ...body, offset: start + head, nextOffset: next < body.byteLength ? next : null, text };
  } finally { await file.close(); }
}

export async function readSubagentResult(
  target: ResultTarget | undefined, command: ReadSubagentResult, access: SubagentResultAccess,
): Promise<SubagentResultPage> {
  const operationId = randomUUID();
  const root = target?.rootSessionId;
  const observe = (outcome: FileOperationFact["outcome"], reason?: FileOperationFact["reason"]) => {
    try { access.observeResultRead?.(root, { operationId, action: "read", outcome, ...(reason ? { reason } : {}) }); }
    catch { /* Diagnostics cannot alter the read outcome. */ }
  };
  try {
    const page = await readResult(target, command, access);
    observe(page.kind === "page" ? "succeeded" : "failed", page.kind === "unavailable" ? "missing" : undefined);
    return page;
  } catch {
    observe("failed", "unknown");
    // Native filesystem errors may include private paths. Keep them inside Main.
    throw new Error("Unable to read the full child result; it may have changed or be unavailable");
  }
}
