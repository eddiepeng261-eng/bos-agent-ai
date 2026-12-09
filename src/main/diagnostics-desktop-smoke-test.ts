import assert from "node:assert/strict";
import { app, type BrowserWindow } from "electron";
import { createServer } from "node:http";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createOmpDataPaths } from "./omp/data-paths.js";
import { CustomOpenAiCompatibleStore } from "./omp/custom-openai-compatible-store.js";
import { createLocalCredentialStore } from "./local-credential-store.js";
import { OmpDesktopProjection } from "./omp/desktop-projection.js";
import { DiagnosticsReader } from "./diagnostics/reader.js";
import type { DiagnosticsService } from "./diagnostics/service.js";
import type { OmpDiagnosticsAdapter } from "./diagnostics/omp-adapter.js";
import type { OmpProcessObservation } from "./omp/process-manager.js";

import { desktopStartupProfile } from "./desktop-startup-profile.js";

// Explicit synthetic-only entry, not a production preference or IPC capability.
export const diagnosticsDesktopMode = desktopStartupProfile.diagnosticsDesktopMode;
export const diagnosticsDesktopRoot = desktopStartupProfile.diagnosticsDesktopRoot;
const startupAt = performance.now();
const loop = diagnosticsDesktopMode ? monitorEventLoopDelay({ resolution: 1 }) : undefined;
loop?.enable();
const observeMs: number[] = [];
export function observeDesktopDiagnostics(adapter: OmpDiagnosticsAdapter, observation: OmpProcessObservation) {
  const started = performance.now();
  adapter.observe(observation);
  observeMs.push(performance.now() - started);
}
let requestCount = 0;
let connection: Awaited<ReturnType<CustomOpenAiCompatibleStore["create"]>>;
let server: ReturnType<typeof createServer>;
const chunks = 128, sessions = 8, turns = 4;
const responseChunks = diagnosticsDesktopMode ? Array.from({ length: chunks }, (_, index) =>
  `SYNTHETIC-desktop-chunk-${index}: ${createHash("sha256").update(`synthetic-${index}`).digest("hex")}\n`) : [];
