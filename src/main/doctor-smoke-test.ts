import assert from "node:assert/strict";
import { app, BrowserWindow, ipcMain } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createOmpDataPaths } from "./omp/data-paths.js";
import { OmpDesktopProjection } from "./omp/desktop-projection.js";
import type { DoctorCommandResult, DoctorReadResult, DoctorSnapshot } from "../shared/doctor.js";
import { IPC_CHANNELS } from "../shared/channels.js";
import type { DiagnosticsService } from "./diagnostics/service.js";
import { diagnosticsSessionReference } from "./diagnostics/omp-adapter.js";

import { desktopStartupProfile } from "./desktop-startup-profile.js";

export const doctorSmokeMode = desktopStartupProfile.doctorSmokeMode;
export const doctorSmokeRoot = desktopStartupProfile.doctorSmokeRoot;
export async function prepareDoctorSmoke() {
  assert.ok(doctorSmokeRoot);
  const paths = await createOmpDataPaths(doctorSmokeRoot);
  const projection = new OmpDesktopProjection(paths);
  await projection.workspace({ action: "setOnboarding", onboarding: { completed: doctorSmokeMode !== "onboarding", step: doctorSmokeMode === "onboarding" ? "welcome" : "done" } });
  await projection.workspace({ action: "setLocale", locale: "zh-CN" });
  await projection.workspace({ action: "setTheme", theme: "light" });
}
import { waitForDom } from "./smoke-harness.js";

const waitFor = (window: BrowserWindow, expression: string) =>
  waitForDom(window, expression, {
    timeoutMs: 15000,
    intervalMs: 25,
    errorPrefix: "Doctor smoke timed out",
  });
