import assert from 'node:assert/strict';
import { app } from 'electron';
import type { BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createOmpDataPaths } from './omp/data-paths.js';
import { setTimeout as delay } from 'node:timers/promises';
import { OmpDesktopProjection } from './omp/desktop-projection.js';
import { diagnosticsSessionReference } from './diagnostics/omp-adapter.js';
import { readZipArchive } from './diagnostics/evidence-zip.js';
import type { DiagnosticsService } from './diagnostics/service.js';
import type { DoctorWorkflowService } from './doctor/workflow-service.js';
import type { DoctorAgentService, ResolvedDoctorModel } from './doctor/agent-service.js';
import type { DoctorSnapshot, DoctorReadResult } from '../shared/doctor.js';
import type { DoctorWorkflowSnapshot, DoctorWorkflowReadResult } from '../shared/doctor-workflow.js';
import type { OmpModelSelection } from '../shared/omp-connections.js';

import { desktopStartupProfile } from './desktop-startup-profile.js';

// These seams are inert without the explicit Main-only smoke flag. Never expose them through IPC.
export const diagnosticsWorkflowSmokeMode = desktopStartupProfile.diagnosticsWorkflowSmokeMode;
export const diagnosticsWorkflowSmokeRoot = desktopStartupProfile.diagnosticsWorkflowSmokeRoot;
const selection: OmpModelSelection = { provider: 'openai', modelId: 'gpt-4o' }; // Built-in image capability metadata; upstream is strictly synthetic loopback.
const oauthSelection: OmpModelSelection = { provider: 'openai-codex', modelId: 'diagnostics-workflow-oauth-unsupported' };
export function diagnosticsWorkflowSmokeConfiguredProviders(): string[] {
  assert.equal(diagnosticsWorkflowSmokeMode, 'triage');
  return [selection.provider];
}
let provider: Server | undefined;
let endpoint: string | undefined;
let providerRequests = 0;
let providerMode: 'tools' | 'hold' | 'evidence' | 'image' = 'tools';
let approvedEvidenceId = '';
let saveCalls = 0;
let uploadCalls = 0;
export async function diagnosticsWorkflowSmokeUpload(path: string, note: string): Promise<string> {
  assert.equal(diagnosticsWorkflowSmokeMode, 'quick-upload');
  assert.equal(note, 'BosAgent diagnostic report');
  assert.ok(readZipArchive(await readFile(path)).some(entry => entry.path.startsWith('attachments/') && entry.data.equals(Buffer.from([1,2,3,4]))));
  uploadCalls++;
  return '{"code":0}';
}
let imagePaths: readonly string[] = [];
let sessions: readonly string[] = [];
let providerFailure: Error | undefined;
let heldRequests = 0;
let abortedRequests = 0;
let imageWire: { attachmentPath: string; eventId: string; request: number; sha256: string } | undefined;
const nativeHashes = new Map<string, string>();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6dxkAAAAASUVORK5CYII=', 'base64');
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
function evidenceDirectory(): string {
  const directory = process.env.BOSAGENT_DIAGNOSTICS_WORKFLOW_SMOKE_EVIDENCE;
  assert.ok(directory && isAbsolute(directory));
  return directory;
}
export const diagnosticsWorkflowSmokeDialogs = {
  async chooseSavePath(): Promise<string | null> {
    assert.ok(diagnosticsWorkflowSmokeMode, 'smoke dialog seam cannot run in production');
    saveCalls++;
    if (saveCalls === 1) return null;
    return join(evidenceDirectory(), saveCalls === 2 ? `${diagnosticsWorkflowSmokeMode}-evidence.zip` : `${diagnosticsWorkflowSmokeMode}-supplement-${saveCalls}.zip`);
  },
  async chooseFiles(): Promise<readonly string[]> {
    assert.ok(diagnosticsWorkflowSmokeMode, 'smoke dialog seam cannot run in production');
    return imagePaths;
  },
};
export function resolveDiagnosticsWorkflowSmokeModel(model: OmpModelSelection): ResolvedDoctorModel {
  assert.equal(diagnosticsWorkflowSmokeMode, 'triage');
  if (model.provider === oauthSelection.provider && model.modelId === oauthSelection.modelId) {
    return { recipient: 'synthetic OAuth unsupported', payer: 'Synthetic only', isOAuth: true };
  }
  assert.deepEqual(model, selection, 'smoke must never resolve another account/model');
  assert.ok(endpoint?.startsWith('http://127.0.0.1:'));
  return {
    isOAuth: false,
    target: { baseUrl: endpoint!, api: 'openai-completions' },
    environment: { OPENAI_API_KEY: 'SYNTHETIC-LOCAL-ONLY' },
    recipient: endpoint!, payer: 'Synthetic local provider; no paid account',
  };
}
export function diagnosticsWorkflowSmokeCredential(model: OmpModelSelection): string {
  resolveDiagnosticsWorkflowSmokeModel(model);
  return 'SYNTHETIC-LOCAL-ONLY';
}
export function diagnosticsWorkflowSmokeTarget(model: OmpModelSelection): { baseUrl: string; api: string } {
  const resolved = resolveDiagnosticsWorkflowSmokeModel(model);
  assert.equal(resolved.isOAuth, false);
  if (resolved.isOAuth) throw new Error('OAuth smoke selection has no gateway target');
  return resolved.target;
}
async function startProvider(): Promise<void> {
  provider = createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'POST'); assert.match(request.url ?? '', /\/chat\/completions$/);
      assert.equal(request.socket.remoteAddress, '127.0.0.1');
      assert.equal(request.headers.authorization, 'Bearer SYNTHETIC-LOCAL-ONLY', 'only Main may supply the synthetic upstream credential');
      const chunks: Buffer[] = []; let bytes = 0;
      for await (const chunk of request) { bytes += chunk.length; assert.ok(bytes <= 1024 * 1024); chunks.push(Buffer.from(chunk)); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; messages: { role: string; content?: unknown; name?: string; tool_calls?: { function: { name: string } }[] }[]; tools?: { function: { name: string; parameters?: { type?: string; properties?: Record<string, { type?: string }>; required?: string[]; additionalProperties?: boolean } } }[]; stream?: boolean };
      assert.equal(body.model, selection.modelId); providerRequests++;
      if (providerMode === 'hold') {
        heldRequests++;
        response.once('close', () => { abortedRequests++; });
        return;
      }
      const names = body.tools?.map(tool => tool.function.name) ?? [];
      const allowedTools = ['doctor_get_evidence_summary', 'doctor_query_evidence_events', 'doctor_get_evidence_coverage', 'doctor_get_evidence_snapshot', 'doctor_get_evidence_detail', 'doctor_submit_triage_report'];
      assert.deepEqual([...names].sort(), [...allowedTools].sort(), 'Doctor must expose only the six real restricted tools');
      const fields: Record<string, string[]> = {
        doctor_get_evidence_summary: ['evidenceId'], doctor_query_evidence_events: ['evidenceId', 'name', 'cursor', 'limit'],
        doctor_get_evidence_coverage: ['evidenceId'], doctor_get_evidence_snapshot: ['evidenceId', 'name'],
        doctor_get_evidence_detail: ['evidenceId', 'id'],
        doctor_submit_triage_report: ['evidenceId', 'summary', 'evidenceRefs', 'hypotheses', 'excluded', 'gaps', 'nextSteps', 'evidenceRequest'],
      };
      for (const tool of body.tools ?? []) {
        const parameters = tool.function.parameters;
        assert.ok(parameters);
        assert.equal(parameters.type, 'object', `tool ${tool.function.name} must carry its real JSON Schema`);
        assert.equal(parameters.additionalProperties, false);
        assert.deepEqual(Object.keys(parameters.properties ?? {}).sort(), [...fields[tool.function.name]].sort());
        assert.equal(parameters.properties?.evidenceId.type, 'string');
        assert.ok(parameters.required?.includes('evidenceId'));
      }
      let queriedEventRef: string | undefined, snapshotName: string | undefined, attachmentPath: string | undefined;
      for (const message of body.messages) if (message.role === 'tool') {
        const texts = typeof message.content === 'string' ? [message.content]
          : Array.isArray(message.content) ? message.content.filter(part => part.type === 'text').map(part => part.text) : [];
        for (const text of texts) {
          let data;
          try { data = JSON.parse(text); } catch { continue; /* Non-JSON failures remain explicit tool data. */ }
          if (Array.isArray(data.events)) queriedEventRef = data.events.find((event: { eventId?: unknown }) => typeof event.eventId === 'string')?.eventId;
          const path = data.manifest?.files?.find((file: { path: string }) => file.path.startsWith('snapshots/'))?.path;
          if (path) snapshotName = path.slice('snapshots/'.length, -'.json'.length);
          if (providerMode === 'image' && data.manifest) {
            assert.equal(data.manifest.evidenceId, approvedEvidenceId);
            assert.equal(data.manifest.grants.includesAttachments, true);
            assert.equal(data.manifest.grants.includesNote, false);
            assert.equal(data.manifest.grants.includesDetails, false);
            assert.equal(data.manifest.grants.includesTriage, false);
            const attachments = data.manifest.files.filter((file: { path: string }) => file.path.startsWith('attachments/'));
            assert.equal(attachments.length, 1);
            attachmentPath = attachments[0].path;
            assert.equal(attachments[0].sha256, hash(png));
          }
        }
      }
      const previous = body.messages.flatMap(message => message.tool_calls?.map(call => call.function.name) ?? []);
      if (providerMode === 'image') {
        const wireText = JSON.stringify(body.messages);
        for (const forbidden of ['SYNTHETIC workflow A', 'SYNTHETIC-A-USER-APPROVED', 'SYNTHETIC-B-NOT-APPROVED', 'SYNTHETIC-OUTSIDE-TIME', 'SYNTHETIC-ASSISTANT-NOT-APPROVED', 'SYNTHETIC-TOOL-NOT-APPROVED'])
          assert.ok(!wireText.includes(forbidden), `unapproved text reached image provider: ${forbidden}`);
        for (const message of body.messages) if (Array.isArray(message.content)) for (const part of message.content) {
          if (part.type !== 'image_url') continue;
          assert.ok(previous.includes('doctor_get_evidence_detail'), 'image must arrive after the real detail tool call');
          assert.ok(attachmentPath && queriedEventRef, 'image must be linked to real manifest inventory and queried event');
          const url = part.image_url?.url;
          assert.equal(typeof url, 'string');
          assert.ok(url.startsWith('data:image/png;base64,'), 'OpenAI wire must carry a native image_url, not base64 text');
          const received = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64');
          assert.deepEqual(received, png, 'provider image bytes must equal the actively selected synthetic PNG');
          imageWire = { attachmentPath, eventId: queriedEventRef, request: providerRequests, sha256: hash(received) };
        }
      }
      const name = ['doctor_get_evidence_summary', 'doctor_query_evidence_events', 'doctor_get_evidence_coverage', 'doctor_get_evidence_snapshot', 'doctor_get_evidence_detail', 'doctor_submit_triage_report'].find(tool => !previous.includes(tool)) ?? null;
      if (name === 'doctor_get_evidence_detail' && providerMode === 'image') assert.ok(attachmentPath, 'detail id must come from the real summary manifest');
      if (name === 'doctor_submit_triage_report') {
        assert.ok(queriedEventRef, 'report must cite an event actually returned through the native tool wire');
        if (providerMode === 'image') assert.ok(imageWire, 'cannot report image inspection without a native image on the next provider request');
      }
      const args = name === 'doctor_submit_triage_report' ? { evidenceId: approvedEvidenceId, summary: 'Synthetic evidence read through actual Doctor tools; root cause remains unknown.', evidenceRefs: [approvedEvidenceId, 'manifest.json', 'case.json', queriedEventRef, ...(providerMode === 'image' ? [attachmentPath] : [])], hypotheses: ['Synthetic input observation is present; it does not establish a business failure.'], excluded: [], gaps: ['No real user workload or paid model was used.'], nextSteps: ['Independent maintainer must reproduce before closing.'], evidenceRequest: providerMode === 'evidence' ? { reason: 'Distinguish the user-reported expectation from unobserved UI behavior.', requestedScope: 'Only the explicitly captured case', requestedCategories: ['user_statement'] } : null }
        : name === 'doctor_get_evidence_snapshot' ? { evidenceId: approvedEvidenceId, ...(snapshotName ? { name: snapshotName } : {}) }
        : name === 'doctor_get_evidence_detail' ? { evidenceId: approvedEvidenceId, id: providerMode === 'image' ? attachmentPath : 'details/native-content.txt' }
        : { evidenceId: approvedEvidenceId };
      const delta = name ? { role: 'assistant', tool_calls: [{ index: 0, id: `synthetic-${previous.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } : { role: 'assistant', content: 'Synthetic triage finished.' };
      if (body.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(`data: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', created: 1, model: selection.modelId, choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', created: 1, model: selection.modelId, choices: [{ index: 0, delta: {}, finish_reason: name ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\ndata: [DONE]\n\n`);
      } else {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ id: 'synthetic', object: 'chat.completion', created: 1, model: selection.modelId, choices: [{ index: 0, message: delta, finish_reason: name ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
      }
    } catch (error) {
      providerFailure = error instanceof Error ? error : new Error(String(error));
      response.writeHead(500); response.end('Synthetic provider contract assertion failed');
    }
  });
  const listening = Promise.withResolvers<void>();
  provider.once('error', listening.reject);
  provider.listen(0, '127.0.0.1', listening.resolve);
  await listening.promise;
  const address = provider.address(); assert.ok(address && typeof address === 'object');
  endpoint = `http://127.0.0.1:${address.port}/v1`;
}
export async function setupDiagnosticsWorkflowSmoke(): Promise<void> {
  assert.ok(diagnosticsWorkflowSmokeRoot);
  const paths = await createOmpDataPaths(diagnosticsWorkflowSmokeRoot);
  const projection = new OmpDesktopProjection(paths);
  if (diagnosticsWorkflowSmokeMode !== 'restart') {
    await projection.workspace({ action: 'setOnboarding', onboarding: { completed: diagnosticsWorkflowSmokeMode !== 'onboarding', step: diagnosticsWorkflowSmokeMode === 'onboarding' ? 'welcome' : 'done' } });
    await projection.workspace({ action: 'setLocale', locale: 'en-US' });
    await projection.workspace({ action: 'setTheme', theme: 'light' });
  }
  if (diagnosticsWorkflowSmokeMode === 'triage') {
    await startProvider();
    await projection.saveAuthCatalog(selection.provider, [{ id: selection.modelId, name: 'Synthetic loopback only' }], selection.modelId);
  }
  const image = join(diagnosticsWorkflowSmokeRoot, '..', 'actively-selected-synthetic.png');
  await writeFile(image, png); imagePaths = [image];
  const nativeRoot = paths.sessionRoot;
  async function scan(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await scan(path);
      else if (entry.isFile()) nativeHashes.set(path, hash(await readFile(path)));
    }
  }
  await scan(nativeRoot);
}
async function waitFor(window: BrowserWindow, expression: string, timeout = 30_000): Promise<void> {
  await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{const end=Date.now()+${timeout};async function check(){try{if(await (${expression}))return resolve(true)}catch(e){return reject(e)}if(Date.now()>end)return reject(new Error('Workflow gate timeout: '+${JSON.stringify(expression)}));setTimeout(check,30)}check()})`);
}
async function click(window: BrowserWindow, id: string): Promise<void> {
  await waitFor(window, `(()=>{const e=document.querySelector('[data-testid="${id}"]');return e&&!e.disabled})()`);
  await window.webContents.executeJavaScript(`(()=>{const e=document.querySelector('[data-testid="${id}"]');e.scrollIntoView({block:'center'});e.focus();e.click()})()`);
}
async function doctor(window: BrowserWindow): Promise<DoctorSnapshot> {
  const result: DoctorReadResult = await window.webContents.executeJavaScript("window.bosagent.doctorRead({action:'snapshot'})");
  assert.equal(result.type, 'snapshot'); if (result.type !== 'snapshot') throw new Error('doctor unavailable'); return result.snapshot;
}
async function workflow(window: BrowserWindow): Promise<DoctorWorkflowSnapshot> {
  const result: DoctorWorkflowReadResult = await window.webContents.executeJavaScript("window.bosagent.doctorWorkflowRead({action:'snapshot'})");
  assert.equal(result.type, 'snapshot'); if (result.type !== 'snapshot') throw new Error('workflow unavailable'); return result.snapshot;
}
async function screenshot(window: BrowserWindow, name: string): Promise<object> {
  await window.webContents.executeJavaScript('document.fonts.ready');
  await delay(300);
  const geometry = await window.webContents.executeJavaScript(`(()=>{const e=document.querySelector('[data-testid=doctor-dialog]');if(!e)throw new Error('no Doctor surface');const r=e.getBoundingClientRect();return {width:r.width,height:r.height,viewportWidth:innerWidth,viewportHeight:innerHeight,horizontalOverflow:e.scrollWidth>e.clientWidth}})()`);
  assert.ok(geometry.width <= geometry.viewportWidth && geometry.height <= geometry.viewportHeight); assert.equal(geometry.horizontalOverflow, false);
  await writeFile(join(evidenceDirectory(), `${name}.png`), (await window.webContents.capturePage()).toPNG());
  return { name, ...geometry };
}
async function assertNativeUnchanged(): Promise<void> {
  for (const [path, before] of nativeHashes) assert.equal(hash(await readFile(path)), before, 'native history bytes changed');
  async function scan(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await scan(path);
      else assert.ok(!/^trace(?:[.-]|$)|^bosagent\.log$|^event-log/i.test(entry.name), `unexpected legacy trace: ${entry.name}`);
    }
  }
  await scan(diagnosticsWorkflowSmokeRoot!);
}
export interface DiagnosticsWorkflowSmokeOptions {
  getDiagnostics: () => Promise<DiagnosticsService>;
  getWorkflow: () => Promise<DoctorWorkflowService>;
  getAgent: () => Promise<DoctorAgentService>;
  shutdown: () => Promise<void>;
  businessHostStarted: () => boolean;
}
export async function runDiagnosticsWorkflowSmoke(window: BrowserWindow, options: DiagnosticsWorkflowSmokeOptions): Promise<void> {
  if (process.env.BOSAGENT_DIAGNOSTICS_WORKFLOW_UI_HOLD === '1') {
    window.show(); window.webContents.focus();
    await writeFile(join(evidenceDirectory(), 'ui-hold-ready.json'), JSON.stringify({ pid: process.pid, mode: diagnosticsWorkflowSmokeMode }) + '\n');
    return;
  }
  const report: { status: string; mode: string | undefined; checks: string[]; geometry: object[]; limitations: string[]; [key: string]: unknown } = { status: 'failed', mode: diagnosticsWorkflowSmokeMode, checks: [], geometry: [], limitations: ['未实际操作系统文件对话框：仅显式 smoke flag 注入保存/取消和图片选择路径。', 'Synthetic loopback provider only; no real user data, cloud model, upload or paid account.', 'Screenshots require independent visual review; geometry checks are not visual acceptance.'] };
  try {
    window.show(); window.webContents.focus();
    const surfaceTestId = diagnosticsWorkflowSmokeMode === 'onboarding' ? 'first-launch-welcome' : 'workspace-root';
    await waitFor(window, `document.querySelector('[data-testid="${surfaceTestId}"]')`);
    window.webContents.sendInputEvent({
      type: "keyDown",
      keyCode: "D",
      modifiers: [process.platform === "darwin" ? "meta" : "control", "shift"],
    });
    await waitFor(window, "document.querySelector('[data-testid=doctor-dialog]')");
    if (diagnosticsWorkflowSmokeMode === 'quick-save' || diagnosticsWorkflowSmokeMode === 'onboarding') {
      await waitFor(window, "document.querySelector('[data-testid=doctor-save-local]:not(:disabled)')");
      await window.webContents.executeJavaScript(`(()=>{const e=document.querySelector('.doctor-form');const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array([1,2,3,4])],'sample.bin',{type:'application/octet-stream'}));e.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}))})()`);
      await waitFor(window, "document.querySelector('.doctor-draft-file-name')?.textContent === 'sample.bin'");
      await click(window, 'doctor-save-local');
      await waitFor(window, "document.querySelector('[data-testid=doctor-save-cancelled]')");
      const cancelled = await doctor(window);
      assert.equal(cancelled.cases.length, 1);
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('.doctor-draft-file-name')?.textContent"), 'sample.bin');
      assert.equal((await workflow(window)).savedPath, null);
      await click(window, 'doctor-save-local');
      await waitFor(window, "document.querySelector('[data-testid=doctor-export-saved]')");
      const saved = await workflow(window);
      assert.equal(saved.status, 'saved');
      const { cases } = await doctor(window);
      assert.equal(cases.length, 1);
      if (diagnosticsWorkflowSmokeMode === 'onboarding') assert.equal(cases[0]?.target.kind, 'application');
      assert.ok(saved.savedPath);
      assert.ok(readZipArchive(await readFile(saved.savedPath)).some(entry => entry.path.startsWith('attachments/') && entry.data.equals(Buffer.from([1,2,3,4]))));
      report.savedPath = saved.savedPath;
      report.checks.push('quick-save-empty-note-attachment-cancel-retry-local-zip');
    } else if (diagnosticsWorkflowSmokeMode === 'quick-upload') {
      await waitFor(window, "document.querySelector('[data-testid=doctor-capture]:not(:disabled)')");
      await window.webContents.executeJavaScript(`(()=>{const e=document.querySelector('.doctor-form');const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array([1,2,3,4])],'sample.bin',{type:'application/octet-stream'}));e.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}))})()`);
      await waitFor(window, "document.querySelector('.doctor-draft-file-name')?.textContent === 'sample.bin'");
      await click(window, 'doctor-capture');
      await waitFor(window, `!document.querySelector('[data-testid=doctor-dialog]') &&
        Array.from(document.querySelectorAll('[data-slot=toast-title]')).some(title => title.textContent === 'Report uploaded')`);
      assert.equal((await workflow(window)).status, 'uploaded');
      assert.equal(uploadCalls, 1);
      assert.equal(saveCalls, 0);
      report.checks.push('quick-upload-empty-note-attachment-sdk-success');
    } else if (diagnosticsWorkflowSmokeMode === 'restart') {
      const current = await doctor(window);
      assert.ok(current.cases.some(item => item.note === 'SYNTHETIC workflow A: expected navigation to preserve scope.'));
      await click(window, 'doctor-export'); await click(window, 'doctor-prepare-export');
      await waitFor(window, "window.bosagent.doctorWorkflowRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&r.snapshot.status==='preview')");
      report.checks.push('real-electron-restart-restores-saved-case-and-can-prepare-again');
    } else {
      // Creating empty synthetic sessions is a host projection command, not a business OMP launch.
      const a: string = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'createChat'}).then(r=>r.createdSessionId)");
      const b: string = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'createChat'}).then(r=>r.createdSessionId)");
      sessions = [a, b];
      const service = await options.getDiagnostics(); await service.ready();
      const scopeA = service.recorder.bind({ sessionId: diagnosticsSessionReference(a) });
      const scopeB = service.recorder.bind({ sessionId: diagnosticsSessionReference(b) });
      for (let index = 0; index < 130; index++) {
        const fields = { source: { version: 1 as const, trigger: 'rpc' as const, executionId: 'synthetic-execution', rpcId: 'synthetic-rpc' }, inputCause: { trigger: 'rpc' as const, rpcId: 'synthetic-rpc' }, messageId: `synthetic-${index}` };
        assert.equal(scopeA.emit('input.consumed', fields).status, 'admitted');
        assert.equal(scopeB.emit('input.consumed', fields).status, 'admitted');
      }
      assert.equal(await service.recorder.drain(), true);
      // Choose A explicitly in the real React control even though navigation currently points to B.
      await click(window, 'doctor-target');
      await waitFor(window, `document.querySelector('[role=option][data-key="${a}"]')`);
      await window.webContents.executeJavaScript(`document.querySelector('[role=option][data-key="${a}"]').click()`);
      await waitFor(window, "document.querySelector('[data-testid=doctor-note]')");
      await window.webContents.executeJavaScript(`(()=>{const e=document.querySelector('[data-testid=doctor-note]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'SYNTHETIC workflow A: expected navigation to preserve scope.');e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
      await click(window, 'doctor-capture');
      await waitFor(window, "window.bosagent.doctorRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&!r.snapshot.capturing&&r.snapshot.cases.length>0)");
      const captured = (await doctor(window)).cases[0]!;
      if (sessions[0]) {
        assert.equal(captured.target.kind, 'session');
        if (captured.target.kind === 'session') assert.equal(captured.target.sessionId, sessions[0]);
        const service = await options.getDiagnostics();
        const later = service.recorder.bind({ sessionId: diagnosticsSessionReference(sessions[0]) });
        assert.equal(later.emit('input.consumed', { source: { version: 1, trigger: 'rpc', executionId: 'later-execution', rpcId: 'later-rpc' }, inputCause: { trigger: 'rpc', rpcId: 'later-rpc' }, messageId: 'after-capture-watermark' }).status, 'admitted');
        assert.equal(await service.recorder.drain(), true);
        await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'open',sessionId:${JSON.stringify(sessions[1])}})`);
        await window.webContents.executeJavaScript("window.location.hash='/settings/runtime'");
        assert.equal((await doctor(window)).cases[0]!.evidence.watermark, captured.evidence.watermark);
        const events: DoctorReadResult = await window.webContents.executeJavaScript(`window.bosagent.doctorRead({action:'events',caseId:${JSON.stringify(captured.id)}})`);
        assert.equal(events.type, 'events');
        if (events.type === 'events') {
          assert.ok(events.page.events.length > 0);
          assert.ok(events.page.events.every(event => event.scope.sessionId === captured.evidence.sessionRef && event.eventSeq <= captured.evidence.watermark!));
          assert.ok(events.page.cursor, 'fixture must exercise real pagination');
        }
        report.checks.push('A-B-explicit-scope-navigation-and-continuing-writer-respect-frozen-watermark');
      } else assert.equal(captured.target.kind, 'application');
      await click(window, 'doctor-export');
      await click(window, 'doctor-prepare-export');
      await waitFor(window, "window.bosagent.doctorWorkflowRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&r.snapshot.status==='preview')");
      const beforeSave = await workflow(window); assert.ok(beforeSave.preview);
      assert.equal(beforeSave.preview.includeNote, false); assert.equal(beforeSave.preview.includeTriage, false); assert.equal(beforeSave.preview.detailGrant, null); assert.deepEqual(beforeSave.preview.attachments, []);
      assert.ok(beforeSave.preview.issues.length > 0, 'synthetic incomplete evidence must stay partial');
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-save-export]').disabled"), true);
      await window.webContents.executeJavaScript("[...document.querySelectorAll('[data-testid=doctor-export-pane] input[type=checkbox]')].at(-1).click()");
      await click(window, 'doctor-save-export');
      await waitFor(window, "window.bosagent.doctorWorkflowRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&r.snapshot.status!=='saving')");
      assert.equal((await workflow(window)).savedPath, null); assert.equal(saveCalls, 1);
      assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('[data-testid=doctor-export-saved]'))"), false);
      await click(window, 'doctor-save-export');
      await waitFor(window, "window.bosagent.doctorWorkflowRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&r.snapshot.status==='saved')");
      const saved = await workflow(window); assert.equal(saved.savedPath, await realpath(join(evidenceDirectory(), `${diagnosticsWorkflowSmokeMode}-evidence.zip`)));
      await waitFor(window, `document.querySelector('[data-testid=doctor-export-saved]')?.textContent.includes(${JSON.stringify(saved.savedPath)})`);
      report.preview = saved.preview; report.savedPath = saved.savedPath;
      report.checks.push('actual-React-prepare-partial-confirm-cancel-not-saved-real-ZIP-and-exact-UI-path');
      if (diagnosticsWorkflowSmokeMode === 'triage') await runTriage(window, options, saved, report);
      if (diagnosticsWorkflowSmokeMode === 'bundle') {
        window.setSize(760, 560);
        for (const locale of ['zh-CN', 'en-US', 'ja-JP']) for (const theme of ['light', 'dark']) {
          await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'setLocale',locale:${JSON.stringify(locale)}})`);
          await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'setTheme',theme:${JSON.stringify(theme)}})`);
          await waitFor(window, `document.documentElement.classList.contains('dark')===${theme === 'dark'}`);
          report.geometry.push(await screenshot(window, `workflow-${locale}-${theme}-760x560`));
        }
      }
      // Revoking the prepared scope must make its old preview and approved path unusable.
      const owner = await options.getWorkflow(); const old = owner.getSnapshot().preview!;
      await owner.execute({ action: 'cancel', expectedRevision: owner.getSnapshot().revision });
      assert.deepEqual(await owner.read({ action: 'preview', previewId: old.previewId, authorizationRevision: old.authorizationRevision }), { type: 'unavailable', code: 'expired' });
      await assert.rejects(owner.getApprovedEvidence(old.previewId, old.authorizationRevision));
      report.checks.push('revoke-expires-preview-and-approved-agent-input-without-removing-user-ZIP');
      if (diagnosticsWorkflowSmokeMode === 'bundle') await exerciseMaterials(window, owner, captured.id, report);
    }
    assert.equal(providerFailure, undefined, 'synthetic provider contract must not fail silently');
    assert.equal(options.businessHostStarted(), false, 'diagnostics must not launch the business host');
    await assertNativeUnchanged(); report.checks.push('native-history-byte-preservation-no-legacy-trace-no-business-host');
    await options.shutdown(); report.status = 'passed';
  } catch (error) {
    report.error = error instanceof Error ? { message: error.message, stack: error.stack } : String(error);
    await writeFile(join(evidenceDirectory(), `${diagnosticsWorkflowSmokeMode}-failure.png`), (await window.webContents.capturePage()).toPNG()).catch(() => {});
    await options.shutdown().catch(() => {});
  } finally {
    provider?.closeAllConnections();
    if (provider) {
      const closed = Promise.withResolvers<void>();
      provider.close(() => closed.resolve());
      await closed.promise;
    }
    await mkdir(evidenceDirectory(), { recursive: true });
    await writeFile(join(evidenceDirectory(), `${diagnosticsWorkflowSmokeMode}.json`), JSON.stringify(report, null, 2) + '\n');
    app.exit(report.status === 'passed' ? 0 : 1);
  }
}
async function exerciseMaterials(window: BrowserWindow, owner: DoctorWorkflowService, caseId: string, report: { checks: string[]; [key: string]: unknown }): Promise<void> {
  // Drive the visible selection, preview and removal controls, not an injected attachment fact.
  await waitFor(window, "document.querySelector('[data-testid=doctor-prepare-export]')");
  await window.webContents.executeJavaScript(`(()=>{const e=document.querySelector('[data-testid=doctor-export-pane] details');e.open=true;e.querySelector('button').click()})()`);
  await waitFor(window, "window.bosagent.doctorWorkflowRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&r.snapshot.attachments.length===1)");
  await window.webContents.executeJavaScript(`document.querySelector('[data-testid=doctor-export-pane] .doctor-material-row button').click()`);
  await waitFor(window, "document.querySelector('.doctor-image-preview')?.naturalWidth===1");
  await window.webContents.executeJavaScript(`document.querySelectorAll('[data-testid=doctor-export-pane] .doctor-material-row button')[1].click()`);
  await waitFor(window, "window.bosagent.doctorWorkflowRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&r.snapshot.attachments.length===0)");
  for (let index = 0; index < 8; index++) await owner.execute({ action: 'addAttachment', name: 'attachment.png', expectedRevision: owner.getSnapshot().revision, caseId, bytes: png });
  await assert.rejects(owner.execute({ action: 'addAttachment', name: 'attachment.png', expectedRevision: owner.getSnapshot().revision, caseId, bytes: png }));
  await assert.rejects(owner.execute({ action: 'addAttachment', name: 'attachment.png', expectedRevision: owner.getSnapshot().revision, caseId, bytes: Buffer.alloc(20 * 1024 * 1024 + 1) }));
  assert.equal(owner.getSnapshot().attachments.length, 8);
  await owner.execute({ action: 'cancel', expectedRevision: owner.getSnapshot().revision });
  const paddedImage = Buffer.alloc(20 * 1024 * 1024);
  png.copy(paddedImage);
  for (let index = 0; index < 5; index++) await owner.execute({ action: 'addAttachment', name: 'attachment.png', expectedRevision: owner.getSnapshot().revision, caseId, bytes: paddedImage });
  await assert.rejects(owner.execute({ action: 'addAttachment', name: 'attachment.png', expectedRevision: owner.getSnapshot().revision, caseId, bytes: png }));
  assert.equal(owner.getSnapshot().attachments.length, 5, 'aggregate image byte budget must reject atomically');
  await owner.execute({ action: 'cancel', expectedRevision: owner.getSnapshot().revision });
  await owner.execute({ action: 'chooseAttachments', expectedRevision: owner.getSnapshot().revision, caseId });
  const now = Date.now();
  for (const [index, sessionId] of sessions.entries()) {
    const directory = join(diagnosticsWorkflowSmokeRoot!, 'runtime', 'sessions', sessionId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const entries = [
      { type: 'session', version: 3, id: `synthetic-native-${index}`, timestamp: new Date(now - 60_000).toISOString(), cwd: diagnosticsWorkflowSmokeRoot },
      { type: 'message', id: 'older', timestamp: new Date(now - 50_000).toISOString(), message: { role: 'user', content: 'SYNTHETIC-OUTSIDE-TIME' } },
      { type: 'message', id: 'selected', timestamp: new Date(now).toISOString(), message: { role: 'user', content: index === 0 ? 'SYNTHETIC-A-USER-APPROVED' : 'SYNTHETIC-B-NOT-APPROVED' } },
      { type: 'message', id: 'assistant', timestamp: new Date(now).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'SYNTHETIC-ASSISTANT-NOT-APPROVED' }, { type: 'toolCall', id: 'synthetic-call', name: 'read', arguments: { text: 'SYNTHETIC-TOOL-NOT-APPROVED' } }] } },
    ];
    const path = join(directory, 'synthetic-controlled-history.jsonl');
    const bytes = Buffer.from(entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    await writeFile(path, bytes, { mode: 0o600 }); nativeHashes.set(path, hash(bytes));
  }
  const granted = await owner.execute({ action: 'prepare', expectedRevision: owner.getSnapshot().revision, caseId, includeNote: true, includeTriage: false, attachmentIds: owner.getSnapshot().attachments.map(image => image.id), detailGrant: { sessionIds: [sessions[0]!], from: now - 1000, to: now + 1000, categories: ['user_messages'] } });
  assert.ok(granted.preview);
  const detail = await owner.read({ action: 'preview', previewId: granted.preview.previewId, authorizationRevision: granted.preview.authorizationRevision });
  assert.equal(detail.type, 'preview');
  if (detail.type !== 'preview') throw new Error('authorized preview unavailable');
  assert.ok(detail.note?.includes('SYNTHETIC workflow A'));
  assert.ok(detail.details?.includes('SYNTHETIC-A-USER-APPROVED'));
  for (const forbidden of ['SYNTHETIC-B-NOT-APPROVED', 'SYNTHETIC-OUTSIDE-TIME', 'SYNTHETIC-ASSISTANT-NOT-APPROVED', 'SYNTHETIC-TOOL-NOT-APPROVED']) assert.ok(!detail.details?.includes(forbidden), forbidden);
  const supplement = await owner.execute({ action: 'save', expectedRevision: owner.getSnapshot().revision, previewId: granted.preview.previewId, acceptPartial: true });
  assert.ok(supplement.savedPath);
  report.supplement = { preview: supplement.preview, savedPath: supplement.savedPath };
  const old = granted.preview;
  const changed = await owner.execute({ action: 'prepare', expectedRevision: owner.getSnapshot().revision, caseId, includeNote: false, includeTriage: false, attachmentIds: [], detailGrant: null });
  assert.ok(changed.preview); assert.notEqual(changed.preview.evidenceId, old.evidenceId);
  assert.notEqual(changed.preview.authorizationRevision, old.authorizationRevision);
  assert.deepEqual(await owner.read({ action: 'preview', previewId: old.previewId, authorizationRevision: old.authorizationRevision }), { type: 'unavailable', code: 'expired' });
  const safe = await owner.read({ action: 'preview', previewId: changed.preview.previewId, authorizationRevision: changed.preview.authorizationRevision });
  assert.equal(safe.type, 'preview'); if (safe.type === 'preview') { assert.equal(safe.note, null); assert.equal(safe.details, null); }
  await owner.execute({ action: 'cancel', expectedRevision: owner.getSnapshot().revision });
  report.checks.push('explicit-image-selection-preview-remove-count-byte-budgets-scoped-session-time-category-detail-and-authorization-snapshot-change');
}
async function runTriage(window: BrowserWindow, options: DiagnosticsWorkflowSmokeOptions, snapshot: DoctorWorkflowSnapshot, report: { checks: string[]; [key: string]: unknown }): Promise<void> {
  const agent = await options.getAgent(); await agent.ready();
  const preview = snapshot.preview!;
  approvedEvidenceId = preview.evidenceId;
  const approved = await (await options.getWorkflow()).getApprovedEvidence(preview.previewId, preview.authorizationRevision);
  const prepare = async (customBudget = { maxRequests: 8, maxInputBytes: 2 * 1024 * 1024, deadlineMs: 90_000 }) => {
    const current = agent.getProjection();
    const result = await window.webContents.executeJavaScript(`window.bosagent.doctorAgentCommand(${JSON.stringify({ action: 'prepare', expectedTaskId: current.taskId, expectedGeneration: current.generation, previewId: preview.previewId, authorizationRevision: preview.authorizationRevision, modelSelection: selection, payer: 'approved_team', budget: customBudget })})`);
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  const start = async (consentConfirmed: boolean) => {
    const p = agent.getProjection();
    if (!consentConfirmed) return agent.startTriage({ taskId: p.taskId!, generation: p.generation, evidencePath: approved.path, consentConfirmed });
    const result = await window.webContents.executeJavaScript(`window.bosagent.doctorAgentCommand(${JSON.stringify({ action: 'start', taskId: p.taskId, generation: p.generation, previewId: preview.previewId, authorizationRevision: preview.authorizationRevision, consentConfirmed: true })})`);
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  const settled = async () => {
    const end = Date.now() + 100_000;
    while (agent.getProjection().status === 'running' && Date.now() < end) await delay(30);
    assert.notEqual(agent.getProjection().status, 'running', 'actual Doctor task did not settle');
    return agent.getProjection();
  };
  await prepare(); assert.equal(providerRequests, 0);
  await assert.rejects(start(false)); assert.equal(providerRequests, 0);
  await start(true);
  let result = await settled();
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.ok(result.triageReport); assert.ok(providerRequests >= 3, 'actual OMP must query tools before report');
  assert.deepEqual(result.triageReport.evidenceRefs.slice(0, 3), [preview.evidenceId, 'manifest.json', 'case.json']);
  assert.ok(result.triageReport.evidenceRefs[3]?.includes(':'), 'a real eventId must survive report validation and persistence');
  assert.ok(result.triageReport.usage.requestsMade >= 3);
  assert.ok(result.triageReport.operationLog?.records.some(operation => operation.toolName === 'doctor_get_evidence_summary' && operation.phase === 'completed'), 'actual evidence tool operation must be recorded');
  assert.ok(result.triageReport.operationLog?.records.some(operation => operation.toolName === 'doctor_query_evidence_events' && operation.phase === 'completed'), 'actual event tool operation must be recorded');
  report.triage = result;
  assert.ok(result.triageReport.operationLog?.records.some(operation => operation.toolName === 'doctor_get_evidence_coverage' && operation.phase === 'completed'));
  providerMode = 'evidence';
  await prepare(); await start(true); result = await settled();
  assert.equal(result.status, 'awaiting_evidence');
  assert.ok(result.triageReport?.evidenceRequest);
  assert.deepEqual(result.triageReport.evidenceRequest.requestedCategories, ['user_statement']);
  report.evidenceRequest = result;
  providerMode = 'tools';
  const successful = providerRequests;
  await prepare({ maxRequests: 1, maxInputBytes: 1024 * 1024, deadlineMs: 5_000 });
  await start(true); result = await settled();
  assert.notEqual(result.status, 'completed'); assert.equal(providerRequests - successful, 1, 'calls budget must gate upstream dispatches');
  const beforeInput = providerRequests;
  await prepare({ maxRequests: 6, maxInputBytes: 1024, deadlineMs: 5_000 });
  await start(true); await settled(); assert.equal(providerRequests, beforeInput, 'input budget must deny before upstream');
  providerMode = 'hold';
  await prepare({ maxRequests: 6, maxInputBytes: 1024 * 1024, deadlineMs: 5_000 });
  await start(true);
  await settled();
  assert.notEqual(agent.getProjection().status, 'completed', 'deadline may never produce a completed report');
  assert.ok(providerRequests - beforeInput <= 1, 'expired deadline must deny additional upstream dispatches');
  const beforeCancel = providerRequests;
  await prepare();
  const old = agent.getProjection(); const pending = start(true);
  const end = Date.now() + 30_000;
  while (providerRequests === beforeCancel && Date.now() < end) await delay(30);
  assert.ok(providerRequests > beforeCancel, 'cancel case must include actual in-flight provider request');
  await agent.cancelTriage(old.taskId!, old.generation); await pending;
  assert.equal(agent.getProjection().status, 'cancelled'); assert.equal(options.businessHostStarted(), false);
  const cancelledRequests = providerRequests;
  const abortedDeadline = Date.now() + 10_000;
  while (abortedRequests < heldRequests && Date.now() < abortedDeadline) await delay(30);
  assert.equal(abortedRequests, heldRequests, 'deadline/cancel must close held upstream connections');
  await delay(100);
  assert.equal(providerRequests, cancelledRequests, 'cancelled task must not issue new upstream requests');
  providerMode = 'tools'; await prepare(); const fresh = agent.getProjection();
  await agent.cancelTriage(old.taskId!, old.generation);
  assert.equal(agent.getProjection().taskId, fresh.taskId, 'old-generation cancellation must not stop new task');
  await start(true); await settled(); assert.equal(agent.getProjection().status, 'completed');
  const owner = await options.getWorkflow();
  const withoutReport = await owner.execute({ action: 'prepare', expectedRevision: owner.getSnapshot().revision, caseId: preview.caseId, includeNote: false, includeTriage: false, attachmentIds: [], detailGrant: null });
  assert.ok(withoutReport.preview);
  assert.ok(!withoutReport.preview.files.some(file => file.path === 'triage/report.json'), 'a generated report is not implicitly export-authorized');
  const withReport = await owner.execute({ action: 'prepare', expectedRevision: owner.getSnapshot().revision, caseId: preview.caseId, includeNote: false, includeTriage: true, attachmentIds: [], detailGrant: null });
  assert.ok(withReport.preview?.files.some(file => file.path === 'triage/report.json'));
  const triageBundle = await owner.execute({ action: 'save', expectedRevision: owner.getSnapshot().revision, previewId: withReport.preview!.previewId, acceptPartial: true });
  assert.ok(triageBundle.savedPath);
  report.triageBundle = { preview: triageBundle.preview, savedPath: triageBundle.savedPath };
  const beforeOAuth = providerRequests;
  await agent.prepareTriage({ caseId: preview.caseId, evidenceId: preview.evidenceId, modelSelection: oauthSelection, payer: 'approved_team' });
  assert.ok(agent.getProjection().unsupportedReason); assert.equal(providerRequests, beforeOAuth);
  // Keep this new authorization and evidence identity after all original budget,
  // cancellation, report-parent and OAuth assertions.
  const selected = await owner.execute({ action: 'chooseAttachments', expectedRevision: owner.getSnapshot().revision, caseId: preview.caseId });
  assert.equal(selected.attachments.length, 1);
  const imagePrepared = await owner.execute({ action: 'prepare', expectedRevision: owner.getSnapshot().revision, caseId: preview.caseId, includeNote: false, includeTriage: false, attachmentIds: [selected.attachments[0]!.id], detailGrant: null });
  const imagePreview = imagePrepared.preview!;
  assert.ok(imagePreview);
  assert.notEqual(imagePreview.evidenceId, preview.evidenceId);
  assert.equal(imagePreview.includeNote, false); assert.equal(imagePreview.includeTriage, false);
  assert.equal(imagePreview.detailGrant, null);
  const imageContent = await owner.read({ action: 'preview', previewId: imagePreview.previewId, authorizationRevision: imagePreview.authorizationRevision });
  assert.equal(imageContent.type, 'preview');
  if (imageContent.type === 'preview') { assert.equal(imageContent.note, null); assert.equal(imageContent.details, null); }
  const imageSaved = await owner.execute({ action: 'save', expectedRevision: owner.getSnapshot().revision, previewId: imagePreview.previewId, acceptPartial: true });
  assert.ok(imageSaved.savedPath);
  approvedEvidenceId = imagePreview.evidenceId; providerMode = 'image';
  const beforeImage = providerRequests, imageCurrent = agent.getProjection();
  const imageConsent = await window.webContents.executeJavaScript(`window.bosagent.doctorAgentCommand(${JSON.stringify({ action: 'prepare', expectedTaskId: imageCurrent.taskId, expectedGeneration: imageCurrent.generation, previewId: imagePreview.previewId, authorizationRevision: imagePreview.authorizationRevision, modelSelection: selection, payer: 'approved_team', budget: { maxRequests: 8, maxInputBytes: 2 * 1024 * 1024, deadlineMs: 90_000 } })})`);
  assert.equal(imageConsent.ok, true, JSON.stringify(imageConsent));
  assert.equal(agent.getProjection().status, 'awaiting_consent');
  assert.equal(providerRequests, beforeImage, 'image preparation must not dispatch before separate model consent');
  const imageTask = agent.getProjection();
  const imageStart = await window.webContents.executeJavaScript(`window.bosagent.doctorAgentCommand(${JSON.stringify({ action: 'start', taskId: imageTask.taskId, generation: imageTask.generation, previewId: imagePreview.previewId, authorizationRevision: imagePreview.authorizationRevision, consentConfirmed: true })})`);
  assert.equal(imageStart.ok, true, JSON.stringify(imageStart));
  const imageResult = await settled();
  if (providerFailure) throw providerFailure;
  assert.equal(imageResult.status, 'completed', JSON.stringify(imageResult));
  assert.ok(imageWire, 'actual fixed OMP must deliver an image block to the loopback provider');
  assert.ok(imageResult.triageReport?.evidenceRefs.includes(imageWire.eventId));
  assert.ok(imageResult.triageReport?.evidenceRefs.includes(imageWire.attachmentPath));
  assert.equal(imageResult.triageReport?.evidenceId, imagePreview.evidenceId);
  assert.ok(imageResult.triageReport?.operationLog?.records.some(operation => operation.toolName === 'doctor_get_evidence_detail' && operation.phase === 'completed' && operation.resultCode === 'ok'));
  assert.ok(providerRequests - beforeImage <= 8);
  assert.equal(options.businessHostStarted(), false);
  report.imageTriage = { preview: imagePreview, savedPath: imageSaved.savedPath, attachmentId: selected.attachments[0]!.id, wire: imageWire, result: imageResult };
  report.checks.push('real-fixed-OMP-six-tools-image-only-grant-explicit-model-consent-inventory-detail-native-image-url-exact-PNG-no-note-native-content');
  report.providerRequests = providerRequests;
  report.checks.push('real-fixed-OMP-loopback-tools-structured-report-consent-zero-requests-calls-input-deadline-cancel-generation-OAuth-no-fallback');
  report.heldRequests = heldRequests; report.abortedRequests = abortedRequests;
}