export async function prepareDiagnosticsDesktop() {
  assert.ok(diagnosticsDesktopRoot);
  server = createServer(async (request, response) => {
    try {
      const buffers: Buffer[] = [];
      for await (const buffer of request) buffers.push(Buffer.from(buffer));
      const body = JSON.parse(Buffer.concat(buffers).toString());
      assert.equal(body.model, "diagnostics-fixture");
      assert.equal(body.tools?.length ?? 0, 0);
      requestCount++;
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (let i = 0; i < chunks; i++) {
        if (response.destroyed) return;
        response.write(`data: ${JSON.stringify({ id: "synthetic", object: "chat.completion.chunk", created: 1, model: "diagnostics-fixture", choices: [{ index: 0, delta: { content: responseChunks[i] }, finish_reason: null }] })}\n\n`);
        await new Promise(resolve => setTimeout(resolve, 2));
      }
      response.end(`data: ${JSON.stringify({ id: "synthetic", object: "chat.completion.chunk", created: 1, model: "diagnostics-fixture", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    } catch { response.writeHead(500); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const paths = await createOmpDataPaths(diagnosticsDesktopRoot);
  const store = new CustomOpenAiCompatibleStore(paths); await store.initialize();
  connection = await store.create({ label: "Synthetic diagnostics gate", baseUrl: `http://127.0.0.1:${address.port}/v1`, api: "openai-completions", models: [{ id: "diagnostics-fixture", name: "Synthetic" }] });
  await createLocalCredentialStore(join(paths.hostRoot, "secrets-v1")).set(connection.credentialStoreKey, "SYNTHETIC-NOT-A-REAL-KEY");
  const projection = new OmpDesktopProjection(paths);
  await projection.workspace({ action: "setOnboarding", onboarding: { completed: true, step: "done" } });
  await projection.workspace({ action: "setLocale", locale: "en-US" });
  await projection.saveAuthCatalog(connection.providerId, connection.models, "diagnostics-fixture");
}
function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, p95: sorted[Math.floor(sorted.length * .95)] ?? 0, p99: sorted[Math.floor(sorted.length * .99)] ?? 0, max: sorted.at(-1) ?? 0 };
}
async function waitFor(window: BrowserWindow, expression: string) {
  await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{const deadline=Date.now()+60000;async function check(){try{if(await (${expression}))return resolve(true)}catch(e){return reject(e)}if(Date.now()>deadline)return reject(new Error('desktop diagnostics deadline: '+${JSON.stringify(expression)}));setTimeout(check,20)}check()})`);
}
export async function runDiagnosticsDesktop(window: BrowserWindow, options: { appBootId: string; shutdown: () => Promise<void>; service: () => DiagnosticsService | undefined; adapter: () => OmpDiagnosticsAdapter | undefined }) {
  assert.ok(diagnosticsDesktopRoot);
  assert.ok(loop);
  const root = diagnosticsDesktopRoot;
  let sampler: ReturnType<typeof setInterval> | undefined;
  try {
    window.show();
    await waitFor(window, "document.querySelector('[data-testid=workspace-mode-chat]')");
    await window.webContents.executeJavaScript("document.querySelector('[data-testid=workspace-mode-chat]').click()");
    await waitFor(window, "document.querySelector('[data-testid=chat-page]')");
    const startup = { durationMs: performance.now() - startupAt, loopP99Ms: loop.percentile(99) / 1e6 };
    loop.reset();
    const memory: { mainRss: number; processes: ReturnType<typeof app.getAppMetrics> }[] = [];
    let queueBytes = 0, queueEvents = 0;
    sampler = setInterval(() => {
      memory.push({ mainRss: process.memoryUsage().rss, processes: app.getAppMetrics() });
      const health = options.service()?.health;
      queueBytes = Math.max(queueBytes, health?.queueBytes ?? 0); queueEvents = Math.max(queueEvents, health?.queueEvents ?? 0);
    }, 100);
    const started = performance.now();
    const ids: string[] = [];
    for (let i = 0; i < sessions; i++) {
      const id = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'createChat'}).then(w=>w.current.summary.id)");
      ids.push(id);
    }
    for (let turn = 0; turn < turns; turn++) {
      await window.webContents.executeJavaScript(`Promise.all(${JSON.stringify(ids)}.map(sessionId=>window.bosagent.agent({action:'prompt',sessionId,text:${JSON.stringify(`SYNTHETIC-business-turn-${turn}`)}})))`);
      await waitFor(window, `window.bosagent.agent({action:'state'}).then(r=>${JSON.stringify(ids)}.every(id=>r.states[id]&&!r.states[id].busy))`);
      await window.webContents.executeJavaScript(`window.bosagent.agent({action:'state'}).then(r=>{for(const id of ${JSON.stringify(ids)}){const s=r.states[id];if(s.status==='failed'||s.error)throw new Error('synthetic business failed: '+s.error)}})`);
      if (turn === 0) {
        // Use the actual session control to leave the unsent Chat draft.
        // Subsequent rounds exercise one foreground stream and seven background sessions.
        await waitFor(window, `document.querySelector('[data-chat-session="${ids.at(-1)}"]')`);
        await window.webContents.executeJavaScript(`document.querySelector('[data-chat-session="${ids.at(-1)}"] > button:not([aria-haspopup="menu"])').click()`);
        await waitFor(window, "document.querySelector('[data-testid=chat-page]')?.textContent.includes('SYNTHETIC-desktop-chunk')");
      }
    }
    const workload = { durationMs: performance.now() - started, loopP99Ms: loop.percentile(99) / 1e6, loopMaxMs: loop.max / 1e6 };
    clearInterval(sampler); sampler = undefined;
    assert.equal(requestCount, sessions * turns);
    await waitFor(window, "document.querySelector('[data-testid=chat-page]')?.textContent.includes('SYNTHETIC-desktop-chunk')");
    const screenshot = (await window.webContents.capturePage()).toPNG();
    const evidence = process.env.BOSAGENT_DIAGNOSTICS_DESKTOP_EVIDENCE;
    if (evidence) await writeFile(`${evidence}.png`, screenshot);
    // Observe business persistence itself, without persisting native IDs or runtime paths in the report.
    await options.shutdown();
    const paths = await createOmpDataPaths(root);
    const assistantTexts: string[] = [];
    for (const id of ids) for (const file of await readdir(join(paths.sessionRoot, id))) {
      if (!file.endsWith(".jsonl")) continue;
      for (const line of (await readFile(join(paths.sessionRoot, id, file), "utf8")).split("\n").filter(Boolean)) {
        const entry = JSON.parse(line);
        if (entry.message) {
          for (const key of ["bosagentSource", "bosagentInputCause", "bosagentInputCauses", "bosagentCauseOverflow"])
            assert.equal(Object.hasOwn(entry.message, key), false);
          if (entry.message.role === "assistant") assistantTexts.push(entry.message.content.filter((part: { type: string }) => part.type === "text").map((part: { text: string }) => part.text).join(""));
        }
      }
    }
    assert.equal(assistantTexts.length, sessions * turns);
    assert.ok(assistantTexts.every(text => text === responseChunks.join("")));
    const service = options.service();
    let stored = 0;
    if (diagnosticsDesktopMode === "on") {
      assert.ok(service);
      const reader = new DiagnosticsReader(new DatabaseSync(join(root, "host", "diagnostics-v1", "diagnostics-v1.sqlite"), { readOnly: true }));
      try {
        let cursor: string | undefined;
        do { const page = reader.page({ filter: { appBootId: options.appBootId, authorizationRevision: 0 }, ...(cursor ? { cursor } : {}) }); stored += page.events.length; cursor = page.cursor; assert.equal(page.issues.length, 0); } while (cursor);
      } finally { reader.close(); }
      assert.equal(service.health.observed, service.health.written);
      assert.equal(service.health.dropped, 0);
      assert.equal(options.adapter()?.health.invalidFacts, 0);
    } else {
      assert.equal(service, undefined); assert.equal(options.adapter(), undefined); assert.equal(observeMs.length, 0);
      await assert.rejects(readdir(join(root, "host", "diagnostics-v1")), { code: "ENOENT" });
    }
    const report = { status: "passed", mode: diagnosticsDesktopMode, versions: { electron: process.versions.electron, omp: "18.4.3", bun: "1.4.2" },
      load: { sessions, turns, chunksPerResponse: chunks, chunkIntervalMs: 2, tools: 0, requests: requestCount }, startup, workload,
      observerMs: distribution(observeMs), queuePeak: { bytes: queueBytes, events: queueEvents }, memory,
      business: { assistantCount: assistantTexts.length, outputSha256: createHash("sha256").update(JSON.stringify(assistantTexts)).digest("hex"), nativeHistoryClean: true },
      diagnostics: { stored, health: service?.health, adapter: options.adapter()?.health },
      switchCoverage: "off removes ProcessManager diagnostics subscriber, adapter/scopes/hashes/safe fields, recorder/admission/clone, worker, SQLite/index/checkpoint and close. Mandatory native identity bridges and RPC source decoding remain common business correctness baseline; legacy logging unchanged.",
      limitations: ["Synthetic local Chat workload, no cloud or tool side effects in this desktop sample", "No export implementation, power-loss, cross-platform or complete storage selection acceptance", "Mandatory shared provenance transport cost is not measured by this A/B"] };
    console.log("BOSAGENT_DIAGNOSTICS_DESKTOP:" + JSON.stringify(report));
    if (evidence) await writeFile(evidence, JSON.stringify(report, null, 2) + "\n");
    await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
    loop.disable(); app.exit(0);
  } catch (error) {
    clearInterval(sampler);
    console.error("BOSAGENT_DIAGNOSTICS_DESKTOP_FAILED", error);
    const evidence = process.env.BOSAGENT_DIAGNOSTICS_DESKTOP_EVIDENCE;
    if (evidence) {
      const surface = await window.webContents.executeJavaScript(`Promise.all([window.bosagent.agent({action:'state'}),window.bosagent.workspace({action:'list'})]).then(([r,w])=>({url:location.href,body:document.body.innerText.slice(-6000),states:Object.values(r.states).map(s=>({status:s.status,busy:s.busy,text:s.text,error:s.error,parts:s.turnParts})),current:w.current}))`).catch(String);
      await writeFile(evidence, JSON.stringify({ status: "failed", mode: diagnosticsDesktopMode, error: String(error), requestCount, surface }, null, 2));
      await writeFile(`${evidence}.png`, (await window.webContents.capturePage()).toPNG());
    }
    await options.shutdown().catch(() => {});
    if (server) await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
    loop.disable(); app.exit(1);
  }
}
