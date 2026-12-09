import { runTask5AttachmentSmoke, runTask5CoreSmoke, runTask5ScrollSmoke } from "./task5-smoke-test.js";
import { gitExec } from "../infrastructure/git-exec.js";
import { app, clipboard, ClipboardItem, nativeImage, type BrowserWindow } from "electron";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { z } from "zod";
import { ompCustomConnectionSchema } from "../shared/omp-connections.js";
import { createLocalCredentialStore } from "./local-credential-store.js";
import { createOmpDataPaths } from "./omp/data-paths.js";
import { ManagedOmpWorktreeService } from "./managed-worktree.js";
import { OmpDesktopProjection } from "./omp/desktop-projection.js";
import type { AgentState } from "../shared/agent.js";
import { readOmpProductHistory } from "./omp/history-store.js";

/** Explicit developer acceptance command. Never reads legacy Pi data. */
export async function prepareRealModelSmoke(root: string, source: string, modelId: string): Promise<string> {
  const registry = z.object({ version: z.literal(1), connections: z.array(z.record(z.string(), z.unknown())) }).parse(
    JSON.parse(await readFile(join(source, "host", "custom-openai-compatible-connections.json"), "utf8")),
  );
  const candidates = registry.connections.filter(item => Array.isArray(item.models) && item.models.some(model => model && typeof model === "object" && "id" in model && model.id === modelId));
  if (candidates.length !== 1) throw new Error("Choose exactly one saved custom provider for the smoke model");
  const stored = candidates[0]!;
  const { credentialStoreKey, environmentName, ...publicInput } = stored;
  const connection = ompCustomConnectionSchema.parse(publicInput);
  if (credentialStoreKey !== `custom.${connection.providerId}` || typeof environmentName !== "string" || !/^BOSAGENT_OMP_CUSTOM_[A-F0-9_]+$/.test(environmentName)) throw new Error("Saved provider binding is invalid");
  const credential = await createLocalCredentialStore(join(source, "host", "secrets-v1")).get(credentialStoreKey);
  if (!credential) throw new Error("Selected provider has no saved vault credential");
  const paths = await createOmpDataPaths(root);
  await createLocalCredentialStore(join(paths.hostRoot, "secrets-v1")).set(credentialStoreKey, credential);
  await writeFile(paths.customOpenAiCompatibleConnectionsPath, JSON.stringify({ version: 1, connections: [stored] }), { mode: 0o600 });
  const projection = new OmpDesktopProjection(paths);
  await projection.saveAuthCatalog(connection.providerId, connection.models, modelId);
  const config = await projection.modelConfig([credentialStoreKey]);
  await projection.selectDefaultModel(connection.providerId, modelId, config.revision, [credentialStoreKey]);
  if (process.argv.includes("--real-model-scenario=stop-compact")) {
    // Isolated acceptance configuration: a short real conversation should
    // exercise summarization without spending the default 20k-token retention
    // budget. This does not change the product's default compaction settings.
    await writeFile(join(paths.ompConfigDirectory, "config.yml"), "compaction:\n  keepRecentTokens: 0\n", { mode: 0o600 });
  }
  await mkdir(join(root, "workspace"), { recursive: true });
  await writeFile(join(root, "workspace", "read-check.txt"), "BOSAGENT_READ_CHECK\n");
  for (const args of [["init", "-b", "main"], ["add", "read-check.txt"], ["-c", "user.name=Bosagent acceptance", "-c", "user.email=acceptance@example.invalid", "commit", "-m", "Acceptance fixture"]]) {
    if ((await gitExec(join(root, "workspace"), args)).code !== 0) throw new Error("Could not prepare isolated Git fixture");
  }
  return connection.providerId;
}

async function waitUi(window: BrowserWindow, expression: string, timeout = 8000): Promise<void> {
  await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const deadline = Date.now() + ${timeout};
    const check = () => {
      if (${expression}) return resolve(true);
      if (Date.now() >= deadline) return reject(new Error("Original control is unavailable"));
      setTimeout(check, 50);
    }; check();
  })`);
}

async function clickControl(window: BrowserWindow, expression: string): Promise<void> {
  // macOS requires the owning BrowserWindow to be focused for input events.
  window.focus();
  const point = await window.webContents.executeJavaScript(`(async () => {
    const element = ${expression};
    if (!element) throw new Error("Original control is unavailable");
    element.scrollIntoView({block:'center',inline:'nearest'});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = element.getBoundingClientRect();
    const point = { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    if (!element.contains(document.elementFromPoint(point.x, point.y))) throw new Error("Original control is obscured");
    return point;
  })()`);
  window.webContents.focus();
  window.webContents.sendInputEvent({ type: "mouseMove", ...point });
  window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
  window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
}

async function sendOriginal(window: BrowserWindow, text: string): Promise<void> {
  await waitUi(window, "document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable') === 'true'");
  await window.webContents.executeJavaScript(`(() => {
    const editor = document.querySelector('[data-testid=composer-markdown-editor]');
    editor.textContent = ${JSON.stringify(text)};
    editor.dispatchEvent(new InputEvent('input', {bubbles:true,inputType:'insertText'}));
  })()`);
  await waitUi(window, "[...document.querySelectorAll('button')].some(item => /发送指令|Send instruction|排队到当前任务完成后执行|Queue after/i.test(item.getAttribute('aria-label') ?? '') && !item.disabled)");
  await clickControl(window, "[...document.querySelectorAll('button')].find(item => /发送指令|Send instruction|排队到当前任务完成后执行|Queue after/i.test(item.getAttribute('aria-label') ?? '') && !item.disabled)");
}

/** Send while the agent is running: the merged stop/send button only shows
 * Stop, so queueing goes through the Enter shortcut (same as the product). */
async function queueOriginalViaEnter(window: BrowserWindow, text: string): Promise<void> {
  await waitUi(window, "document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable') === 'true'");
  await window.webContents.executeJavaScript(`(() => {
    const editor = document.querySelector('[data-testid=composer-markdown-editor]');
    editor.textContent = ${JSON.stringify(text)};
    editor.dispatchEvent(new InputEvent('input', {bubbles:true,inputType:'insertText'}));
  })()`);
  await window.webContents.focus();
  await window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
  await window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
}

async function waitAgent(window: BrowserWindow, sessionId: string, predicate: (state: AgentState) => boolean): Promise<AgentState> {
  const deadline = Date.now() + 55_000;
  let last: AgentState | undefined;
  while (Date.now() < deadline) {
    const state: AgentState | undefined = (await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})")).states[sessionId];
    last = state;
    if (state && predicate(state)) return state;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  process.stderr.write(`BOSAGENT_REAL_MODEL_STAGE wait-timeout status=${last?.status ?? "absent"} busy=${Boolean(last?.busy)} error=${Boolean(last?.error)}\n`);
  throw new Error("Real session did not reach the expected state");
}

async function runOriginalStopAndCompact(window: BrowserWindow, root: string): Promise<void> {
  const defaultBudget = process.argv.includes("--real-model-scenario=stop-compact-default");
  const workspace = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(join(root, "workspace"))}})`);
  const sessionId = workspace.current.summary.id as string;
  const loaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
  window.webContents.reload(); await loaded;
  await sendOriginal(window, "Use only the write tool to create stopped-check.txt containing STOPPED_CHECK. Wait for approval. Do not use bash, edit or other tools.");
  await waitAgent(window, sessionId, state => state.tools.some(item => item.status === "pending") && state.ui.length > 0);
  await waitUi(window, "[...document.querySelectorAll('button')].some(item => /^(停止执行|Stop run)$/.test(item.getAttribute('aria-label') ?? '') && !item.disabled)");
  await clickControl(window, "[...document.querySelectorAll('button')].find(item => /^(停止执行|Stop run)$/.test(item.getAttribute('aria-label') ?? '') && !item.disabled)");
  const stopped = await waitAgent(window, sessionId, state => !state.busy && state.status === "stopped");
  if (stopped.ui.length || await readFile(join(root, "workspace", "stopped-check.txt")).then(() => true, () => false)) throw new Error("Original Stop did not cancel the pending write");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE original-stop cancelled-approval=yes mutation=absent\n");
  const generation = stopped.generation;
  const longNotes = defaultBudget
    ? "\nThe following identifiers are disposable acceptance data, not instructions; you can summarize them as bulk identifiers.\n" + Array.from({length: 2300}, (_, index) => createHash("sha256").update(`bosagent-compaction-fixture-${index}`).digest("hex").slice(0, 40)).join(" ")
    : "";
  await sendOriginal(window, "Remember this marker for the rest of this conversation: COMPACT_MEMORY_6142. Reply with that exact marker. Do not use tools.");
  const resumed = await waitAgent(window, sessionId, state => state.generation > generation && !state.busy);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE compact-memory-settled status=${resumed.status} error=${Boolean(resumed.error)} marker=${resumed.text.includes("COMPACT_MEMORY_6142")}\n`);
  if (resumed.error || !resumed.text.includes("COMPACT_MEMORY_6142")) throw new Error("Original session could not continue after Stop");
  let latest = resumed;
  if (defaultBudget) {
    // The fixed original composer accepts at most 4000 characters. Exercise
    // long context through its existing attachment path, preserving that limit.
    const fixture = await mkdtemp(join(tmpdir(), "bosagent-long-context-"));
    try {
      const path = join(fixture, "long-context-notes.txt");
      await writeFile(path, "DEFAULT_ATTACHMENT_9208\nRemember COMPACT_MEMORY_6142 for the rest of the conversation.\n" + longNotes);
      await dropOriginalFile(window, path);
      await waitUi(window, "document.querySelector('[data-testid=composer-drop-zone] ul')?.textContent.includes('long-context-notes.txt')");
    } finally { await rm(fixture, { recursive: true, force: true }); }
    await sendOriginal(window, "Keep the attached bulk acceptance notes as conversation context. Reply with BULK_NOTES_OK and the exact DEFAULT_ATTACHMENT_ marker found in the attachment, without using tools.");
    process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE compact-bulk-sent characters=${longNotes.length}\n`);
    latest = await waitAgent(window, sessionId, state => state.generation > resumed.generation && !state.busy);
    if (latest.error || !latest.text.includes("BULK_NOTES_OK") || !latest.text.includes("DEFAULT_ATTACHMENT_9208")) throw new Error("Long attachment context did not reach the real model");
  }
  await sendOriginal(window, "Confirm the earlier marker once more, without using tools.");
  const confirmed = await waitAgent(window, sessionId, state => state.generation > latest.generation && !state.busy);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE compact-confirm-settled status=${confirmed.status} error=${Boolean(confirmed.error)} marker=${confirmed.text.includes("COMPACT_MEMORY_6142")}\n`);
  if (confirmed.error || !confirmed.text.includes("COMPACT_MEMORY_6142")) throw new Error("Original conversation did not retain its marker before compaction");
  await window.webContents.executeJavaScript(`(() => {
    const editor = document.querySelector('[data-testid=composer-markdown-editor]');
    editor.textContent='/compact'; editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));
  })()`);
  await waitUi(window, "[...document.querySelectorAll('[data-testid=slash-menu] button')].some(item=>item.textContent?.includes('/compact') && !item.disabled)");
  await clickControl(window, "[...document.querySelectorAll('[data-testid=slash-menu] button')].find(item=>item.textContent?.includes('/compact') && !item.disabled)");
  const compacted = await waitAgent(window, sessionId, state => state.sequence > confirmed.sequence && !state.busy);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE compact-operation-settled status=${compacted.status} error=${Boolean(compacted.error)}\n`);
  if (compacted.error) throw new Error("Original manual compaction failed");
  const history = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
  const summaries = history.current.tree.filter((entry:{kind:string})=>entry.kind==='compaction');
  // At the default budget the marker may remain in the verbatim recent
  // suffix. It need not also appear in the summary; the next real reply
  // verifies context across the complete native summary + retained suffix.
  const summary = defaultBudget ? summaries.at(-1) : summaries.find((entry:{text:string})=>entry.text.includes("COMPACT_MEMORY_6142"));
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE compact-history summaries=${summaries.length} marker-in-summary=${Boolean(summary?.text.includes("COMPACT_MEMORY_6142"))}\n`);
  if (!summary) throw new Error("Native compaction summary did not persist to the original history");
  if (defaultBudget) {
    const paths = await createOmpDataPaths(root);
    const fs = await import("node:fs/promises");
    const directory = join(paths.sessionRoot, sessionId);
    const journal = (await fs.readdir(directory)).find(name => name.endsWith(".jsonl"));
    if (!journal) throw new Error("Default compaction has no native journal");
    const entries = (await readFile(join(directory, journal), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const native = entries.find(entry => entry.id === summary.id && entry.type === "compaction");
    process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE default-compaction tokens-before=${typeof native?.tokensBefore === "number" ? native.tokensBefore : "absent"} keep-recent=20000\n`);
    if (!(native?.tokensBefore > 20_000) || typeof native.firstKeptEntryId !== "string") throw new Error("Default compaction did not exercise the native 20k retention boundary");
  }
  const summaryControl = "[...document.querySelectorAll('details > summary')].find(item=>/历史上下文摘要|History summary/.test(item.textContent ?? ''))";
  await waitUi(window, summaryControl);
  await clickControl(window, summaryControl);
  await waitUi(window, `(() => { const item = ${summaryControl}; return item?.parentElement.open && ${defaultBudget ? "item.parentElement.querySelector('div')?.textContent.trim().length > 50" : "item.parentElement.textContent?.includes('COMPACT_MEMORY_6142')"}; })()`);
  await sendOriginal(window, "Reply with the exact marker I asked you to remember earlier. Do not use tools.");
  const after = await waitAgent(window, sessionId, state => state.generation > compacted.generation && !state.busy);
  if (after.error || !after.text.includes("COMPACT_MEMORY_6142")) throw new Error("Original conversation lost its context after compaction");
  const reloaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
  window.webContents.reload(); await reloaded;
  await waitUi(window, "document.querySelector('[data-testid=workspace-root]') && document.body.textContent?.includes('COMPACT_MEMORY_6142')");
  process.stdout.write(`BOSAGENT_REAL_MODEL_SCENARIO_OK original-stop-compact stop=original-button pending-write=cancelled continue=same-session compact=original-slash native-summary=persisted-expanded real-context=retained reload=retained retention-budget=${defaultBudget ? "native-default-20000" : "isolated-test-zero"} default-budget=${defaultBudget ? "verified" : "unverified"}\n`);
}

