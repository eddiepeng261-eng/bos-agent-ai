import { app } from "electron";
import type { BrowserWindow } from "electron";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { resolveOmpDataPaths } from "./omp/data-paths";
import { TurnCheckpointStore } from "../infrastructure/turn-checkpoint";
import type { Workspace } from "../shared/workspace";
import type { OmpDesktopProjection } from "./omp/desktop-projection";

const exec = promisify(execFile);
const readActions: Partial<Record<string, true>> = { gitStatus: true, turnDiff: true, workspaceDiff: true };
type ReadGate = {
  sessionId: string;
  sampled: Set<string>;
  sampleCount: number;
  returned: Set<string>;
  wait: Promise<void>;
  release: () => void;
};
let readGate: ReadGate | undefined;

// Installed only by the review smoke profile. Every result still comes from real
// production Main/Git/checkpoint reads; only its response delivery is delayed.
export function wrapReviewQuerySmokeProjection(target: OmpDesktopProjection): void {
  const review = target.review.bind(target);
  target.review = async (command) => {
    const gate = readGate;
    const held = gate?.sessionId === command.sessionId && readActions[command.action] === true;
    const result = await review(command);
    if (gate && held) {
      gate.sampled.add(command.action);
      gate.sampleCount += 1;
      await gate.wait;
      gate.returned.add(command.action);
    }
    return result;
  };
}

function holdReads(sessionId: string): ReadGate {
  // ES2022's Promise type does not expose withResolvers.
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  readGate = { sessionId, sampled: new Set(), sampleCount: 0, returned: new Set(), wait, release };
  return readGate;
}

async function waitForMain(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Review smoke: ${label}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
}