async function click(window: BrowserWindow, id: string) {
  await waitFor(window, `document.querySelector('[data-testid="${id}"]')&&!document.querySelector('[data-testid="${id}"]').disabled`);
  await window.webContents.executeJavaScript(`(()=>{const element=document.querySelector('[data-testid="${id}"]');element.scrollIntoView({block:'nearest'});const rect=element.getBoundingClientRect();if(rect.width<=0||rect.height<=0||rect.top<0||rect.bottom>innerHeight)throw new Error('Doctor control is not reachable: '+${JSON.stringify(id)});element.focus();element.click();})()`);
}
function openViaShortcut(window: BrowserWindow) {
  window.webContents.sendInputEvent({
    type: "keyDown",
    keyCode: "D",
    modifiers: [process.platform === "darwin" ? "meta" : "control", "shift"],
  });
}
async function note(window: BrowserWindow, text: string) {
  await window.webContents.executeJavaScript(`(()=>{const input=document.querySelector('[data-testid=doctor-note]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(text)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}
async function headingFocused(window: BrowserWindow) {
  await waitFor(window, `(()=>{const dialog=document.querySelector('[data-testid=doctor-dialog]');if(!dialog)return false;const heading=document.getElementById(dialog.getAttribute('aria-labelledby'))??dialog.querySelector('h1,h2,h3,[role=heading]');return Boolean(heading&&document.activeElement===heading)})()`);
}
async function noteFocused(window: BrowserWindow) {
  await waitFor(window, "(()=>{const input=document.querySelector('[data-testid=doctor-note]');return Boolean(input&&!input.disabled&&document.activeElement===input)})()");
}
async function selectOption(window: BrowserWindow, triggerTestId: string, value: string) {
  await click(window, triggerTestId);
  const selector = `[role=option][data-key=${JSON.stringify(value)}]`;
  await waitFor(window, `Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  await window.webContents.executeJavaScript(`(()=>{const option=document.querySelector(${JSON.stringify(selector)});if(option.getAttribute('aria-disabled')==='true')throw new Error('option is disabled: '+${JSON.stringify(value)});option.scrollIntoView({block:'nearest'});option.focus();option.click();})()`);
  await waitFor(window, `!document.querySelector('[role=listbox]')&&document.activeElement===document.querySelector('[data-testid="${triggerTestId}"]')`);
}
async function savedSurface(window: BrowserWindow) {
  await waitFor(window, "document.querySelector('[data-testid=doctor-saved-status][data-save-state=saved][role=status]')&&document.querySelector('[data-testid=doctor-done]')");
  const state = await window.webContents.executeJavaScript(`(()=>{const status=document.querySelector('[data-testid=doctor-saved-status]'),notice=document.querySelector('[data-testid=doctor-no-archive]'),location=document.querySelector('[data-testid=doctor-save-location]');return {savedNotAlert:status.getAttribute('role')!=='alert'&&!status.querySelector('[role=alert]'),archiveNotice:Boolean(notice?.textContent.trim()),locationClosed:location instanceof HTMLDetailsElement&&!location.open,locationSummary:location?.querySelector('summary')?.dataset.testid==='doctor-location-toggle',formAbsent:!document.querySelector('[data-testid=doctor-capture]')}})()`);
  assert.deepEqual(state, { savedNotAlert: true, archiveNotice: true, locationClosed: true, locationSummary: true, formAbsent: true });
}
async function collapsedEvidence(window: BrowserWindow) {
  await waitFor(window, "document.querySelector('[data-testid=doctor-technical]')&&document.querySelector('[data-testid=doctor-gaps]')");
  assert.equal(await window.webContents.executeJavaScript("['doctor-technical','doctor-gaps'].every(id=>{const el=document.querySelector('[data-testid='+id+']');return el instanceof HTMLDetailsElement&&!el.open&&Boolean(el.querySelector('summary'))})"), true);
}
async function snapshot(window: BrowserWindow): Promise<DoctorSnapshot> {
  const reply: DoctorReadResult = await window.webContents.executeJavaScript("window.bosagent.doctorRead({action:'snapshot'})");
  assert.equal(reply.type, "snapshot"); if (reply.type !== "snapshot") throw new Error("snapshot unavailable"); return reply.snapshot;
}
async function capturePage(window: BrowserWindow, name: string) {
  const directory = process.env.BOSAGENT_DOCTOR_SMOKE_EVIDENCE;
  assert.ok(directory); await mkdir(directory, { recursive: true });
  await window.webContents.executeJavaScript("document.fonts.ready.then(()=>Promise.all(document.getAnimations().filter(animation=>Number.isFinite(animation.effect?.getComputedTiming().iterations)).map(animation=>animation.finished.catch(()=>{})))).then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))");
  const geometry = await window.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-testid=doctor-dialog]'),r=el.getBoundingClientRect();let opacity=1;for(let node=el;node;node=node.parentElement)opacity*=Number(getComputedStyle(node).opacity);return {width:r.width,height:r.height,viewportWidth:innerWidth,viewportHeight:innerHeight,overflow:el.scrollWidth>el.clientWidth,focused:el.contains(document.activeElement),opacity}})()`);
  assert.ok(geometry.width <= geometry.viewportWidth && geometry.height <= geometry.viewportHeight);
  assert.equal(geometry.overflow, false); assert.equal(geometry.focused, true);
  assert.ok(geometry.opacity >= 0.99, "screenshot must show the fully painted Doctor surface");
  await writeFile(join(directory, `${name}.png`), (await window.webContents.capturePage()).toPNG());
  return { name, ...geometry };
}
export async function runDoctorSmoke(window: BrowserWindow, options: { diagnostics: () => Promise<DiagnosticsService>; shutdown: () => Promise<void>; businessHostStarted: () => boolean }) {
  assert.ok(doctorSmokeRoot);
  const report: { status: string; mode: string | undefined; checks: string[]; geometry: object[]; error?: string } = { status: "failed", mode: doctorSmokeMode, checks: [], geometry: [] };
  try {
    window.show(); window.webContents.focus();
    const focusTestId = doctorSmokeMode === "onboarding" ? "welcome-start" : "workspace-settings";
    const focusSelector = JSON.stringify(`[data-testid="${focusTestId}"]:not(:disabled)`);
    await waitFor(window, `document.querySelector(${focusSelector})`);
    const initial = await snapshot(window);
    await window.webContents.executeJavaScript(`document.querySelector(${focusSelector}).focus()`);
    openViaShortcut(window);
    await waitFor(window, "document.querySelector('[data-testid=doctor-dialog]')");
    const startsInCapture = doctorSmokeMode === "capture" || doctorSmokeMode === "entries" || doctorSmokeMode === "onboarding";
    if (startsInCapture) await noteFocused(window);
    else await headingFocused(window);
    report.checks.push(startsInCapture ? "initial-open-focuses-problem-description" : "initial-open-focuses-actual-dialog-heading");
    if (doctorSmokeMode === "entries") {
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      await waitFor(window, "!document.querySelector('[data-testid=doctor-dialog]')&&document.activeElement===document.querySelector('[data-testid=workspace-settings]')");
      for (const mode of ["work", "chat"]) {
        await click(window, `workspace-mode-${mode}`);
        await waitFor(window, `document.querySelector('[data-testid=workspace-mode-${mode}][aria-pressed=true]')`);
        await click(window, "doctor-open");
        await noteFocused(window);
        assert.equal((await snapshot(window)).currentCaseId, initial.currentCaseId);
        window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        await waitFor(window, "!document.querySelector('[data-testid=doctor-dialog]')&&document.activeElement===document.querySelector('[data-testid=doctor-open]')");
      }
      report.checks.push("work-and-chat-sidebars-open-the-doctor-form-and-restore-focus-on-close");
      for (const [route, entry] of [["/settings/runtime", "runtime-doctor-button"]]) {
        await window.webContents.executeJavaScript(`window.location.hash=${JSON.stringify(route)}`);
        await click(window, entry!);
        await waitFor(window, "document.querySelector('[data-testid=doctor-dialog]')");
        await noteFocused(window);
        assert.equal((await snapshot(window)).currentCaseId, initial.currentCaseId);
        window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
        await waitFor(window, `!document.querySelector('[data-testid=doctor-dialog]')&&document.activeElement===document.querySelector('[data-testid="${entry}"]')`);
      }
      report.checks.push("runtime-opens-same-doctor-and-escape-restores-source-focus");
    } else if (doctorSmokeMode === "onboarding") {
      const draft = "合成现场：首次引导期间无法继续。";
      await note(window, draft);
      report.geometry.push(await capturePage(window, "doctor-onboarding-zh"));
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      await waitFor(window, `!document.querySelector('[data-testid=doctor-dialog]')&&document.activeElement===document.querySelector(${focusSelector})`);
      openViaShortcut(window);
      await noteFocused(window);
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-note]').value"), draft);
      assert.equal((await snapshot(window)).currentCaseId, initial.currentCaseId);
      report.checks.push("onboarding-shortcut-opens-doctor-and-escape-restores-focus-with-draft-preserved");
    } else if (doctorSmokeMode === "restart") {
      assert.equal(initial.cases.length, 3);
      assert.ok(initial.cases.some(item => item.note === "合成现场：切换会话后界面状态没有更新。"));
      assert.ok(initial.cases.some(item => item.note === "合成现场：应用启动时界面响应较慢。"));
      assert.ok(initial.cases.some(item => item.note === ""));
      assert.ok(initial.currentCaseId && initial.cases.some(item => item.id === initial.currentCaseId));
      assert.equal(initial.cases.find(item => item.id === initial.currentCaseId)?.note, "合成现场：切换会话后界面状态没有更新。");
      await savedSurface(window);
      report.checks.push("saved-case-restored-after-real-electron-restart");
      await click(window, "doctor-details");
      await waitFor(window, "document.querySelector('[data-testid=doctor-events]')||document.querySelector('[role=alert]')");
      await headingFocused(window);
      await collapsedEvidence(window);
      report.checks.push("prior-boot-evidence-remains-addressable");
    } else {
      assert.equal(initial.cases.length, 0);
      assert.equal(await window.webContents.executeJavaScript("Boolean(document.querySelector('[data-testid=doctor-events]'))"), false);
      report.geometry.push(await capturePage(window, "doctor-main-zh"));
      await window.webContents.insertText("合成现场：应用启动时界面响应较慢。");
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-note]').value"), "合成现场：应用启动时界面响应较慢。");
      report.checks.push("typing-after-open-goes-to-description-without-an-extra-click");
      await click(window, "doctor-capture");
      await waitFor(window, "window.bosagent.doctorRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&!r.snapshot.capturing&&r.snapshot.cases.length===1)");
      const first = (await snapshot(window)).cases[0]!;
      assert.equal(first.target.kind, "application"); assert.equal(first.evidence.status, "unavailable");
      assert.ok(first.evidence.issues.includes("not_recorded") || first.evidence.issues.includes("writer_unavailable"));
      report.checks.push("application-case-persists-with-explicit-unavailable-no-native-process");
      await savedSurface(window);
      await headingFocused(window);
      report.geometry.push(await capturePage(window, "doctor-saved-unavailable-zh"));
      await click(window, "doctor-location-toggle");
      await waitFor(window, "document.querySelector('[data-testid=doctor-save-location]').open");
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-save-location]').textContent.includes('host/doctor-v1/doctor-cases-v1.json')"), true);
      report.geometry.push(await capturePage(window, "doctor-save-location-zh"));
      await click(window, "doctor-location-toggle");
      report.checks.push("unavailable-metadata-does-not-mask-saved-state-and-no-archive-location-disclosure");
      await click(window, "doctor-details");
      await waitFor(window, "document.querySelector('[data-testid=doctor-back]')");
      await headingFocused(window);
      await collapsedEvidence(window);
      report.geometry.push(await capturePage(window, "doctor-empty-evidence-zh"));
      await click(window, "doctor-back");
      await headingFocused(window);
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      await waitFor(window, "!document.querySelector('[data-testid=doctor-dialog]')&&document.activeElement===document.querySelector('[data-testid=workspace-settings]')");
      await waitFor(window, "document.querySelector('[contenteditable=true]')");
      await window.webContents.executeJavaScript("document.querySelector('[contenteditable=true]').focus()");
      await window.webContents.insertText("SYNTHETIC DOCTOR SHORTCUT DRAFT");
      await waitFor(window, "document.querySelector('[contenteditable=true]').textContent.includes('SYNTHETIC DOCTOR SHORTCUT DRAFT')");
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "D", modifiers: [process.platform === "darwin" ? "meta" : "control", "shift"] });
      await waitFor(window, "document.querySelector('[data-testid=doctor-dialog]')");
      await headingFocused(window);
      await savedSurface(window);
      assert.equal((await snapshot(window)).currentCaseId, first.id);
      report.checks.push("escape-close-shortcut-reopen-restores-same-case");
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      await waitFor(window, "!document.querySelector('[data-testid=doctor-dialog]')");
      await waitFor(window, "document.activeElement===document.querySelector('[contenteditable=true]')");
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[contenteditable=true]').textContent"), "SYNTHETIC DOCTOR SHORTCUT DRAFT");
      report.checks.push("doctor-shortcut-opens-from-business-composer-and-restores-focus-and-draft");
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "D", modifiers: [process.platform === "darwin" ? "meta" : "control", "shift"] });
      await headingFocused(window);
      await click(window, "doctor-done");
      await waitFor(window, "!document.querySelector('[data-testid=doctor-dialog]')&&document.activeElement===document.querySelector('[contenteditable=true]')");
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[contenteditable=true]').textContent"), "SYNTHETIC DOCTOR SHORTCUT DRAFT");
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "D", modifiers: [process.platform === "darwin" ? "meta" : "control", "shift"] });
      await headingFocused(window);
      await savedSurface(window);
      assert.equal((await snapshot(window)).currentCaseId, first.id);
      await click(window, "doctor-new");
      await noteFocused(window);
      report.geometry.push(await capturePage(window, "doctor-form-history-zh"));
      await note(window, "SYNTHETIC UNSAVED DOCTOR DRAFT");
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      await waitFor(window, "!document.querySelector('[data-testid=doctor-dialog]')&&document.activeElement===document.querySelector('[contenteditable=true]')");
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "D", modifiers: [process.platform === "darwin" ? "meta" : "control", "shift"] });
      await noteFocused(window);
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-note]').value"), "SYNTHETIC UNSAVED DOCTOR DRAFT");
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[contenteditable=true]').textContent"), "SYNTHETIC DOCTOR SHORTCUT DRAFT");
      assert.equal((await snapshot(window)).cases.length, 1);
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      await waitFor(window, "!document.querySelector('[data-testid=doctor-dialog]')&&document.activeElement===document.querySelector('[contenteditable=true]')");
      report.checks.push("done-close-reopen-and-unsaved-doctor-draft-preserve-business-composer-draft");
      const idA: string = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'createChat'}).then(w=>w.createdSessionId)");
      const idB: string = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'createChat'}).then(w=>w.createdSessionId)");
      await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'open',sessionId:${JSON.stringify(idA)}})`);
      const service = await options.diagnostics();
      const a = service.recorder.bind({ sessionId: diagnosticsSessionReference(idA) });
      const b = service.recorder.bind({ sessionId: diagnosticsSessionReference(idB) });
      const fields = (index: number) => ({ source: { version: 1 as const, trigger: "rpc" as const, executionId: "synthetic-execution", rpcId: "synthetic-rpc" }, inputCause: { trigger: "rpc" as const, rpcId: "synthetic-rpc" }, messageId: `synthetic-message-${index}` });
      for (let index = 0; index < 200; index++) assert.equal(a.emit("input.consumed", fields(index)).status, "admitted");
      for (let index = 200; index < 300; index++) assert.equal(b.emit("input.consumed", fields(index)).status, "admitted");
      assert.equal(await service.recorder.drain(), true);
      openViaShortcut(window);
      if (!await window.webContents.executeJavaScript("Boolean(document.querySelector('[data-testid=doctor-target]'))")) await click(window, "doctor-new");
      await waitFor(window, "document.querySelector('[data-testid=doctor-target]')");
      await noteFocused(window);
      await selectOption(window, "doctor-target", idA);
      await note(window, "合成现场：切换会话后界面状态没有更新。");
      await click(window, "doctor-capture");
      await waitFor(window, "window.bosagent.doctorRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&!r.snapshot.capturing&&r.snapshot.cases.length===2)");
      const captured = await snapshot(window), selected = captured.cases.find(item => item.id === captured.currentCaseId)!;
      await savedSurface(window);
      await headingFocused(window);
      assert.equal(selected.target.kind, "session"); if (selected.target.kind !== "session") throw new Error("wrong target");
      assert.equal(selected.target.sessionId, idA); assert.equal(selected.evidence.sessionRef, diagnosticsSessionReference(idA));
      assert.equal(selected.evidence.watermark, 300);
      assert.equal(selected.evidence.status, "partial");
      report.geometry.push(await capturePage(window, "doctor-saved-partial-zh"));
      for (let index = 300; index < 325; index++) a.emit("input.consumed", fields(index));
      assert.equal(await service.recorder.drain(), true);
      await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'open',sessionId:${JSON.stringify(idB)}})`);
      assert.equal((await snapshot(window)).currentCaseId, selected.id);
      const eventIds: string[] = []; let cursor: string | undefined;
      do {
        const result: DoctorReadResult = await window.webContents.executeJavaScript(`window.bosagent.doctorRead(${JSON.stringify({ action: "events", caseId: selected.id, ...(cursor ? { cursor } : {}) })})`);
        assert.equal(result.type, "events"); if (result.type !== "events") throw new Error("case events unavailable");
        assert.equal(result.page.watermark, 300);
        assert.ok(result.page.events.every(event => event.scope.sessionId === diagnosticsSessionReference(idA) && event.eventSeq <= 300));
        eventIds.push(...result.page.events.map(event => event.eventId)); cursor = result.page.cursor;
      } while (cursor);
      assert.equal(new Set(eventIds).size, 200);
      report.checks.push("real-writer-fixed-scope-and-watermark-pagination-excludes-late-and-other-session-events");
      await click(window, "doctor-details");
      await waitFor(window, "document.querySelectorAll('[data-testid=doctor-event-row]').length===100");
      await headingFocused(window);
      await collapsedEvidence(window);
      const activity = await window.webContents.executeJavaScript(`(()=>{const row=document.querySelector('[data-testid=doctor-event-row]'),label=row.querySelector('[data-testid=doctor-event-name]'),fields=row.querySelector('[data-testid=doctor-event-fields]'),pre=fields?.querySelector('pre');return {readableName:Boolean(label?.textContent.trim())&&label.textContent.trim()!=='input.consumed',fieldsClosed:fields instanceof HTMLDetailsElement&&!fields.open,summary:Boolean(fields?.querySelector('summary')),rawHidden:!pre||pre.getClientRects().length===0}})()`);
      assert.deepEqual(activity, { readableName: true, fieldsClosed: true, summary: true, rawHidden: true });
      await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-event-fields] summary').click()");
      await waitFor(window, "document.querySelector('[data-testid=doctor-event-fields]').open&&document.querySelector('[data-testid=doctor-event-fields] pre')?.getClientRects().length>0");
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-event-fields]').textContent.includes('synthetic-message-')"), true);
      await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-event-fields] summary').click()");
      report.checks.push("readable-activity-and-default-collapsed-technical-gaps-and-expandable-raw-fields");
      await click(window, "doctor-next");
      await waitFor(window, "document.querySelectorAll('[data-testid=doctor-event-row]').length===100&&document.querySelector('[data-testid=doctor-prev]')&&!document.querySelector('[data-testid=doctor-prev]').disabled");
      await click(window, "doctor-prev");
      await waitFor(window, "document.querySelector('[data-testid=doctor-prev]').disabled");
      await selectOption(window, "doctor-filter", "execution.ended");
      await waitFor(window, "document.querySelectorAll('[data-testid=doctor-event-row]').length===0&&!document.querySelector('[data-testid=doctor-events] .animate-spin')&&!document.querySelector('[data-testid=doctor-events] [role=alert]')");
      await selectOption(window, "doctor-filter", "input.consumed");
      await waitFor(window, "document.querySelectorAll('[data-testid=doctor-event-row]').length===100");
      report.checks.push("actual-details-event-filter-next-and-previous-page");
      report.geometry.push(await capturePage(window, "doctor-events-zh"));
      await window.webContents.executeJavaScript("window.bosagent.workspace({action:'setTheme',theme:'dark'})");
      await waitFor(window, "document.documentElement.classList.contains('dark')");
      report.geometry.push(await capturePage(window, "doctor-events-dark"));
      await click(window, "doctor-back");
      await headingFocused(window);
      report.geometry.push(await capturePage(window, "doctor-saved-partial-dark"));
      await click(window, "doctor-history");
      await headingFocused(window);
      await waitFor(window, `document.querySelector('[data-testid="doctor-case-${first.id}"]')&&document.querySelector('[data-testid="doctor-case-${selected.id}"]')`);
      await click(window, "doctor-history-new");
      await noteFocused(window);
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-note]').value"), "");
      await click(window, "doctor-capture");
      await waitFor(window, "window.bosagent.doctorRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&!r.snapshot.capturing&&r.snapshot.cases.length===3)");
      const captured3 = await snapshot(window);
      const emptyCase = captured3.cases.find(item => item.id === captured3.currentCaseId)!;
      assert.equal(emptyCase.note, "");
      assert.equal(emptyCase.target.kind, "application");
      await savedSurface(window);
      await headingFocused(window);
      await click(window, "doctor-history");
      await headingFocused(window);
      await waitFor(window, `document.querySelector('[data-testid="doctor-case-${first.id}"]')&&document.querySelector('[data-testid="doctor-case-${selected.id}"]')&&document.querySelector('[data-testid="doctor-case-${emptyCase.id}"]')`);
      await click(window, `doctor-case-${emptyCase.id}`);
      await headingFocused(window);
      await savedSurface(window);
      assert.equal((await snapshot(window)).currentCaseId, emptyCase.id);
      await click(window, "doctor-history");
      await headingFocused(window);
      report.checks.push("empty-description-case-remains-empty-and-addressable-from-history");
      report.geometry.push(await capturePage(window, "doctor-history-dark"));
      await window.webContents.executeJavaScript("window.bosagent.workspace({action:'setTheme',theme:'light'})");
      await waitFor(window, "!document.documentElement.classList.contains('dark')");
      report.geometry.push(await capturePage(window, "doctor-history-zh"));
      await window.webContents.executeJavaScript("window.bosagent.workspace({action:'setTheme',theme:'dark'})");
      await waitFor(window, "document.documentElement.classList.contains('dark')");
      const beforeHistory = await snapshot(window);
      assert.equal(beforeHistory.cases.length, 3);
      window.webContents.debugger.attach("1.3");
      try {
        const { nodes } = await window.webContents.debugger.sendCommand("Accessibility.getFullAXTree") as {
          nodes: Array<{ ignored: boolean; role?: { value: string }; name?: { value: string } }>;
        };
        const names = nodes.filter(node => !node.ignored && node.role?.value === "button").map(node => node.name?.value ?? "");
        const firstName = names.find(name => name.includes(first.note));
        const selectedName = names.find(name => name.includes(selected.note));
        assert.ok(firstName, "history must expose the first record's own description to assistive technology");
        assert.ok(selectedName, "history must expose the second record's own description to assistive technology");
        assert.notEqual(firstName, selectedName);
      } finally { window.webContents.debugger.detach(); }
      report.checks.push("history-records-have-distinct-content-based-accessible-names");
      await click(window, `doctor-case-${first.id}`);
      await waitFor(window, `window.bosagent.doctorRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&r.snapshot.currentCaseId===${JSON.stringify(first.id)})`);
      assert.equal((await snapshot(window)).currentCaseId, first.id);
      await headingFocused(window);
      await savedSurface(window);
      await click(window, "doctor-new");
      await noteFocused(window);
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-note]').value"), "");
      await selectOption(window, "doctor-target", idA);
      await click(window, "doctor-history");
      await headingFocused(window);
      await click(window, `doctor-case-${first.id}`);
      await headingFocused(window);
      await savedSurface(window);
      await click(window, "doctor-new");
      await noteFocused(window);
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=doctor-note]').value"), "");
      await click(window, "doctor-target");
      await waitFor(window, `(()=>{const option=document.querySelector('[role=option][aria-selected=true][data-key=${JSON.stringify(idA)}]');return Boolean(option&&document.activeElement===option)})()`);
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      await waitFor(window, "!document.querySelector('[role=listbox]')&&document.activeElement===document.querySelector('[data-testid=doctor-target]')&&document.querySelector('[data-testid=doctor-dialog]')");
      report.checks.push("scope-only-unsaved-draft-survives-history-selection-without-changing-target");
      await click(window, "doctor-history");
      await headingFocused(window);
      await click(window, `doctor-case-${selected.id}`);
      await waitFor(window, `window.bosagent.doctorRead({action:'snapshot'}).then(r=>r.type==='snapshot'&&r.snapshot.currentCaseId===${JSON.stringify(selected.id)})`);
      assert.equal((await snapshot(window)).currentCaseId, selected.id);
      await headingFocused(window);
      await savedSurface(window);
      const afterHistory = await snapshot(window);
      assert.deepEqual(afterHistory.cases, beforeHistory.cases);
      assert.equal(afterHistory.cases.length, 3);
      assert.equal(afterHistory.currentCaseId, selected.id);
      report.checks.push("actual-history-selection-preserves-original-case-and-evidence");
      await click(window, "doctor-done");
      await waitFor(window, "!document.querySelector('[data-testid=doctor-dialog]')");
      await waitFor(window, "document.querySelector('[data-testid=chat-input]')&&!document.querySelector('[data-testid=chat-input]').disabled");
      await window.webContents.executeJavaScript("document.querySelector('[data-testid=chat-input]').focus()");
      await window.webContents.insertText("SYNTHETIC CHAT DOCTOR DRAFT");
      await waitFor(window, "document.querySelector('[data-testid=chat-input]').textContent==='SYNTHETIC CHAT DOCTOR DRAFT'");
      openViaShortcut(window);
      await headingFocused(window);
      await savedSurface(window);
      window.setContentSize(760, 560);
      await window.webContents.executeJavaScript("window.bosagent.workspace({action:'setLocale',locale:'ja-JP'})");
      await waitFor(window, "document.documentElement.lang==='ja-JP'");
      await savedSurface(window);
      report.geometry.push(await capturePage(window, "doctor-compact-ja"));
      await click(window, "doctor-details");
      await waitFor(window, "document.querySelectorAll('[data-testid=doctor-event-row]').length===100");
      await headingFocused(window);
      report.geometry.push(await capturePage(window, "doctor-compact-details-ja"));
      await click(window, "doctor-back");
      await headingFocused(window);
      await savedSurface(window);
      await click(window, "doctor-history");
      await headingFocused(window);
      await waitFor(window, `document.querySelector('[data-testid="doctor-case-${selected.id}"]')`);
      report.geometry.push(await capturePage(window, "doctor-compact-history-ja"));
      await click(window, "doctor-back");
      await headingFocused(window);
      await savedSurface(window);
      await click(window, "doctor-done");
      await waitFor(window, "!document.querySelector('[data-testid=doctor-dialog]')&&document.activeElement===document.querySelector('[data-testid=chat-input]')");
      assert.equal(await window.webContents.executeJavaScript("document.querySelector('[data-testid=chat-input]').textContent"), "SYNTHETIC CHAT DOCTOR DRAFT");
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "D", modifiers: [process.platform === "darwin" ? "meta" : "control", "shift"] });
      await headingFocused(window);
      await savedSurface(window);
      assert.equal((await snapshot(window)).currentCaseId, selected.id);
      report.checks.push("minimum-window-done-restores-chat-focus-and-draft-and-shortcut-reopens-current-case");
      await click(window, "doctor-new");
      await noteFocused(window);
      report.geometry.push(await capturePage(window, "doctor-compact-form-ja"));
      window.setContentSize(1260, 800);
      await window.webContents.executeJavaScript("window.bosagent.workspace({action:'setLocale',locale:'en-US'})");
      await waitFor(window, "document.documentElement.lang==='en-US'");
      await noteFocused(window);
      await note(window, "Bearer SYNTHETIC-DO-NOT-PERSIST-1234567890"); await click(window, "doctor-capture");
      await waitFor(window, "document.querySelector('[data-testid=doctor-dialog] [data-doctor-error=sensitive_note]')");
      await noteFocused(window);
      assert.equal((await snapshot(window)).cases.length, 3);
      report.checks.push("known-credential-note-rejected-without-persisting-a-case");
      report.geometry.push(await capturePage(window, "doctor-sensitive-note-en"));
      const secondary = new BrowserWindow({ show: false, webPreferences: { preload: fileURLToPath(new URL("../preload/index.cjs", import.meta.url)), contextIsolation: true, nodeIntegration: false, sandbox: true } });
      try {
        await secondary.loadURL("data:text/html,<title>Synthetic Doctor sender</title>");
        const denied: boolean = await secondary.webContents.executeJavaScript("window.bosagent.doctorRead({action:'snapshot'}).then(()=>false,()=>true)");
        assert.equal(denied, true);
      } finally { secondary.destroy(); }
      report.checks.push("non-main-window-doctor-ipc-rejected");
      await click(window, "doctor-history");
      await headingFocused(window);
      let failureRevision = (await snapshot(window)).revision;
      // A real transport failure after the sender guard was exercised. Select
      // notifications trigger the ordinary read path; the next process restores IPC.
      ipcMain.removeHandler(IPC_CHANNELS.doctorRead);
      for (const caseId of [first.id, selected.id]) {
        const reply: DoctorCommandResult = await window.webContents.executeJavaScript(
          `window.bosagent.doctorCommand({action:'select',caseId:${JSON.stringify(caseId)},expectedRevision:${failureRevision}})`,
        );
        if (!reply.ok) throw new Error(reply.code);
        failureRevision = reply.snapshot.revision;
      }
      await waitFor(window, "document.querySelector('[data-testid=doctor-dialog] [role=alert]')&&document.querySelectorAll('[data-testid^=\"doctor-case-\"]').length===3");
      await headingFocused(window);
      const historySafety = await window.webContents.executeJavaScript(`(()=>{
        const rows=[...document.querySelectorAll('[data-testid^="doctor-case-"]')];
        return {
          blocked:rows.every(row=>row.disabled),
          currentUnknown:rows.every(row=>row.getAttribute('aria-current')!=='true'),
          backEnabled:!document.querySelector('[data-testid=doctor-back]').disabled,
          draftEnabled:!document.querySelector('[data-testid=doctor-history-new]').disabled,
        };
      })()`);
      assert.deepEqual(historySafety, { blocked: true, currentUnknown: true, backEnabled: true, draftEnabled: true });
      await window.webContents.executeJavaScript(`document.querySelector('[data-testid="doctor-case-${first.id}"]').click()`);
      await click(window, "doctor-history-retry");
      await waitFor(window, `(()=>{
        const dialog=document.querySelector('[data-testid=doctor-dialog]');
        const rows=[...dialog.querySelectorAll('[data-testid^="doctor-case-"]')];
        return dialog.querySelector('[role=alert]')&&rows.length===3&&rows.every(row=>row.disabled)&&dialog.contains(document.activeElement);
      })()`);
      report.geometry.push(await capturePage(window, "doctor-history-read-failure-en"));
      report.checks.push("history-read-transport-failure-keeps-three-records-read-only-and-retry-focus-without-losing-local-actions");
    }
    assert.equal(options.businessHostStarted(), false, "Doctor must not start a business OMP host");
    await options.shutdown(); report.status = "passed";
    console.log("BOSAGENT_DOCTOR_SMOKE:" + JSON.stringify(report));
    const evidence = process.env.BOSAGENT_DOCTOR_SMOKE_EVIDENCE;
    assert.ok(evidence); await writeFile(join(evidence, `${doctorSmokeMode}.json`), JSON.stringify(report, null, 2) + "\n");
    app.exit(0);
  } catch (error) {
    report.error = String(error); console.error("BOSAGENT_DOCTOR_SMOKE_FAILED", error);
    const evidence = process.env.BOSAGENT_DOCTOR_SMOKE_EVIDENCE;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await writeFile(join(evidence, `${doctorSmokeMode}-failure.json`), JSON.stringify(report, null, 2));
      await writeFile(join(evidence, `${doctorSmokeMode}-failure.png`), (await window.webContents.capturePage()).toPNG());
    }
    await options.shutdown().catch(() => {}); app.exit(1);
  }
}