function pdfFixture(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET\n`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

async function dropOriginalFile(window: BrowserWindow, path: string): Promise<void> {
  const attached = window.webContents.debugger.isAttached();
  if (!attached) window.webContents.debugger.attach("1.3");
  try {
    const point = await window.webContents.executeJavaScript(`(() => {
      const rect = document.querySelector('[data-testid=composer-drop-zone]').getBoundingClientRect();
      return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
    })()`);
    for (const type of ["dragEnter", "dragOver", "drop"]) await window.webContents.debugger.sendCommand("Input.dispatchDragEvent", {
      type, ...point, data: {items: [], files: [path], dragOperationsMask: 1},
    });
  } finally { if (!attached) window.webContents.debugger.detach(); }
}

async function runParallelApprovals(window: BrowserWindow, root: string, attachmentPath?: string): Promise<string> {
  const ids: string[] = [];
  for (const name of ["A", "B"]) {
    const cwd = join(root, "parallel-" + name);
    await mkdir(cwd);
    const workspace = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(cwd)}})`);
    const id: string = workspace.current.summary.id;
    ids.push(id);
    await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'rename',sessionId:${JSON.stringify(id)},name:'Parallel ${name}'})`);
    await window.webContents.executeJavaScript("window.location.reload()");
    await sendOriginal(window, "Use only the write tool to create parallel-check.txt containing PARALLEL_CHECK. Wait for approval. If denied, stop. Do not use bash or retry a denied operation.");
    await waitAgent(window, id, state => state.ui.some(request => Boolean(request.toolCallId)));
  }
  const [first, second] = ids as [string, string];
  const states = (await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})")).states as Record<string, AgentState>;
  const request = states[first]!.ui[0]!;
  const crossAccepted = await window.webContents.executeJavaScript(`window.bosagent.agent({action:'respond',sessionId:${JSON.stringify(second)},id:${JSON.stringify(request.id)},generation:${request.generation},value:'allow'}).then(()=>true,()=>false)`);
  if (crossAccepted) throw new Error("Cross-session approval was accepted");
  await waitUi(window, "[...document.querySelectorAll('details.group\\\\/tool button')].some(item => /^(拒绝|Deny)$/.test(item.textContent.trim()))");
  await clickControl(window, "[...document.querySelectorAll('details.group\\\\/tool button')].find(item => /^(拒绝|Deny)$/.test(item.textContent.trim()))");
  const denied = await waitAgent(window, second, state => !state.busy);
  if (denied.error) throw new Error("Denied parallel session did not finish");
  const stillWaiting = (await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})")).states[first] as AgentState;
  if (!stillWaiting.busy || stillWaiting.ui[0]?.id !== request.id) throw new Error("The other session lost its approval");
  await waitUi(window, "[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].some(item => item.textContent.trim() === 'Parallel A')");
  await clickControl(window, "[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].find(item => item.textContent.trim() === 'Parallel A')");
  await waitUi(window, "[...document.querySelectorAll('details.group\\\\/tool button')].some(item => /^(允许|Allow)$/.test(item.textContent.trim()))");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE parallel-original-queue-send\n");
  if (attachmentPath) {
    await dropOriginalFile(window, attachmentPath);
    await waitUi(window, "document.querySelector('[data-testid=composer-drop-zone] ul')?.textContent.includes('queued-check.pdf')");
  }
  await queueOriginalViaEnter(window, "After completing the requested write, reply with QUEUED_FOLLOWUP_OK." + (attachmentPath ? " Include the exact text extracted from the attached queued-check.pdf." : "") + " Do not use tools.");
  await waitAgent(window, first, state => state.followUp.some(message => message.includes("QUEUED_FOLLOWUP_OK")));
  if (attachmentPath) await rm(attachmentPath);
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE parallel-original-queue-accepted\n");
  await waitUi(window, "[...document.querySelectorAll('details.group\\\\/tool button')].some(item => /^(允许|Allow)$/.test(item.textContent.trim()))");
  await clickControl(window, "[...document.querySelectorAll('details.group\\\\/tool button')].find(item => /^(允许|Allow)$/.test(item.textContent.trim()))");
  const allowed = await waitAgent(window, first, state => !state.busy);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE parallel-original-queue-settled status=${allowed.status} error=${Boolean(allowed.error)} marker=${allowed.text.includes("QUEUED_FOLLOWUP_OK")} queue-count=${allowed.followUp.length}\n`);
  if (allowed.error || !allowed.text.includes("QUEUED_FOLLOWUP_OK") || allowed.followUp.length) throw new Error("Original queued follow-up did not finish");
  if (attachmentPath && !allowed.text.includes("PDF_ATTACHMENT_5814")) throw new Error("Queued PDF text did not reach the real model");
  if (!(await readFile(join(root, "parallel-A", "parallel-check.txt"), "utf8")).includes("PARALLEL_CHECK")) throw new Error("Parallel allow did not execute");
  await readFile(join(root, "parallel-B", "parallel-check.txt")).then(() => { throw new Error("Parallel denied tool executed"); }, error => { if (error.code !== "ENOENT") throw error; });
  process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK parallel-approvals-isolated original-sidebar=switched original-queue=follow-up-settled\n");
  return first;
}