// Drives production UI through the real preload/Main boundary; never replaces the bridge.
export async function runReviewQuerySmoke(window: BrowserWindow): Promise<void> {
  const paths = resolveOmpDataPaths(app.getPath("userData"));
  const cwd = join(paths.userDataRoot, "review-query-project");
  const other = join(paths.userDataRoot, "review-other-project");
  const returning = join(paths.userDataRoot, "review-return-project");
  for (const [directory, branch, file, contents] of [
    [cwd, "review-smoke", "review-real.txt", "before-review\n"],
    [other, "other-smoke", "other-base.txt", "other-base\n"],
    [returning, "return-smoke", "return-base.txt", "return-base\n"],
  ]) {
    await mkdir(directory, { recursive: true });
    await exec("git", ["init", "-b", branch], { cwd: directory });
    await writeFile(join(directory, file), contents);
    await exec("git", ["add", "."], { cwd: directory });
    await exec("git", ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture"], { cwd: directory });
  }
  await window.webContents.executeJavaScript("window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}})");
  const create = async (directory: string, name: string): Promise<string> => {
    const created: Workspace = await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(directory)}})`);
    const id = created.current?.summary.id;
    if (!id) throw new Error("Review smoke Work session was not created");
    await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'rename',sessionId:${JSON.stringify(id)},name:${JSON.stringify(name)}})`);
    return id;
  };
  const sessionId = await create(cwd, "Review smoke A");
  const otherId = await create(other, "Review smoke B");
  if (sessionId === otherId) throw new Error("Session identity did not change");
  const returningId = await create(returning, "Review smoke return");
  // Keep this identity unobserved until its deliberately delayed first read.
  await window.webContents.executeJavaScript(`window.bosagent.workspace({action:'open',sessionId:${JSON.stringify(otherId)}})`);
  const checkpoint = new TurnCheckpointStore(paths.hostRoot);
  const runId = randomUUID();
  await checkpoint.begin(sessionId, runId, cwd);
  await checkpoint.capture(sessionId, runId, cwd, "review-real.txt");
  await writeFile(join(cwd, "review-real.txt"), "first-review-edit\n");
  // This marker deliberately survives confirmed restore so isolation cannot pass
  // just because A happened to become empty before switching to B.
  await writeFile(join(cwd, "a-only-marker.txt"), "A_ONLY_REVIEW_MARKER\n");
  const otherRunId = randomUUID();
  await checkpoint.begin(otherId, otherRunId, other);
  await checkpoint.capture(otherId, otherRunId, other, "other-base.txt");
  await writeFile(join(other, "other-base.txt"), "other-review-edit\n");
  await writeFile(join(other, "other-only.txt"), "other-session\n");
  await writeFile(join(returning, "return-old-marker.txt"), "return-first-sample\n");
  const loaded = once(window.webContents, "did-finish-load");
  window.webContents.reload(); // Fixture initialization only; no reload below.
  await loaded;

  const waitFor = async (expression: string, label: string): Promise<void> => {
    const found: unknown = await window.webContents.executeJavaScript(`new Promise(resolve => {
      const deadline=Date.now()+8000; const check=()=>{if(${expression})return resolve(true);if(Date.now()>deadline)return resolve(false);setTimeout(check,50);};check();
    })`);
    if (found !== true) throw new Error(`Review smoke: ${label}`);
  };
  const click = async (expression: string, label: string): Promise<void> => {
    await waitFor(expression, label);
    await window.webContents.executeJavaScript(`(${expression}).click()`);
  };
  const panel = "document.querySelector('[data-testid=changes-panel]')";
  const refresh = `${panel}?.querySelector('button[aria-label="刷新变更"]')`;
  const restore = `[...document.querySelectorAll('[data-testid=changes-panel] button')].find(item=>item.textContent.trim()==='还原')`;
  const openSession = async (name: string): Promise<void> => {
    const row = `[...document.querySelectorAll('[data-testid=workspace-sidebar] .workspace-session-row > button')].find(item=>item.textContent.trim()===${JSON.stringify(name)})`;
    await click(row, `sidebar session ${name} missing`);
    await waitFor(`(${row})?.getAttribute('aria-current')==='page'`, `sidebar did not select ${name}`);
  };
  const openChanges = async (): Promise<void> => {
    if (!(await window.webContents.executeJavaScript("!!document.querySelector('[data-testid=right-panel]')")))
      await click("document.querySelector('[data-testid=tree-toggle]')", "right panel entry missing");
    const reviewTab = "document.querySelector('[data-testid=right-panel] [role=tab][data-panel-kind=review]')";
    const active = await window.webContents.executeJavaScript(
      "document.querySelector('[data-testid=right-panel] [role=tab][data-panel-kind=review][aria-selected=true]')",
    );
    if (!active && await window.webContents.executeJavaScript(reviewTab)) {
      await window.webContents.executeJavaScript(`${reviewTab}.click()`);
    } else if (!active) {
      await click("document.querySelector('[data-testid=right-panel-review-action]')", "Review entry missing");
    }
    await waitFor(
      "document.querySelector('[data-testid=right-panel] [role=tab][data-panel-kind=review][aria-selected=true]')",
      "Review did not open as the selected panel tab",
    );
    const reviewNavigation = await window.webContents.executeJavaScript(`(() => ({
      tabs: document.querySelectorAll('[data-testid=right-panel] [role=tab][data-panel-kind=review]').length,
      legacy: !!document.querySelector('.right-panel-compat'),
      openFileAction: !![...document.querySelectorAll('.right-panel-quick-actions button')].find(item=>item.textContent.trim()==='Open File')
    }))()`);
    if (!reviewNavigation || reviewNavigation.tabs !== 1 || reviewNavigation.legacy || reviewNavigation.openFileAction)
      throw new Error("Review navigation was not a single integrated tab replacing Open File");
    await waitFor(panel, "Changes panel missing");
  };
  const branchLabel = "document.querySelector('[data-testid=work-turn-changes] .work-turn-changes-branch')";
  const waitForBranch = (branch: string) =>
    waitFor(`${branchLabel}?.textContent === ${JSON.stringify(branch)}`, "current source Git branch missing");
  await waitFor("document.querySelector('[data-testid=workspace-sidebar]')", "workspace missing");
  const sentinel = randomUUID();
  await window.webContents.executeJavaScript(`window.__reviewSmokeRendererSentinel=${JSON.stringify(sentinel)}`);
  await openSession("Review smoke A");
  await openChanges();
  await waitFor(`${panel}?.textContent.includes('review-real.txt') && ${panel}?.textContent.includes('a-only-marker.txt')`, "real A changed files missing");
  await waitForBranch("review-smoke");
  await window.webContents.executeJavaScript(`(() => {
    const row=[...document.querySelectorAll('[data-testid=changes-panel] button')].find(item=>item.textContent.includes('review-real.txt'));
    if(!row)throw new Error('Changed file row missing');
    if(row.getAttribute('aria-expanded') !== 'true') row.click();
  })()`);
  await waitFor("document.querySelector('[data-testid=review-patch]')?.textContent.includes('first-review-edit')", "actual patch missing");
  await writeFile(join(cwd, "review-real.txt"), "second-review-edit\n");
  await click(refresh, "explicit refresh missing");
  await waitFor("document.querySelector('[data-testid=review-patch]')?.textContent.includes('second-review-edit')", "explicit refresh did not sample real edits");
  const home = "document.querySelector('[data-testid=right-panel] button[aria-label=\"新建面板项\"]')";
  await click(home, "preview home entry missing");
  await click("[...document.querySelectorAll('.right-panel-quick-actions button')].find(item=>item.textContent.trim()==='文件')", "file tree entry missing");
  await click("document.querySelector('.fw-tree-row[title=\"review-real.txt\"]')", "real file preview entry missing");
  await waitFor("document.querySelector('.fw-document .cm-content')?.textContent.includes('second-review-edit')", "file editor did not sample current disk contents");
  await click(home, "return from preview missing");
  await openChanges();
  await click("[...document.querySelectorAll('[data-testid=changes-panel] button')].find(item=>item.getAttribute('aria-expanded')==='false' && item.textContent.includes('review-real.txt'))", "review file expansion missing");

  const indexPath = join(cwd, ".git", "index");
  const originalIndex = await readFile(indexPath);
  try {
    await writeFile(indexPath, "BROKEN_REAL_GIT_INDEX\n");
    await click(refresh, "broken Git refresh missing");
    await waitFor(`${panel}?.querySelector('[role=alert]') && ${panel}?.textContent.includes('review-real.txt') && (${restore})?.disabled`, "Git refresh failure did not retain files, show error and disable restore");
    if (await readFile(join(cwd, "review-real.txt"), "utf8") !== "second-review-edit\n")
      throw new Error("Failed review refresh changed the file");
  } finally {
    await writeFile(indexPath, originalIndex);
  }
  await click("document.querySelector('[data-testid=changes-panel] [role=alert] button')", "manual retry missing");
  await waitFor(`!${panel}?.querySelector('[role=alert]') && (${restore}) && !(${restore}).disabled`, "manual retry did not recover real review");

  await click(restore, "restore action missing");
  await waitFor("document.querySelector('[role=alertdialog]')", "restore confirmation missing");
  const nextRunId = randomUUID();
  await checkpoint.begin(sessionId, nextRunId, cwd);
  await checkpoint.capture(sessionId, nextRunId, cwd, "review-real.txt");
  await writeFile(join(cwd, "review-real.txt"), "next-turn-edit\n");
  // The same production refresh control is used while the confirmation is open.
  await click(refresh, "checkpoint refresh missing");
  await waitFor("!document.querySelector('[role=alertdialog]') && document.querySelector('[data-testid=review-patch]')?.textContent.includes('next-turn-edit')", "new checkpoint refresh did not cancel old confirmation");
  if (await readFile(join(cwd, "review-real.txt"), "utf8") !== "next-turn-edit\n")
    throw new Error("Old confirmation restored the wrong checkpoint");
  await click(restore, "new turn restore action missing");
  await waitFor("document.querySelector('[role=alertdialog]')", "new turn restore confirmation missing");
  if (await readFile(join(cwd, "review-real.txt"), "utf8") !== "next-turn-edit\n")
    throw new Error("Opening confirmation must not execute restore");
  await click("[...document.querySelectorAll('[role=alertdialog] button')].find(item=>item.textContent.trim()==='还原')", "explicit restore confirmation missing");
  await waitFor(`!document.querySelector('[role=alertdialog]') && !(${restore}) && ${panel}?.textContent.includes('a-only-marker.txt')`, "restore did not refresh shared review or preserve A marker");
  await waitFor("![...document.querySelectorAll('[data-testid=review-patch]')].some(item=>item.textContent.includes('next-turn-edit'))", "confirmed restore retained the old patch");
  if (await readFile(join(cwd, "review-real.txt"), "utf8") !== "second-review-edit\n")
    throw new Error("Confirmed restore did not write current checkpoint contents");
  await click("document.querySelector('.right-panel-tabs [role=tab][data-panel-kind=file]')", "retained File panel missing");
  await waitFor("document.querySelector('.fw-document .cm-content')?.textContent.includes('second-review-edit') && !document.querySelector('.fw-document .cm-content')?.textContent.includes('next-turn-edit')", "restore left a second stale preview cache");
  await click(home, "preview home after restore missing");
  await openChanges();

  const gate = holdReads(sessionId);
  try {
    await click(refresh, "delayed A refresh missing");
    await waitForMain(() => gate.sampled.size === 3, "A production reads did not reach response gate");
    await waitFor(`${panel}?.querySelector('[role=status]')`, "A pending refresh not visible");
    await openSession("Review smoke B");
    await openChanges();
    await waitFor(`${panel}?.textContent.includes('other-only.txt') && !${panel}?.textContent.includes('a-only-marker.txt')`, "B identity reused A files while A pending");
    await waitForBranch("other-smoke");
    gate.release();
    await waitForMain(() => gate.returned.size === 3, "A sampled responses were not released");
    // Allow the released IPC responses and React commits to reach this same Renderer.
    await window.webContents.executeJavaScript("new Promise(resolve=>setTimeout(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)),150))");
    const isolated: unknown = await window.webContents.executeJavaScript(`(() => {
      const text=${panel}?.textContent ?? '';
      return window.__reviewSmokeRendererSentinel===${JSON.stringify(sentinel)} && text.includes('other-only.txt') && !text.includes('a-only-marker.txt') && !text.includes('review-real.txt') && ${branchLabel}?.textContent === 'other-smoke';
    })()`);
    if (isolated !== true) throw new Error("Late A response polluted B files or branch, or Renderer was reloaded");
  } finally {
    gate.release();
    readGate = undefined;
  }
  const firstReadGate = holdReads(returningId);
  try {
    await openSession("Review smoke return");
    await openChanges();
    await waitForMain(() => firstReadGate.sampleCount === 3, "return identity first reads were not held");
    await openSession("Review smoke B");
    await openChanges();
    await waitFor(`${panel}?.textContent.includes('other-only.txt')`, "B did not load while the first return sample was held");
    await writeFile(join(returning, "completed-while-away.txt"), "completed-after-first-sample\n");
    await openSession("Review smoke return");
    await openChanges();
    await waitForMain(() => firstReadGate.sampleCount === 6, "returning reused the detached first sample instead of resampling");
    firstReadGate.release();
    await waitFor(`${panel}?.textContent.includes('completed-while-away.txt') && !${panel}?.textContent.includes('other-only.txt')`, "returned identity missed changes completed while away");
    if (await window.webContents.executeJavaScript(`window.__reviewSmokeRendererSentinel!==${JSON.stringify(sentinel)}`))
      throw new Error("First-read return scenario reloaded the Renderer");
  } finally {
    firstReadGate.release();
    readGate = undefined;
  }
  process.stdout.write("BOSAGENT_REVIEW_QUERY_SMOKE_OK work-session real-main preload git filesystem production-sidebar same-renderer late-response-isolation summary-isolation corrupt-git retained-data restore-disabled manual-retry checkpoint-change-cancels-confirmation explicit-confirmed-restore shared-preview-refresh return-during-first-read\n");
  process.stdout.write("BOSAGENT_REVIEW_QUERY_SMOKE_LIMITS checkpoint-fixture no-model no-cloud worktree-lifecycle-not-exercised-here\n");
}