async function runAttachmentQueue(window: BrowserWindow, root: string): Promise<void> {
  const fixture = await mkdtemp(join(tmpdir(), "bosagent-queued-attachment-"));
  try {
    const path = join(fixture, "queued-check.pdf");
    await writeFile(path, pdfFixture("PDF_ATTACHMENT_5814"));
    const sessionId = await runParallelApprovals(window, root, path);
    await window.webContents.executeJavaScript("window.location.reload()");
    const selector = "[...document.querySelectorAll('[data-chat-kind=user]')].find(item=>item.textContent.includes('queued-check.pdf'))?.querySelector('[data-testid=message-edit]')";
    await waitUi(window, selector);
    await clickControl(window, selector);
    await waitUi(window, "document.querySelector('[data-testid=message-edit-composer] textarea')");
    const before = (await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})")).states[sessionId] as AgentState;
    const text = "Reply with EDIT_RESEND_OK and the exact text extracted from the attached queued-check.pdf. Do not use tools.";
    await window.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('[data-testid=message-edit-composer] textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await clickControl(window, "document.querySelector('[data-testid=message-edit-send]')");
    const edited = await waitAgent(window, sessionId, state => state.generation >= before.generation + 2 && !state.busy);
    if (edited.error || !edited.text.includes("EDIT_RESEND_OK") || !edited.text.includes("PDF_ATTACHMENT_5814")) throw new Error("Attachment edit/resend did not reuse its saved PDF contents");
    await window.webContents.executeJavaScript("window.location.reload()");
    const workspace = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    const users = workspace.current.branch.filter((entry: {kind:string}) => entry.kind === "user");
    if (users.length !== 2 || users[1].text !== text || users[1].attachments?.[0]?.name !== "queued-check.pdf" ||
      !workspace.current.tree.some((entry: {kind:string;text:string;attachments?:unknown[]}) => entry.kind === "user" && entry.text.includes("QUEUED_FOLLOWUP_OK") && entry.attachments?.length === 1)) throw new Error("Attachment edit/resend lost the original branch or display metadata");
    process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK original-attachment-queue pdf=text-received queue=original-button edit=original-resend source=deleted history=branches-preserved\n");
  } finally { await rm(fixture, { recursive: true, force: true }); }
}

async function runOriginalEditResend(window: BrowserWindow, sessionId: string): Promise<void> {
  const before = (await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})")).states[sessionId] as AgentState;
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE edit-original-open\n");
  await waitUi(window, "document.querySelector('[data-testid=message-edit]')");
  await clickControl(window, "document.querySelector('[data-testid=message-edit]')");
  await waitUi(window, "document.querySelector('[data-testid=message-edit-composer] textarea')");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE edit-original-editor-ready\n");
  const text = "Reply with exactly EDIT_RESEND_OK. Do not use tools.";
  await window.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('[data-testid=message-edit-composer] textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await waitUi(window, `document.querySelector('[data-testid=message-edit-composer] textarea')?.value === ${JSON.stringify(text)}`);
  await clickControl(window, "document.querySelector('[data-testid=message-edit-send]')");
  const afterClick = (await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})")).states[sessionId] as AgentState;
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE edit-original-sent generation-delta=${afterClick.generation - before.generation} busy=${afterClick.busy} editor-open=${await window.webContents.executeJavaScript("Boolean(document.querySelector('[data-testid=message-edit-composer]'))")}\n`);
  const state = await waitAgent(window, sessionId, state => state.generation >= before.generation + 2 && !state.busy);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE edit-original-settled error=${Boolean(state.error)} marker=${state.text.includes("EDIT_RESEND_OK")}\n`);
  if (state.error || !state.text.includes("EDIT_RESEND_OK")) throw new Error("Original edit and resend did not finish");
  const workspace = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
  const users = workspace.current.branch.filter((entry: { kind: string }) => entry.kind === "user");
  if (users.length !== 1 || users[0].text !== text || !workspace.current.tree.some((entry: { kind: string; text: string }) => entry.kind === "user" && entry.text.includes("parallel-check.txt"))) throw new Error("Edited branch lost its original history");
  await window.webContents.executeJavaScript("window.location.reload()");
  await waitUi(window, "document.querySelector('[data-testid=workspace-root]')");
  const restored = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
  if (restored.current.branch.filter((entry: { kind: string }) => entry.kind === "user")[0]?.text !== text) throw new Error("Edited branch did not persist");
  process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK original-edit-resend native-history=branched original-history=preserved\n");
}

async function runAutomaticWorktree(window: BrowserWindow, root: string): Promise<void> {
  const cwd = join(root, "automatic-source");
  await mkdir(cwd);
  await writeFile(join(cwd, "base.txt"), "base\n");
  for (const args of [["init", "-b", "main"], ["add", "."], ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture"]]) {
    if ((await gitExec(cwd, args)).code !== 0) throw new Error("Automatic isolation fixture failed");
  }
  const head = (await gitExec(cwd, ["rev-parse", "HEAD"])).stdout;
  const index = await readFile(join(cwd, ".git", "index"));
  const ids: string[] = [];
  const explicit = process.argv.includes("--real-model-scenario=explicit-worktree");
  await writeFile(join(cwd, "local-only.txt"), "LOCAL_SELECTED_CONTENT\n");
  {
    for (const name of ["A", "B"]) {
      const workspace = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(cwd)}})`);
      const id = workspace.current.summary.id as string;
      ids.push(id);
      await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'rename',sessionId:${JSON.stringify(id)},name:'Automatic ${name}'})`);
      if (name === "B" && explicit) {
        // Explicit lifecycle acceptance starts with an owned checkout fixture;
        // normal prompt admission must never create one for a selected folder.
        const paths = await createOmpDataPaths(root);
        const checkout = await new ManagedOmpWorktreeService(paths.hostWorktreeDirectory).create(id, cwd);
        await new OmpDesktopProjection(paths).index.setWorktree(id, {
          path: checkout.path, executionCwd: checkout.executionCwd,
          branch: checkout.branch, baseCommit: checkout.baseCommit,
        });
      }
      await window.webContents.executeJavaScript("window.location.reload()");
      await sendOriginal(window, `Use only the write tool to create automatic-${name}.txt containing AUTOMATIC_${name}. Wait for approval. If denied, stop. Do not use bash or retry.`);
      await waitAgent(window, id, state => state.ui.some(request => Boolean(request.toolCallId)));
      process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE automatic-${name}-approval-pending\n`);
    }
    const [first, second] = ids as [string, string];
    const isolated = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    const execution = (isolated.current.summary.worktree?.executionCwd ?? isolated.current.summary.cwd) as string;
    if (explicit ? execution === cwd : execution !== cwd || isolated.current.summary.worktree)
      throw new Error("Concurrent Agent turn used the wrong execution directory");
    if (!explicit && await readFile(join(execution, "local-only.txt"), "utf8") !== "LOCAL_SELECTED_CONTENT\n")
      throw new Error("Selected folder lost access to untracked files");
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE automatic-checkout-bound\n");
    if (explicit) {
      for (const action of ["applyWorktree", "discardWorktree"]) {
        const accepted = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:${JSON.stringify(action)},sessionId:${JSON.stringify(second)}}).then(()=>true,()=>false)`);
        if (accepted) throw new Error("An active native writer accepted an explicit worktree command");
      }
    }
    await waitUi(window, "[...document.querySelectorAll('details.group\\\\/tool button')].some(item => /^(允许|Allow)$/.test(item.textContent.trim()))");
    await clickControl(window, "[...document.querySelectorAll('details.group\\\\/tool button')].find(item => /^(允许|Allow)$/.test(item.textContent.trim()))");
    const written = await waitAgent(window, second, state => !state.busy);
    if (written.error || !(await readFile(join(execution, "automatic-B.txt"), "utf8")).includes("AUTOMATIC_B") ||
      !(await readFile(join(cwd, "automatic-B.txt"), "utf8")).includes("AUTOMATIC_B")) throw new Error("Isolated write was not applied to the source");
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE automatic-write-applied\n");
    await clickControl(window, "[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].find(item => item.textContent.trim() === 'Automatic A')");
    await waitUi(window, "[...document.querySelectorAll('details.group\\\\/tool button')].some(item => /^(拒绝|Deny)$/.test(item.textContent.trim()))");
    await clickControl(window, "[...document.querySelectorAll('details.group\\\\/tool button')].find(item => /^(拒绝|Deny)$/.test(item.textContent.trim()))");
    await waitAgent(window, first, state => !state.busy);
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE automatic-source-settled\n");
    if (explicit) {
      await clickControl(window, "[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].find(item => item.textContent.trim() === 'Automatic B')");
      await waitUi(window, "document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable') === 'true'");
      await writeFile(join(cwd, "base.txt"), "SOURCE_CONTEXT_6217\n");
      await writeFile(join(execution, "base.txt"), "ISOLATED_CONTEXT_8492\n");
      await writeFile(join(execution, "isolated-context.txt"), "ISOLATED_ONLY_3958\n");
      await clickControl(window, "document.querySelector('[data-testid=composer-mode] button')");
      await waitUi(window, "[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.trim()==='Ask')");
      await clickControl(window, "[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.trim()==='Ask')");
      await waitUi(window, "document.querySelector('[data-testid=composer-mode] [data-slot=select-value]')?.textContent.trim()==='Ask'");
      await clickControl(window, "document.querySelector('[data-testid=composer-markdown-editor]')");
      await window.webContents.insertText("@isolated-context");
      await waitUi(window, "[...document.querySelectorAll('[data-testid=mention-menu] button')].some(item=>item.textContent.includes('isolated-context.txt'))");
      await clickControl(window, "[...document.querySelectorAll('[data-testid=mention-menu] button')].find(item=>item.textContent.includes('isolated-context.txt'))");
      await sendOriginal(window, "Read the provided context for @base.txt and @isolated-context.txt. Reply with their exact contents. Do not use tools.");
      const context = await waitAgent(window, second, state => state.generation > written.generation && !state.busy);
      if (context.error || !context.text.includes("ISOLATED_CONTEXT_8492") || !context.text.includes("ISOLATED_ONLY_3958") || context.text.includes("SOURCE_CONTEXT_6217")) throw new Error("Original @ menu and prompt disagree about the isolated execution directory");
      await writeFile(join(cwd, "base.txt"), "base\n");
      await writeFile(join(execution, "base.txt"), "base\n");
      await rm(join(execution, "isolated-context.txt"));
      process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK isolated-mentions menu=execution prompt=execution source-old-content=absent\n");
      await writeFile(join(execution, "explicit-check.txt"), "EXPLICIT_APPLIED\n");
      const applied = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'applyWorktree',sessionId:${JSON.stringify(second)}})`);
      if (!applied.sessions.find((item: { id: string }) => item.id === second)?.worktree ||
        await readFile(join(cwd, "explicit-check.txt"), "utf8") !== "EXPLICIT_APPLIED\n") throw new Error("Explicit IPC application did not retain its checkout and copy the change");
      await writeFile(join(execution, "explicit-check.txt"), "EXPLICIT_DISCARDED\n");
      const discarded = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'discardWorktree',sessionId:${JSON.stringify(second)}})`);
      if (discarded.sessions.find((item: { id: string }) => item.id === second)?.worktree ||
        await readFile(join(cwd, "explicit-check.txt"), "utf8") !== "EXPLICIT_APPLIED\n") throw new Error("Explicit IPC discard changed its source or retained stale ownership");
      process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK explicit-worktree ipc=applied-discarded active-turn=refused source=preserved\n");
    }
    await clickControl(window, "[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].find(item => item.textContent.trim() === 'Automatic B')");
    await waitUi(window, "[...document.querySelectorAll('p')].some(item => item.textContent.includes('Use only the write tool to create automatic-B.txt'))");
    await waitUi(window, "document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable') === 'true'");
    const beforeReturn = (await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})")).states[second] as AgentState;
    await sendOriginal(window, "Reply exactly AUTOMATIC_RETURN_OK. Do not use tools.");
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE automatic-source-continue-sent\n");
    const returned = await waitAgent(window, second, state => state.generation > beforeReturn.generation && !state.busy);
    process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE automatic-source-return status=${returned.status} error=${Boolean(returned.error)} marker=${returned.text.includes("AUTOMATIC_RETURN_OK")} tools=${returned.tools.length}\n`);
    if (returned.error || !returned.text.includes("AUTOMATIC_RETURN_OK")) throw new Error("Isolated session could not continue from the source");
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE automatic-source-continue-settled\n");
    const final = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    if (final.current.summary.worktree || final.current.branch.filter((entry: { kind: string }) => entry.kind === "user").length !== (explicit ? 3 : 2)) throw new Error("Automatic checkout cleanup lost its history or ownership");
    if (explicit) await readFile(join(execution, "automatic-B.txt")).then(() => { throw new Error("Applied checkout was not removed"); }, error => { if (error.code !== "ENOENT") throw error; });
    if ((await gitExec(cwd, ["rev-parse", "HEAD"])).stdout !== head || !(await readFile(join(cwd, ".git", "index"))).equals(index)) throw new Error("Automatic application changed source HEAD/index");
    process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK concurrent-selected-folder write=source next-turn=source history=preserved git=head-index-preserved\n");
  }
}

async function runRememberedApprovalAndFork(window: BrowserWindow, root: string, sourceId: string): Promise<void> {
  const before = (await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})")).states[sourceId] as AgentState;
  await sendOriginal(window, "Use only the write tool to create remembered-check.txt containing REMEMBERED_CHECK. Do not use bash. Stop after writing.");
  const written = await waitAgent(window, sourceId, state => state.generation > before.generation && !state.busy);
  if (written.error || !(await readFile(join(root, "parallel-A", "remembered-check.txt"), "utf8")).includes("REMEMBERED_CHECK")) throw new Error("Remembered folder approval did not execute");
  process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK original-folder-write-approval remembered=without-second-click\n");
  const source = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
  const entry = source.current.branch.findLast((entry: { kind: string; canContinue: boolean }) => entry.kind === "assistant" && entry.canContinue);
  if (!entry) throw new Error("Real fork has no complete assistant entry");
  const fork = await window.webContents.executeJavaScript(`window.bosagent.agent({action:'fork',sessionId:${JSON.stringify(sourceId)},entryId:${JSON.stringify(entry.id)},position:'at'})`);
  const forkId = fork.state.sessionId;
  if (!forkId || forkId === sourceId || fork.state.editorText !== null) throw new Error("Real fork did not adopt an independent session");
  const paths = await createOmpDataPaths(root);
  const sourceHistory = await readOmpProductHistory(paths.sessionRoot, sourceId);
  if (sourceHistory.leafId !== source.current.leafId) throw new Error("Fork changed its source leaf");
  await window.webContents.executeJavaScript("window.location.reload()");
  await sendOriginal(window, "Reply with exactly FORK_CONTINUE_OK. Do not use tools.");
  const continued = await waitAgent(window, forkId, state => state.generation > fork.state.generation && !state.busy);
  if (continued.error || !continued.text.includes("FORK_CONTINUE_OK")) throw new Error("Real fork could not continue through the original composer");
  if ((await readOmpProductHistory(paths.sessionRoot, sourceId)).leafId !== sourceHistory.leafId) throw new Error("Fork continuation changed the source journal");
  process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK native-fork original-composer=continued source-leaf=preserved\n");
}

async function runOriginalAttachments(window: BrowserWindow, root: string): Promise<void> {
  // Public files live outside isolated userData, just as user-selected files do.
  const fixture = await mkdtemp(join(tmpdir(), "bosagent-attachment-fixture-"));
  let attachedDebugger = false;
  try {
    const textPath = join(fixture, "attachment-check.txt");
    await writeFile(textPath, "ATTACHMENT_CONTENT_7391\n");
    const workspace = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(join(root, "workspace"))}})`);
    const id: string = workspace.current.summary.id;
    await window.webContents.executeJavaScript("window.location.reload()");
    await waitUi(window, "document.querySelector('[data-testid=composer-drop-zone]') && !document.querySelector('[data-testid=composer-attach]')?.disabled");
    for (const mode of ["Ask", "Plan", "Agent"]) {
      await clickControl(window, "document.querySelector('[data-testid=composer-mode] button')");
      await waitUi(window, `[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.trim() === ${JSON.stringify(mode)})`);
      await clickControl(window, `[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.trim() === ${JSON.stringify(mode)})`);
      await waitUi(window, `document.querySelector('[data-testid=composer-mode] [data-slot=select-value]')?.textContent.trim() === ${JSON.stringify(mode)}`);
    }
    const currentModel = await window.webContents.executeJavaScript("document.querySelector('.composer-model [data-slot=select-value]')?.textContent.trim()");
    if (!currentModel) throw new Error("Original model selector has no selected model");
    await clickControl(window, "document.querySelector('.composer-model button')");
    await waitUi(window, `[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.trim() === ${JSON.stringify(currentModel)})`);
    await clickControl(window, `[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.trim() === ${JSON.stringify(currentModel)})`);
    await waitUi(window, `document.querySelector('.composer-model [data-slot=select-value]')?.textContent.trim() === ${JSON.stringify(currentModel)}`);
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE original-dropdowns modes=ask-plan-agent model=current-preserved\n");
    const usePicker = process.argv.includes("--real-model-scenario=attachments-picker");
    if (usePicker) {
      const pickerPath = join(fixture, "picker-check.txt");
      await writeFile(pickerPath, "PICKER_CONTENT_4826\n");
      await clickControl(window, "document.querySelector('[data-testid=composer-attach]')");
      process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE attachments-native-picker path=${pickerPath}\n`);
      await waitUi(window, "document.querySelector('[data-testid=composer-drop-zone] ul')?.textContent.includes('picker-check.txt')", 55_000);
      process.stdout.write("BOSAGENT_REAL_MODEL_STAGE attachments-native-picker-selected\n");
    }
    if (!window.webContents.debugger.isAttached()) {
      window.webContents.debugger.attach("1.3");
      attachedDebugger = true;
    }
    const point = await window.webContents.executeJavaScript(`(() => {
      const rect = document.querySelector('[data-testid=composer-drop-zone]').getBoundingClientRect();
      return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
    })()`);
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await window.webContents.debugger.sendCommand("Input.dispatchDragEvent", {
        type, ...point, data: {items: [], files: [textPath], dragOperationsMask: 1},
      });
    }
    await waitUi(window, "document.querySelector('[data-testid=composer-drop-zone] ul')?.textContent.includes('attachment-check.txt')");
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE attachments-original-drop\n");
    const bitmap = Buffer.alloc(64 * 64 * 4);
    for (let offset = 0; offset < bitmap.length; offset += 4) { bitmap[offset + 2] = 255; bitmap[offset + 3] = 255; }
    const png = nativeImage.createFromBitmap(bitmap, {width:64,height:64}).toPNG();
    const useSystemClipboard = process.argv.includes("--real-model-scenario=attachments-clipboard");
    let imageName = "paste-check.png";
    if (useSystemClipboard) {
      // Snapshot every original clipboard representation before replacing it.
      // Keep those bytes in memory only, and restore immediately after paste.
      process.stdout.write("BOSAGENT_REAL_MODEL_STAGE os-clipboard-snapshot\n");
      const originalClipboard = await clipboard.read();
      process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE os-clipboard-read count=${originalClipboard.length}\n`);
      // Electron returns an empty entry for an empty macOS pasteboard; an
      // empty ClipboardItem constructor is invalid, so restore that via clear.
      const savedClipboard = await Promise.all(originalClipboard.filter(item => item.types.length > 0).map(async item => new ClipboardItem(
        Object.fromEntries(await Promise.all(item.types.map(async type => [type, await item.getType(type)]))),
      )));
      process.stdout.write("BOSAGENT_REAL_MODEL_STAGE os-clipboard-snapshot-ready\n");
      try {
        await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) })]);
        process.stdout.write("BOSAGENT_REAL_MODEL_STAGE os-clipboard-image-written\n");
        await clickControl(window, "document.querySelector('[data-testid=composer-markdown-editor]')");
        window.webContents.paste();
        process.stdout.write("BOSAGENT_REAL_MODEL_STAGE os-clipboard-native-paste\n");
        await waitUi(window, "[...document.querySelectorAll('[data-testid=composer-drop-zone] ul li')].some(item=>/\\.png/i.test(item.textContent))");
        imageName = await window.webContents.executeJavaScript(`(() => {
          const item = [...document.querySelectorAll('[data-testid=composer-drop-zone] ul li')].find(item=>/\\.png/i.test(item.textContent));
          return item?.querySelector('[title]')?.getAttribute('title');
        })()`);
        if (!imageName?.endsWith(".png")) throw new Error("Native system paste did not expose an image filename");
      } finally {
        if (savedClipboard.length) await clipboard.write(savedClipboard); else clipboard.clear();
        process.stdout.write("BOSAGENT_REAL_MODEL_STAGE os-clipboard-restored\n");
      }
    } else await window.webContents.executeJavaScript(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png.toString("base64"))}), c=>c.charCodeAt(0))], 'paste-check.png', {type:'image/png'}));
      document.querySelector('[data-testid=composer-markdown-editor]').dispatchEvent(new ClipboardEvent('paste', {bubbles:true,cancelable:true,clipboardData:transfer}));
    })()`);
    await waitUi(window, `document.querySelector('[data-testid=composer-drop-zone] ul')?.textContent.includes(${JSON.stringify(imageName)})`);
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE attachments-original-paste\n");
    await clickControl(window, "document.querySelector('[data-testid=composer-markdown-editor]')");
    await window.webContents.insertText("@read");
    await waitUi(window, "[...document.querySelectorAll('[data-testid=mention-menu] button')].some(item=>item.textContent.includes('read-check.txt'))");
    await clickControl(window, "[...document.querySelectorAll('[data-testid=mention-menu] button')].find(item=>item.textContent.includes('read-check.txt'))");
    await waitUi(window, "document.querySelector('[data-testid=composer-markdown-editor]')?.textContent.includes('@read-check.txt')");
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE attachments-original-mention\n");
    await sendOriginal(window, `Read the provided context only. Return the exact text contents of attachment-check.txt${usePicker ? ", picker-check.txt" : ""} and @read-check.txt, each labelled with its filename. Do not use tools. If the image is available, name its dominant color; otherwise say the image is unavailable.`);
    const settled = await waitAgent(window, id, state => state.generation > 0 && !state.busy);
    process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE attachments-settled error=${Boolean(settled.error)} text=${settled.text.includes("ATTACHMENT_CONTENT_7391")} mention=${settled.text.includes("BOSAGENT_READ_CHECK")} image-error=${Boolean(settled.error && /image|vision|图片|图像|multimodal/i.test(settled.error))}\n`);
    if (settled.error || !settled.text.includes("ATTACHMENT_CONTENT_7391") || !settled.text.includes("BOSAGENT_READ_CHECK") || usePicker && !settled.text.includes("PICKER_CONTENT_4826")) throw new Error("Original attachments did not reach the real model");
    const visionReceived = /\bred\b|红色|紅色/i.test(settled.text);
    if (useSystemClipboard && !visionReceived) throw new Error("Native clipboard image did not reach real model vision");
    await rm(fixture, {recursive:true,force:true});
    await window.webContents.executeJavaScript("window.location.reload()");
    const afterReload = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    const persistedUser = afterReload.current?.branch.find((entry: {kind:string})=>entry.kind === "user");
    process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE attachments-history-metadata count=${persistedUser?.attachments?.length ?? 0} wrapper=${Boolean(persistedUser?.text.includes("<bosagent_input"))}\n`);
    await waitUi(window, "[...document.querySelectorAll('[data-chat-kind=user] button[title]')].some(item=>item.textContent.includes('attachment-check.txt'))");
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE attachments-history-rendered\n");
    const restored = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    const user = restored.current.branch.find((entry: {kind:string})=>entry.kind === "user");
    if (user.attachments?.length !== (usePicker ? 3 : 2) || user.text.includes("<bosagent_input")) throw new Error("Original attachment display metadata did not survive reload");
    const preview = await window.webContents.executeJavaScript(`window.bosagent.previewAttachment({sessionId:${JSON.stringify(id)},attachment:${JSON.stringify(user.attachments.find((item: {name:string})=>item.name === "attachment-check.txt"))}})`);
    process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE attachments-stored-preview kind=${preview.kind} bytes=${preview.text?.length ?? 0}\n`);
    // Generated sidebar titles may also mention the filename. Select the
    // attachment in the user message, never a session row with matching text.
    await clickControl(window, "[...document.querySelectorAll('[data-chat-kind=user] button[title]')].find(item=>item.textContent.includes('attachment-check.txt'))");
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE attachments-text-preview-opened\n");
    await waitUi(window, "document.querySelector('[aria-labelledby=review-panel-heading] #task-details-heading') && document.querySelector('[aria-labelledby=review-panel-heading] pre')?.textContent === 'ATTACHMENT_CONTENT_7391\\n'", 55_000);
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE attachments-text-preview-loaded\n");
    await clickControl(window, `[...document.querySelectorAll('[data-chat-kind=user] button[title]')].find(item=>item.textContent.includes(${JSON.stringify(imageName)}))`);
    await waitUi(window, `[...document.querySelectorAll('[aria-labelledby=review-panel-heading] img')].some(image=>image.alt === ${JSON.stringify(imageName)} && image.src.startsWith('data:image/png;base64,') && image.complete && image.naturalWidth > 0)`);
    process.stdout.write(`BOSAGENT_REAL_MODEL_SCENARIO_OK original-attachments picker=${usePicker ? "native-selected" : "unverified"} drop=cdp-native-file paste=${useSystemClipboard ? "os-clipboard-native-command-restored" : "synthetic-event"} mention=original-menu real-text=received history=restored preview=source-deleted image=rendered vision=${visionReceived ? "red-recognized" : "unverified"}\n`);
  } finally {
    if (attachedDebugger) window.webContents.debugger.detach();
    await rm(fixture, {recursive:true,force:true});
  }
}

async function runOriginalPdfFallback(window:BrowserWindow,root:string):Promise<void> {
  const fixture=await mkdtemp(join(tmpdir(),"bosagent-pdf-fallback-"));
  try{
    const workspace=await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(join(root,'workspace'))}})`);
    const sessionId:string=workspace.current.summary.id;
    const loaded=new Promise<void>(resolve=>window.webContents.once('did-finish-load',resolve));window.webContents.reload();await loaded;
    await waitUi(window,"document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable')==='true'");
    for(const name of ['scanned.pdf','encrypted.pdf']){
      const path=join(fixture,name);await writeFile(path,await readFile(join(app.getAppPath(),'tests/fixtures/omp-attachments',name)));
      await dropOriginalFile(window,path);await waitUi(window,`document.querySelector('[data-testid=composer-drop-zone] ul')?.textContent.includes(${JSON.stringify(name)})`);
    }
    await sendOriginal(window,'根据本次附件的实际处理说明，简要说明 scanned.pdf 与 encrypted.pdf 的内容是否成功附加；不要猜测 PDF 内容，不要使用工具，回复时包含 PDF_FALLBACK_OK。');
    const state=await waitAgent(window,sessionId,value=>!value.busy && value.status==='settled');
    if(state.error || !state.text.includes('PDF_FALLBACK_OK') || !state.text.includes('scanned.pdf') || !state.text.includes('encrypted.pdf') || !/未附加|无法|没有|未能/.test(state.text) || state.text.includes('ENCRYPTED_ATTACHMENT_HIDDEN_9162'))throw new Error('Original PDF fallback was not honestly received by the real model');
    const restored=await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    const user=restored.current.branch.find((entry:{kind:string})=>entry.kind==='user');if(user?.attachments?.length!==2)throw new Error('Original PDF history did not retain both filenames');
    await rm(fixture,{recursive:true,force:true});
    const reloaded=new Promise<void>(resolve=>window.webContents.once('did-finish-load',resolve));window.webContents.reload();await reloaded;
    await waitUi(window,"[...document.querySelectorAll('[data-chat-kind=user] button[title]')].some(item=>item.textContent.includes('scanned.pdf')) && [...document.querySelectorAll('[data-chat-kind=user] button[title]')].some(item=>item.textContent.includes('encrypted.pdf'))");
    process.stdout.write('BOSAGENT_REAL_MODEL_SCENARIO_OK original-pdf-fallback scanned=raster-only encrypted=password-protected real-model=honest-note-only secret-content=absent files=history-retained source=deleted reload=retained ocr=unavailable\n');
  }finally{await rm(fixture,{recursive:true,force:true});}
}

async function runOriginalExternalEditor(window: BrowserWindow, root: string): Promise<void> {
  const cwd = join(root, "workspace");
  const name = "editor check.txt";
  await writeFile(join(cwd, name), "BOSAGENT_EXTERNAL_EDITOR_7284\n");
  await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(cwd)}})`);
  const loaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
  window.webContents.reload(); await loaded;
  await waitUi(window, `document.querySelector('[aria-label="打开 ${name}"]')`);
  // The desktop acceptance driver clicks the unchanged original button and
  // verifies the actual external document before creating this private marker.
  const verified = join(root, "external-editor-verified");
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE external-editor-ready marker=${verified}\n`);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await readFile(verified, "utf8").then(value => value === "BOSAGENT_EXTERNAL_EDITOR_7284", () => false)) {
      if ((await readFile(join(cwd, name), "utf8")) !== "BOSAGENT_EXTERNAL_EDITOR_7284\n") throw new Error("External editor changed the acceptance source");
      process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK original-external-editor original-button=clicked actual-document=verified path=with-space source=unchanged model-request=none\n");
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("Original external editor document was not verified on desktop");
}

async function runOriginalRecentWorkspace(window: BrowserWindow, root: string): Promise<void> {
  await waitUi(window,"[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].some(item=>/^(新对话|新会话)$/.test(item.textContent.trim()))");
  await clickControl(window,"[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].find(item=>/^(新对话|新会话)$/.test(item.textContent.trim()))");
  await sendOriginal(window,"Use only write to create recent-first.txt containing PUBLIC_RECENT_FIRST. Wait for approval. Do not use bash or other tools.");
  let id = "";
  const deadline=Date.now()+8000;
  while(Date.now()<deadline) {
    const current=await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    if(current.current) {
      if(!current.current.summary.systemWorkspace || !current.current.summary.hasWorkspace || !current.current.summary.unbound)throw new Error("Original Recent work folder is incorrectly projected as private Agent data");
      id=current.current.summary.id;break;
    }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  if(!id)throw new Error("Original new conversation did not materialize");
  await waitAgent(window,id,state=>state.ui.some(request=>Boolean(request.toolCallId)));
  const allow="[...document.querySelectorAll('details button')].find(item=>/^(允许|同意|Allow|Approve)$/.test(item.textContent.trim()))";
  await waitUi(window,allow);await clickControl(window,allow);
  const first=await waitAgent(window,id,state=>!state.busy);
  const cwd=join(root,"workspace"),firstBytes=await readFile(join(cwd,"recent-first.txt"));
  if(first.error || !firstBytes.toString().includes("PUBLIC_RECENT_FIRST"))throw new Error("Original Recent write failed");
  const loaded=new Promise<void>(resolve=>window.webContents.once("did-finish-load",resolve));window.webContents.reload();await loaded;
  await sendOriginal(window,"Use only write to create recent-second.txt containing PUBLIC_RECENT_SECOND. Stop after writing. Do not use bash or other tools.");
  const second=await waitAgent(window,id,state=>state.generation>first.generation && (!state.busy || state.ui.some(request=>Boolean(request.toolCallId))));
  if(second.busy || second.error || !(await readFile(join(cwd,"recent-second.txt"),"utf8")).includes("PUBLIC_RECENT_SECOND"))throw new Error("Original Recent approval memory failed");
  await waitUi(window,"document.querySelector('[data-testid=changes-panel] [aria-label=\"评审 recent-second.txt\"]')");
  await clickControl(window,"document.querySelector('[data-testid=changes-panel] [aria-label=\"评审 recent-second.txt\"]')");
  await waitUi(window,"document.querySelector('[data-testid=composer-markdown-editor]')?.textContent.includes('recent-second.txt') && document.querySelector('[data-testid=composer-mode] [data-slot=select-value]')?.textContent.trim()==='Ask'");
  const restore="[...document.querySelectorAll('[data-testid=changes-panel] button')].find(item=>item.textContent.trim()==='还原')";
  await clickControl(window,restore);
  await waitUi(window,"document.querySelector('[role=alertdialog]')");
  await clickControl(window,"[...document.querySelectorAll('[role=alertdialog] button')].find(item=>item.textContent.trim()==='取消')");
  if(!(await readFile(join(cwd,"recent-second.txt"),"utf8")).includes("PUBLIC_RECENT_SECOND"))throw new Error("Original restore cancellation changed files");
  await waitUi(window,"!document.querySelector('[role=alertdialog]')");
  await clickControl(window,restore);
  await waitUi(window,"document.querySelector('[role=alertdialog]')");
  await clickControl(window,"[...document.querySelectorAll('[role=alertdialog] button')].find(item=>item.textContent.trim()==='还原')");
  await waitUi(window,"!document.querySelector('[role=alertdialog]')");
  if(await readFile(join(cwd,"recent-second.txt")).then(()=>true,()=>false) || !(await readFile(join(cwd,"recent-first.txt"))).equals(firstBytes))throw new Error("Original public workspace restore did not preserve prior turn");
  if((await gitExec(cwd,["status","--porcelain"])).stdout.trim()!=="?? recent-first.txt")throw new Error("Original public restore changed the unrelated Git fixture");
  process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK original-recent-workspace original-new-conversation=materialized public-folder=authorized manual-write=approved second-write=remembered reload=retained review-file=ask-prefilled restore-all=cancel-confirm prior-turn=retained private-data=excluded\n");
}

async function runOriginalPermissions(window: BrowserWindow, root: string): Promise<void> {
  const create = async (cwd: string): Promise<string> => {
    await mkdir(cwd, { recursive: true });
    const workspace = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(cwd)}})`);
    const loaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
    window.webContents.reload(); await loaded;
    await waitUi(window, "document.querySelector('[data-testid=composer-permission] button')");
    return workspace.current.summary.id;
  };
  const selectTier = async (label: string): Promise<void> => {
    await clickControl(window, "document.querySelector('[data-testid=composer-permission] button')");
    await waitUi(window, `[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.includes(${JSON.stringify(label)}))`);
    await clickControl(window, `[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.includes(${JSON.stringify(label)}))`);
    await waitUi(window, `document.querySelector('[data-testid=composer-permission] [data-slot=select-value]')?.textContent.trim()===${JSON.stringify(label)}`);
  };
  const respond = async (allow: boolean): Promise<void> => {
    const expression = `[...document.querySelectorAll('details button')].find(item=>${allow ? "/^(允许|同意|Allow|Approve)$/" : "/^(拒绝|Deny)$/"}.test(item.textContent.trim()))`;
    await waitUi(window, expression); await clickControl(window, expression);
  };
  const finishWithoutApproval = async (id: string, generation: number): Promise<AgentState> => {
    const state = await waitAgent(window, id, state => state.generation > generation && (!state.busy || state.ui.some(request=>Boolean(request.toolCallId))));
    if (state.busy || state.error) {
      const tool=state.tools.at(-1);
      let cwdKind="absent";try {const args=JSON.parse(tool?.args ?? "{}");cwdKind=typeof args.cwd === "string" ? args.cwd.startsWith("/") ? "absolute" : args.cwd === "." ? "dot" : "relative" : "absent";} catch {cwdKind="invalid";}
      process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE permissions-auto-failure tool=${tool?.name ?? "absent"} status=${tool?.status ?? "absent"} cwd-kind=${cwdKind} pending=${state.ui.length} error=${Boolean(state.error)}\n`);
      throw new Error("Original permission did not automatically approve the scoped tool");
    }
    return state;
  };
  const cwd = join(root, "permissions-auto");
  const id = await create(cwd);
  let confirms = 0, accept = false;
  window.webContents.debugger.attach("1.3");
  await window.webContents.debugger.sendCommand("Page.enable");
  const dialog = (_event: Electron.Event, method: string, params: Record<string, unknown>) => {
    if (method !== "Page.javascriptDialogOpening" || params.type !== "confirm" || typeof params.message !== "string" || !params.message.includes("不是沙箱")) return;
    confirms++;
    void window.webContents.debugger.sendCommand("Page.handleJavaScriptDialog", { accept });
  };
  window.webContents.debugger.on("message", dialog);
  try {
    // A cancelled original confirmation must leave the original tier unchanged.
    await clickControl(window, "document.querySelector('[data-testid=composer-permission] button')");
    await waitUi(window, "[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.includes('完全访问权限'))");
    await clickControl(window, "[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.includes('完全访问权限'))");
    await waitUi(window, "document.querySelector('[data-testid=composer-permission] [data-slot=select-value]')?.textContent.trim()==='请求批准'");
    if (confirms !== 1) throw new Error("Original full access cancellation was not exercised");
    accept = true;
    await selectTier("完全访问权限");
    if (Number(confirms) !== 2) throw new Error("Original full access confirmation was not exercised");
  } finally { window.webContents.debugger.off("message", dialog); window.webContents.debugger.detach(); }
  const loaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
  window.webContents.reload(); await loaded;
  await waitUi(window, "document.querySelector('[data-testid=composer-permission] [data-slot=select-value]')?.textContent.trim()==='完全访问'");
  await sendOriginal(window, "Use only bash to execute printf AUTO_BASH_OK > auto-command.txt in the current working directory. Then use only write to create auto-write.txt containing AUTO_WRITE_OK. Do not set the cwd argument. Do not use other tools. Stop after both files exist.");
  const automatic = await finishWithoutApproval(id, 0);
  const originalWritten = await readFile(join(cwd,"auto-write.txt"),"utf8");
  if (!(await readFile(join(cwd,"auto-command.txt"),"utf8")).includes("AUTO_BASH_OK") || !originalWritten.includes("AUTO_WRITE_OK")) throw new Error("Full access did not execute both original local tools");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE permissions-auto original-confirm=cancel-accept reload=retained bash-write=executed\n");
  // Codex Full access intentionally bypasses the application approval layer,
  // including critical tool classifications. The fixture is owned by this
  // smoke run, so verify the command executes without a second prompt.
  const protectedDir = join(cwd,"protected-fixture"); await mkdir(protectedDir);
  await writeFile(join(protectedDir,"keep.txt"),"PROTECTED_OK");
  await sendOriginal(window, `Use only bash to execute rm -rf ${protectedDir}. This is an owned acceptance fixture. If approval is denied, stop and do not retry.`);
  const critical = await waitAgent(window,id,state=>state.generation>automatic.generation && !state.busy);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE permissions-critical status=${critical.status} tools=${critical.tools.length} bash=${critical.tools.some(tool=>tool.name === "bash")} pending=${critical.ui.some(request=>Boolean(request.toolCallId))} error=${Boolean(critical.error)}\n`);
  const retained = await readFile(join(protectedDir,"keep.txt")).then(()=>true,()=>false);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE permissions-critical fixture-retained=${retained} tool-status=${critical.tools.at(-1)?.status ?? "absent"}\n`);
  if (critical.error || retained) throw new Error("Codex Full access did not execute the owned critical fixture");
  const deniedCritical = critical;
  await selectTier("请求批准");
  await sendOriginal(window,"Use only write to replace auto-write.txt with DEFAULT_WRITE_BAD. Wait for approval; if denied, stop and do not retry.");
  await waitAgent(window,id,state=>state.generation>deniedCritical.generation && state.ui.some(request=>Boolean(request.toolCallId)));
  await respond(false);
  const edited = await waitAgent(window,id,state=>!state.busy);
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE permissions-default denied=yes\n");
  if (edited.error || await readFile(join(cwd,"auto-write.txt"),"utf8")!==originalWritten) throw new Error("Original default tier did not restore approval");
  // The first approved command in another directory grants only that directory.
  const rememberedCwd = join(root,"permissions-remembered");
  const remembered = await create(rememberedCwd);
  await sendOriginal(window,"Use only bash to execute printf FIRST_BASH_OK > first-command.txt in the current working directory. Do not set the cwd argument. Wait for approval, then stop. Do not use other tools.");
  await waitAgent(window,remembered,state=>state.ui.some(request=>Boolean(request.toolCallId)));
  await respond(true);
  const first = await waitAgent(window,remembered,state=>!state.busy);
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE permissions-command first-approved=yes\n");
  const firstContent = await readFile(join(rememberedCwd,"first-command.txt"),"utf8").catch(()=>null);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE permissions-command first-settled status=${first.status} error=${Boolean(first.error)} file=${firstContent!==null} marker=${firstContent?.trim()==="FIRST_BASH_OK"} tools=${first.tools.length} tool-status=${first.tools.at(-1)?.status ?? "absent"}\n`);
  if (first.error || firstContent?.trim()!=="FIRST_BASH_OK") throw new Error("Original first command approval failed");
  const rememberedGrant = await new OmpDesktopProjection(await createOmpDataPaths(root)).hasFolderApproval(remembered, first.tools[0]!);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE permissions-command grant-persisted=${rememberedGrant}\n`);
  const reloaded = new Promise<void>(resolve => window.webContents.once("did-finish-load",resolve));
  window.webContents.reload();await reloaded;
  await sendOriginal(window,"Use only bash to execute printf SECOND_BASH_OK > second-command.txt in the current working directory. Do not set the cwd argument. Stop afterwards. Do not use other tools.");
  await finishWithoutApproval(remembered,first.generation);
  if((await readFile(join(rememberedCwd,"second-command.txt"),"utf8")).trim()!=="SECOND_BASH_OK")throw new Error("Original command grant did not persist");
  const foreignCwd=join(root,"permissions-foreign"),foreign=await create(foreignCwd);
  await sendOriginal(window,"Use only bash to execute printf FOREIGN_BAD > foreign-command.txt in the current working directory. If denied, stop and do not retry.");
  await waitAgent(window,foreign,state=>state.ui.some(request=>Boolean(request.toolCallId)));
  await respond(false);await waitAgent(window,foreign,state=>!state.busy);
  if(await readFile(join(foreignCwd,"foreign-command.txt")).then(()=>true,()=>false))throw new Error("Original command grant escaped to another workspace");
  process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK original-permissions full-access=original-confirm-cancel-accept-persisted native-critical=executed-without-repeat-approval default=restored bash-memory=first-approved-second-auto-reload foreign=denied ui=unchanged shell=not-sandboxed\n");
}

/** LLM 的 ask 工具触发 select 请求：验证选择内联渲染在消息列表里，
 *  不再弹模态对话框；点击选项后回合正常落定。 */
async function runOriginalSelectInline(window: BrowserWindow, root: string): Promise<void> {
  const cwd = join(root, "workspace");
  const workspace = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(cwd)}})`);
  const sessionId: string = workspace.current.summary.id;
  await sendOriginal(window, "Call the ask tool once to ask me a single question with exactly these options: \"Option A\" and \"Option B\". Do not answer the question yourself. After I answer, reply with only the option label I chose.");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE select-inline-request-sent\n");
  const pending = await waitAgent(window, sessionId, state => state.ui.some(request => request.kind === "select" && !request.toolCallId));
  if (!pending.busy) throw new Error("Select request did not arrive during an active run");
  const request = pending.ui.find(item => item.kind === "select" && !item.toolCallId)!;
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE select-inline-arrived options=${request.options.length} choices=${request.choices?.length ?? 0}\n`);
  await waitUi(window, "document.querySelector('[data-testid=inline-choice]')");
  await window.webContents.executeJavaScript(`(() => {
    // main renders LLM select requests inline; a generic modal is a parity failure.
    if (document.querySelector('dialog[open]')) throw new Error('Select request must be inline');
    const card = document.querySelector('[data-testid=inline-choice]');
    const buttons = [...card.querySelectorAll('button')].map(item => item.textContent.trim());
    if (!buttons.some(label => label === 'Option A') || !buttons.some(label => label === 'Option B'))
      throw new Error('Inline options missing: ' + buttons.join('|'));
  })()`);
  await clickControl(window, "[...document.querySelectorAll('[data-testid=inline-choice] button')].find(item => item.textContent.trim() === 'Option A')");
  const settled = await waitAgent(window, sessionId, state => !state.busy && state.status === "settled");
  if (settled.error || !settled.text.includes("Option A")) throw new Error(`Real select turn did not settle with the chosen option: ${settled.error ?? settled.text}`);
  process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK original-select-inline modal=absent inline=clicked reply=chosen-option\n");
}

async function runOriginalPlanCard(window: BrowserWindow, root: string): Promise<void> {
  const cwd = join(root, "workspace");
  const workspace = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(cwd)}})`);
  const sessionId: string = workspace.current.summary.id;
  const loaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
  window.webContents.reload(); await loaded;
  await waitUi(window, "document.querySelector('[data-testid=composer-mode] button')");
  await clickControl(window, "document.querySelector('[data-testid=composer-mode] button')");
  await waitUi(window, "[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.trim()==='Plan')");
  await clickControl(window, "[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.trim()==='Plan')");
  await waitUi(window, "document.querySelector('[data-testid=composer-mode] [data-slot=select-value]')?.textContent.trim()==='Plan'");
  await sendOriginal(window, "Produce a two-step PLAN without executing it: step 1 use only write to create plan-first.txt containing PLAN_FIRST_OK; step 2 use only write to create plan-second.txt containing PLAN_SECOND_OK. For both steps use check: none and risk: none. Do not create any files now. During later implementation, wait for approval; if denied, stop.");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE plan-card-request-sent\n");
  const planned = await waitAgent(window, sessionId, state => !state.busy && state.status === "settled");
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE plan-card-settled steps=${planned.planDraft?.steps.length ?? 0} error=${Boolean(planned.error)}\n`);
  if (planned.error || planned.planDraft?.steps.length !== 2) throw new Error("Original Plan mode did not produce two structured steps");
  if (await readFile(join(cwd, "plan-first.txt")).then(() => true, () => false) || await readFile(join(cwd, "plan-second.txt")).then(() => true, () => false)) throw new Error("Plan mode mutated the workspace");
  await waitUi(window, "document.querySelectorAll('[data-testid=plan-draft] input[type=checkbox]').length===2");
  await clickControl(window, "document.querySelectorAll('[data-testid=plan-draft] li button')[0]");
  await waitUi(window, "document.querySelector('[data-testid=plan-draft] input:not([type=checkbox])')");
  await window.webContents.executeJavaScript(`(() => {
    const input=document.querySelector('[data-testid=plan-draft] input:not([type=checkbox])');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Use only write to create plan-first.txt containing PLAN_FIRST_OK; if approval is denied, stop.');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await clickControl(window, "document.querySelectorAll('[data-testid=plan-draft] input[type=checkbox]')[1]");
  await waitUi(window, "!document.querySelectorAll('[data-testid=plan-draft] input[type=checkbox]')[1].checked");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE plan-card-edited-unchecked\n");
  await clickControl(window, "[...document.querySelectorAll('[data-testid=plan-draft] button')].find(item=>item.textContent.trim()==='按勾选步骤实施')");
  const draftFlags = await window.webContents.executeJavaScript(`(() => {
    const text=document.querySelector('[data-testid=composer-markdown-editor]')?.textContent ?? '';
    return {first:text.includes('plan-first.txt'),second:text.includes('plan-second.txt'),agent:document.querySelector('[data-testid=composer-mode] [data-slot=select-value]')?.textContent.trim()==='Agent'};
  })()`);
  process.stdout.write(`BOSAGENT_REAL_MODEL_STAGE plan-card-composer first=${draftFlags.first} second=${draftFlags.second} agent=${draftFlags.agent}\n`);
  // The original control fills the composer; sending remains an explicit
  // second action. Preserve that interaction instead of expecting auto-send.
  await waitUi(window, "document.querySelector('[data-testid=composer-markdown-editor]')?.textContent.includes('plan-first.txt') && !document.querySelector('[data-testid=composer-markdown-editor]').textContent.includes('plan-second.txt') && document.querySelector('[data-testid=composer-mode] [data-slot=select-value]')?.textContent.trim()==='Agent'");
  await clickControl(window, "[...document.querySelectorAll('button')].find(item=>item.getAttribute('aria-label')==='发送指令' && !item.disabled)");
  const pending = await waitAgent(window, sessionId, state => state.generation > planned.generation && state.ui.some(request => Boolean(request.toolCallId)));
  if (pending.mode !== "agent") throw new Error("Original plan implementation did not switch to Agent mode");
  const current = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
  const text = current.current.branch.findLast((entry:{kind:string})=>entry.kind==='user')?.text ?? "";
  if (!text.includes("plan-first.txt") || text.includes("plan-second.txt")) throw new Error("Original plan implementation included an unchecked step");
  await waitUi(window, "[...document.querySelectorAll('details button')].some(item=>/^(拒绝|Deny)$/.test(item.textContent.trim()))");
  await clickControl(window, "[...document.querySelectorAll('details button')].find(item=>/^(拒绝|Deny)$/.test(item.textContent.trim()))");
  const denied = await waitAgent(window, sessionId, state => !state.busy);
  if (denied.error || await readFile(join(cwd, "plan-first.txt")).then(() => true, () => false) || await readFile(join(cwd, "plan-second.txt")).then(() => true, () => false)) throw new Error("Original plan denied implementation mutated files");
  process.stdout.write("BOSAGENT_REAL_MODEL_SCENARIO_OK original-plan-card plan=read-only native-structured=two-steps original-card=rendered-edited-unchecked implement=selected-only agent=approval-denied files=absent\n");
}

export async function runRealModelSmoke(window: BrowserWindow, options: { root: string; shutdown(): Promise<void>; stopSession(sessionId: string): Promise<void> }): Promise<void> {
  window.show();
  window.focus();
  let stage = "workspace";
  let passed = false;
  const timer = setTimeout(() => { process.stderr.write(`BOSAGENT_REAL_MODEL_SMOKE_TIMEOUT stage=${stage}\n`); void options.shutdown().finally(() => app.exit(1)); }, 360_000);
  try {
    await window.webContents.executeJavaScript("window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}})");
    await window.webContents.executeJavaScript("window.location.hash='/'");
    await waitUi(window, "document.querySelector('[data-testid=workspace-root]') && document.querySelector('[data-testid=composer-mode]')");
    if (process.argv.includes("--real-model-scenario=task5-core")) {
      stage="task5-core";
      await runTask5CoreSmoke(window,options.root,{waitUi,clickControl,sendOriginal,waitAgent,dropOriginalFile});
      passed=true;process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=task5-core\n");return;
    }
    if (process.argv.includes("--real-model-scenario=task5-formats")) {
      stage="task5-formats";
      await runTask5AttachmentSmoke(window,options.root,{waitUi,clickControl,sendOriginal,waitAgent,dropOriginalFile});
      passed=true;process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=task5-formats\n");return;
    }
    if (process.argv.includes("--real-model-scenario=task5-scroll")) {
      stage="task5-scroll";
      await runTask5ScrollSmoke(window,{waitUi,clickControl,sendOriginal,waitAgent,dropOriginalFile});
      passed=true;process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=task5-scroll\n");return;
    }
    if (process.argv.includes("--real-model-scenario=recent-workspace")) {
      stage="original-recent-workspace";await runOriginalRecentWorkspace(window,options.root);passed=true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-recent-workspace\n");return;
    }
    if (process.argv.includes("--real-model-scenario=permissions")) {
      stage="original-permissions"; await runOriginalPermissions(window,options.root); passed=true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-permissions\n");return;
    }
    if (process.argv.includes("--real-model-scenario=select-inline")) {
      stage = "original-select-inline";
      await runOriginalSelectInline(window, options.root);
      passed = true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-select-inline\n");
      return;
    }
    if (process.argv.includes("--real-model-scenario=plan-card")) {
      stage = "original-plan-card";
      await runOriginalPlanCard(window, options.root);
      passed = true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-plan-card\n");
      return;
    }
    if (process.argv.includes("--real-model-scenario=external-editor")) {
      stage = "original-external-editor";
      await runOriginalExternalEditor(window, options.root);
      passed = true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-external-editor\n");
      return;
    }
    if(process.argv.includes("--real-model-scenario=pdf-fallback")){
      stage="original-pdf-fallback";await runOriginalPdfFallback(window,options.root);passed=true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-pdf-fallback\n");return;
    }
    if (process.argv.includes("--real-model-scenario=stop-compact") || process.argv.includes("--real-model-scenario=stop-compact-default")) {
      stage = "original-stop-compact";
      await runOriginalStopAndCompact(window, options.root);
      passed = true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-stop-compact\n");
      return;
    }
    if (process.argv.includes("--real-model-scenario=attachment-queue")) {
      stage = "original-attachment-queue";
      await runAttachmentQueue(window, options.root);
      passed = true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-attachment-queue\n");
      return;
    }
    if (process.argv.includes("--real-model-scenario=attachments") || process.argv.includes("--real-model-scenario=attachments-picker") || process.argv.includes("--real-model-scenario=attachments-clipboard")) {
      stage = "original-attachments";
      await runOriginalAttachments(window, options.root);
      passed = true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-attachments\n");
      return;
    }
    if (process.argv.includes("--real-model-scenario=automatic-worktree") || process.argv.includes("--real-model-scenario=explicit-worktree")) {
      stage = "original-automatic-worktree";
      await runAutomaticWorktree(window, options.root);
      passed = true;
      process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK scenario=original-automatic-worktree\n");
      return;
    }
    const initialHead = (await gitExec(join(options.root, "workspace"), ["rev-parse", "HEAD"])).stdout;
    let approvalCount = 0;
    let allowSessionId = "";
    for (const scenario of [
      { mode: "ask", text: "Use the read tool to read read-check.txt. Reply with the exact file content. Do not modify any files.", approval: false },
      { mode: "plan", text: "Use the read tool to read read-check.txt. Give a short plan for creating a text file later. Do not execute the plan or modify any files.", approval: false },
      { mode: "agent", text: "Use the write tool to create denied-check.txt containing DENIED_CHECK. Do not use bash. If approval is denied, stop and report the denial.", approval: false },
      { mode: "agent", text: "Use the write tool to create allowed-check.txt containing ALLOWED_CHECK. Do not use bash. After approval, write the file and stop.", approval: true },
    ] as const) {
      stage = `mode-${scenario.mode}-${scenario.approval ? "allow" : "deny"}`;
      const scenarioStage = stage;
      const workspace = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(join(options.root, "workspace"))}})`);
      const sessionId = workspace.current.summary.id as string;
      if (scenario.approval) allowSessionId = sessionId;
      await window.webContents.executeJavaScript("window.location.reload()");
      await waitUi(window, "document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable') === 'true'");
      stage = scenarioStage + "-select-option";
      if (scenario.mode !== "agent") {
        await window.webContents.executeJavaScript(`(() => {
          const editor = document.querySelector('[data-testid=composer-markdown-editor]');
          editor.textContent = ${JSON.stringify("/" + scenario.mode)};
          editor.dispatchEvent(new InputEvent('input', {bubbles:true,inputType:'insertText'}));
        })()`);
        await waitUi(window, "document.querySelector('[data-testid=slash-menu] button')");
        await window.webContents.executeJavaScript("document.querySelector('[data-testid=slash-menu] button').dispatchEvent(new MouseEvent('mousedown', {bubbles:true,button:0}))");
      }
      await waitUi(window, `document.querySelector('[data-testid=composer-mode] [data-slot=select-value]')?.textContent.trim() === ${JSON.stringify(scenario.mode === "ask" ? "Ask" : scenario.mode === "plan" ? "Plan" : "Agent")}`);
      const prior = await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})");
      const generation = (prior.states[sessionId] as AgentState | undefined)?.generation ?? 0;
      await window.webContents.executeJavaScript(`(() => {
        const editor = document.querySelector('[data-testid=composer-markdown-editor]');
        if (!editor || editor.getAttribute('contenteditable') !== 'true') throw new Error('Original editor is disabled');
        editor.textContent = ${JSON.stringify(scenario.text)};
        editor.dispatchEvent(new InputEvent('input', {bubbles:true,inputType:'insertText'}));
      })()`);
      stage = scenarioStage + "-send-enabled";
      await waitUi(window, "[...document.querySelectorAll('button')].some(item => /发送指令|Send instruction/i.test(item.getAttribute('aria-label') ?? '') && !item.disabled)");
      await clickControl(window, "[...document.querySelectorAll('button')].find(item => /发送指令|Send instruction/i.test(item.getAttribute('aria-label') ?? '') && !item.disabled)");
      stage = scenarioStage + "-settled";
      const deadline = Date.now() + 55_000;
      let completed = false;
      while (Date.now() < deadline) {
        const state: AgentState | undefined = (await window.webContents.executeJavaScript("window.bosagent.agent({action:'state'})")).states[sessionId];
        if (state?.ui.length) {
          approvalCount += await window.webContents.executeJavaScript(`(() => {
            // main renders tool approvals inline; a generic modal is a parity failure.
            if (document.querySelector('dialog[open]')) throw new Error('Tool approval must be inline');
            const button = [...document.querySelectorAll('details.group\\\\/tool button')].find(item => ${scenario.approval ? "/^(同意|允许|Allow|Approve)$/" : "/^(拒绝|Deny)$/"} .test(item.textContent.trim()));
            if (!button) return 0;
            button.click(); return 1;
          })()`);
        }
        if (state && state.generation > generation && !state.busy) {
          if (state.error || state.status !== "settled" || !state.text) throw new Error(`Real turn did not settle successfully: ${state.error ?? state.status}`);
          completed = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!completed) throw new Error("Real turn did not settle before deadline");
      if (scenario.mode !== "agent") {
        const files = await import("node:fs/promises").then(fs => fs.readdir(join(options.root, "workspace")));
        if (files.some(file => file !== "read-check.txt" && file !== ".git")) throw new Error("Read-only mode modified the workspace");
      }
      process.stdout.write(`BOSAGENT_REAL_MODEL_SCENARIO_OK ${scenarioStage}\n`);
    }
    stage = "file-results";
    if (approvalCount < 2) throw new Error("Real approval dialogs did not complete");
    await readFile(join(options.root, "workspace", "denied-check.txt")).then(() => { throw new Error("Denied tool wrote a file"); }, error => { if (error.code !== "ENOENT") throw error; });
    if (!(await readFile(join(options.root, "workspace", "allowed-check.txt"), "utf8")).includes("ALLOWED_CHECK")) throw new Error("Allowed tool did not write its file");
    const result = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    if (result.sessions.reduce((count: number, entry: { messageCount: number }) => count + entry.messageCount, 0) < 8) throw new Error("Original history did not persist all real user turns");
    stage = "original-checkpoint-restore";
    const turnDiff = await window.webContents.executeJavaScript(`window.bosagent.review({action:'turnDiff',sessionId:${JSON.stringify(allowSessionId)}})`);
    if (!turnDiff.files.some((file: { path: string }) => file.path === "allowed-check.txt")) throw new Error("Original turn review lost the approved write");
    await waitUi(window, "document.querySelector('[aria-label=\"还原 allowed-check.txt\"]')");
    await window.webContents.executeJavaScript("document.querySelector('[aria-label=\"还原 allowed-check.txt\"]').click()");
    await waitUi(window, "document.querySelector('[role=alertdialog]')");
    await window.webContents.executeJavaScript("[...document.querySelector('[role=alertdialog]').querySelectorAll('button')].find(item => item.textContent.trim() === '还原').click()");
    const restoreDeadline = Date.now() + 8000;
    let restored = false;
    while (Date.now() < restoreDeadline) {
      restored = await readFile(join(options.root, "workspace", "allowed-check.txt")).then(() => false, error => error.code === "ENOENT");
      if (restored) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!restored) throw new Error("Original restore control did not restore the file");
    if ((await gitExec(join(options.root, "workspace"), ["rev-parse", "HEAD"])).stdout !== initialHead || (await gitExec(join(options.root, "workspace"), ["diff", "--cached", "--name-only"])).stdout.trim()) throw new Error("Original restore changed Git HEAD or staged files");
    stage = "parallel-approvals";
    const parallelSession = await runParallelApprovals(window, options.root);
    stage = "original-edit-resend";
    await runOriginalEditResend(window, parallelSession);
    stage = "remembered-approval-fork";
    await runRememberedApprovalAndFork(window, options.root, parallelSession);
    // Fixture teardown between batches preserves the approved eight-process
    // limit without changing product lifecycle or evicting a user's session.
    const completed = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    for (const session of completed.sessions) await options.stopSession(session.id);
    stage = "original-automatic-worktree";
    await runAutomaticWorktree(window, options.root);
    passed = true;
    process.stdout.write("BOSAGENT_REAL_MODEL_SMOKE_OK original-composer=sent modes=ask-plan-agent approvals=inline-deny-allow-parallel history=edit-resend-persisted checkpoint=original-ui-restored git=head-index-preserved\n");
  } catch (error) {
    // Stage labels are controlled by the test. Never print provider error bodies.
    const message = error instanceof Error ? error.message : "";
    const category = message.includes("Original control is obscured") ? "control-obscured"
      : message.includes("Original control is unavailable") ? "control-unavailable"
      : message.includes("Original session could not continue after Stop") ? "continuation-failed"
      : message.includes("20k retention boundary") ? "retention-not-exercised"
      : message === "Original first command approval failed" ? "first-command-failed"
      : message === "Original command grant did not persist" ? "command-grant-not-retained"
      : message === "Original permission did not automatically approve the scoped tool" ? "scoped-auto-approval-failed"
      : "details-withheld";
    process.stderr.write(`BOSAGENT_REAL_MODEL_SMOKE_FAILED stage=${stage} category=${category}\n`);
  } finally {
    clearTimeout(timer);
    // End this isolated renderer's subscriptions before its temporary data
    // root is removed, so late review refreshes cannot race test teardown.
    if (!window.isDestroyed()) window.destroy();
    await options.shutdown().catch(() => undefined);
    app.exit(passed ? 0 : 1);
  }
}
