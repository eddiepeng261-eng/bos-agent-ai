import assert from "node:assert/strict";
import { app, type BrowserWindow } from "electron";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ScheduledRun, ScheduledTaskCommand, ScheduledTaskResult, ScheduledTaskView } from "../shared/scheduled.js";

import {
  blockedStreamClosed,
  closeScheduledFixture,
  findFixtureRequest,
  fixtureOutput,
} from "./scheduled-tasks-smoke-fixture.js";
import {
  click,
  element,
  gone,
  key,
  scheduledClick,
  scheduledField,
  scheduledReload,
  scheduledWait,
  shown,
  test,
  textIncludes,
} from "./scheduled-tasks-smoke-ui.js";

export { prepareScheduledTasksSmoke } from "./scheduled-tasks-smoke-fixture.js";
export { scheduledClick, scheduledField, scheduledReload, scheduledWait } from "./scheduled-tasks-smoke-ui.js";

const row = (id: string) => test(`scheduled-task-${id}`);
const inRow = (id: string, control: string) => `${row(id)} ${test(control)}`;
const menu = (id: string) => test(`scheduled-menu-${id}`);
const inMenu = (id: string, control: string) => `${menu(id)} ${test(control)}`;
const editor = test("scheduled-editor");
const promptField = test("scheduled-prompt");
const save = test("scheduled-save");
const detailClose = `${test("scheduled-details")} header button:last-child`;
const confirm = test("scheduled-confirm");
const confirmCancel = `${confirm} footer button:first-child`;
const confirmAccept = test("scheduled-confirm-accept");
const undo = `${test("scheduled-undo")} button`;

async function snapshot(window: BrowserWindow): Promise<ScheduledTaskResult> {
  return window.webContents.executeJavaScript("window.bosagent.scheduledTasks({action:'list'})");
}

async function taskById(window: BrowserWindow, id: string): Promise<ScheduledTaskView> {
  const task = (await snapshot(window)).tasks.find((task) => task.id === id);
  assert.ok(task, `Expected saved task ${id}`);
  return task;
}

async function waitForRun(window: BrowserWindow, taskId: string, status: ScheduledRun["status"]): Promise<ScheduledRun> {
  const matches = `run.taskId===${JSON.stringify(taskId)} && run.status===${JSON.stringify(status)}`;
  await scheduledWait(window, `window.bosagent.scheduledTasks({action:'list'}).then(r=>r.runs.some(run=>${matches}))`);
  const run = (await snapshot(window)).runs.find((run) => run.taskId === taskId && run.status === status);
  assert.ok(run, `Expected ${status} run of ${taskId}`);
  return run;
}

async function assertNoProjectSelector(window: BrowserWindow): Promise<void> {
  await shown(window, `${editor}[role=dialog] ${promptField}`);
  assert.deepEqual(await window.webContents.executeJavaScript(`(() => {
    const dialog = ${element(editor)};
    const legacy = dialog.querySelector('[data-testid="scheduled-project"], [data-testid="scheduled-no-project-option"]');
    const projectControls = [...dialog.querySelectorAll('select, [role=combobox], [aria-haspopup=listbox]')].filter(control => {
      const labels = [...(control.labels ?? [])].map(label => label.textContent);
      const labelledBy = (control.getAttribute('aria-labelledby') ?? '').split(/\\s+/).map(id => document.getElementById(id)?.textContent);
      return /project|项目/i.test([control.getAttribute('aria-label'), ...labels, ...labelledBy].join(' '));
    });
    return { legacy: !!legacy, projectControls: projectControls.length };
  })()`), { legacy: false, projectControls: 0 }, "the editor must not offer a project selector");
}

/** Opens the manual editor from either creation entry and keeps callers shared. */
export async function scheduledOpenEditor(window: BrowserWindow): Promise<void> {
  await scheduledClick(
    window,
    "[data-testid=scheduled-empty-create], [data-testid=scheduled-new]",
  );
  await scheduledClick(window, "[data-testid=scheduled-create-manual]");
  await shown(window, `${editor}[role=dialog] ${promptField}`);
}

async function openCreate(window: BrowserWindow): Promise<void> {
  // Zero tasks shows only the centered creation entry; the title-row button
  // appears once the list has rows.
  await shown(window, "[data-testid=scheduled-empty-create], [data-testid=scheduled-new]");
  await scheduledOpenEditor(window);
  await assertNoProjectSelector(window);
}

async function rowMenu(window: BrowserWindow, id: string): Promise<void> {
  await click(window, inRow(id, "scheduled-more"));
  await shown(window, menu(id));
}

async function rowAction(window: BrowserWindow, id: string, control: string): Promise<void> {
  await rowMenu(window, id);
  await click(window, `${inMenu(id, control)}[role=menuitem]`);
  await gone(window, menu(id));
}

async function create(window: BrowserWindow, prompt: string, enabled: boolean): Promise<ScheduledTaskView> {
  await openCreate(window);
  await scheduledWait(window, `${element(save)}?.disabled === true`);
  await scheduledField(window, promptField, prompt);
  await click(window, test("scheduled-schedule-summary"));
  await shown(window, test("scheduled-period"));
  await scheduledField(window, test("scheduled-period"), "interval");
  // Keep automatic due points outside the test, regardless of wall-clock time.
  const minutes = `${editor} input[type=number]`;
  await shown(window, minutes);
  await scheduledField(window, minutes, "1440");
  await click(window, test("scheduled-schedule-summary"));
  if (!enabled) await click(window, `label:has(${test("scheduled-enabled")})`);
  await shown(window, test("scheduled-preview"));
  await click(window, save);
  await gone(window, editor);
  const task = (await snapshot(window)).tasks.find((task) => task.name === prompt);
  assert.ok(task, "the task name should be derived from its prompt");
  assert.equal(task.mode, "independent");
  assert.equal(task.project, null);
  assert.equal(task.projectUnavailable, false);
  assert.equal(task.projectName, "");
  assert.equal(task.enabled, enabled);
  assert.deepEqual(task.schedule, { type: "interval", everyMinutes: 1440 });
  await textIncludes(window, row(task.id), prompt);
  return task;
}

async function checkDiscard(window: BrowserWindow): Promise<void> {
  await openCreate(window);
  await scheduledWait(window, `${element(save)}?.disabled === true`);
  await scheduledField(window, promptField, "Unsaved draft");
  key(window, "Escape");
  await click(window, confirmCancel);
  await gone(window, confirm);
  assert.equal(await window.webContents.executeJavaScript(`${element(promptField)}.value`), "Unsaved draft");
  await click(window, `${editor} header button`);
  await click(window, confirmAccept);
  await gone(window, editor);
  assert.equal((await snapshot(window)).tasks.length, 0);
}

async function checkSuccess(window: BrowserWindow, task: ScheduledTaskView): Promise<ScheduledRun> {
  await rowAction(window, task.id, "scheduled-run-now");
  const run = await waitForRun(window, task.id, "succeeded");
  assert.equal(run.trigger, "manual");
  const request = findFixtureRequest(task.prompt);
  assert.ok(request, "execution should hit the local model fixture");
  assert.deepEqual(request.tools.filter((name) => ["write", "edit", "bash", "task", "create_scheduled_task", "manage_scheduled_tasks"].includes(name)), []);
  await rowAction(window, task.id, "scheduled-open-records");
  await textIncludes(window, test("scheduled-run-status"), "执行成功");
  await textIncludes(window, test("scheduled-result"), fixtureOutput);
  await click(window, detailClose);
  await gone(window, test("scheduled-details"));
  return run;
}

async function checkFailureRetry(window: BrowserWindow): Promise<void> {
  const { id } = await create(window, "SCHEDULE_FAIL retry smoke", false);
  await rowAction(window, id, "scheduled-run-now");
  const failure = await waitForRun(window, id, "failed");
  await textIncludes(window, inRow(id, "scheduled-card-status"), "执行失败");
  await click(window, test("scheduled-filter-attention"));
  await scheduledWait(window, `${element(row(id))} && document.querySelectorAll('article[data-testid^="scheduled-task-"]').length === 1`);
  await click(window, test("scheduled-filter-all"));
  await rowAction(window, id, "scheduled-open-records");
  await shown(window, test("scheduled-run-error"));
  await click(window, test("scheduled-retry"));
  const retry = await waitForRun(window, id, "succeeded");
  assert.equal(retry.retryOfRunId, failure.id);
  assert.equal(retry.trigger, "retry");
  const originalRecord = test(`scheduled-record-${failure.id}`);
  await textIncludes(window, test(`scheduled-record-${retry.id}`), "执行成功");
  await click(window, `${originalRecord} button[aria-expanded]`);
  await textIncludes(window, `${originalRecord} ${test("scheduled-run-status")}`, "执行失败");
  await click(window, detailClose);
  await gone(window, test("scheduled-details"));
}

async function waitForFixture(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(predicate(), message);
}

async function checkStop(window: BrowserWindow): Promise<void> {
  const { id } = await create(window, "SCHEDULE_BLOCK stop smoke", false);
  await rowAction(window, id, "scheduled-run-now");
  const active = await waitForRun(window, id, "running");
  await waitForFixture(() => !!findFixtureRequest("SCHEDULE_BLOCK"), "the fixture stream must be open before stop");
  await rowMenu(window, id);
  for (const command of ["scheduled-run-now", "scheduled-edit", "scheduled-delete"]) {
    await shown(window, `${inMenu(id, command)}[aria-disabled=true]`);
  }
  await click(window, inMenu(id, "scheduled-open-records"));
  await click(window, test("scheduled-stop"));
  assert.equal((await waitForRun(window, id, "stopped")).id, active.id);
  await textIncludes(window, test("scheduled-run-status"), "已停止");
  await waitForFixture(blockedStreamClosed, "stop must close the local model stream");
  await click(window, detailClose);
  await gone(window, test("scheduled-details"));
}

const projectName = "Legacy smoke project";
async function createProjectFixture(window: BrowserWindow, cwd: string): Promise<string> {
  const command = { action: "createProject", name: projectName, cwd };
  const projectId = await window.webContents.executeJavaScript(`window.bosagent.workspace(${JSON.stringify(command)}).then(r=>r.namedProjects.find(p=>p.name===${JSON.stringify(projectName)})?.id)`);
  assert.equal(typeof projectId, "string");
  return projectId;
}

async function checkLegacyBinding(window: BrowserWindow, projectId: string, cwd: string): Promise<void> {
  // The editor no longer creates project bindings. Seed one legacy task only;
  // exercise editing and unavailable actions via the real UI.
  const project = { kind: "named", projectId } as const;
  const command = {
    action: "create", name: "Legacy bound task", prompt: "Original legacy instructions",
    schedule: { type: "daily", localTime: "09:00", timeZone: "UTC" }, project, enabled: false,
  } satisfies ScheduledTaskCommand;
  const seeded: ScheduledTaskResult = await window.webContents.executeJavaScript(`window.bosagent.scheduledTasks(${JSON.stringify(command)})`);
  const id = seeded.operation?.taskId;
  assert.ok(id, JSON.stringify(seeded.operation));
  await scheduledReload(window);
  await textIncludes(window, row(id), command.name);
  await rowAction(window, id, "scheduled-edit");
  await assertNoProjectSelector(window);
  assert.equal(await window.webContents.executeJavaScript(`${element(promptField)}.value`), command.prompt);
  const editedPrompt = "Edited legacy instructions";
  await scheduledField(window, promptField, editedPrompt);
  await click(window, test("scheduled-schedule-summary"));
  await click(window, test("scheduled-time"));
  await shown(window, test("scheduled-picker-time-input"));
  await scheduledField(window, test("scheduled-picker-time-input"), "10:15");
  await click(window, test("scheduled-picker-apply"));
  await gone(window, test("scheduled-picker-popover"));
  await click(window, save);
  await gone(window, editor);
  const edited = await taskById(window, id);
  assert.equal(edited.name, command.name);
  assert.equal(edited.prompt, editedPrompt);
  assert.deepEqual(edited.project, project);
  assert.equal(edited.projectUnavailable, false);
  assert.equal(edited.enabled, false);
  assert.deepEqual(edited.schedule, { type: "daily", localTime: "10:15", timeZone: "UTC" });

  // Make only the fixture folder unavailable without changing its project binding.
  const missing = `${cwd}-offline`;
  await rename(cwd, missing);
  await scheduledReload(window);
  const unavailable = await taskById(window, id);
  assert.deepEqual(unavailable.project, project);
  assert.equal(unavailable.projectUnavailable, true);
  await textIncludes(window, inRow(id, "scheduled-card-next"), "项目不可用");
  await rowMenu(window, id);
  await shown(window, `${inMenu(id, "scheduled-run-now")}[aria-disabled=true]`);
  await click(window, inMenu(id, "scheduled-open-records"));
  await shown(window, test("scheduled-record-empty"));
  await shown(window, `${test("scheduled-detail-run")}:disabled`);
  await click(window, detailClose);
  await gone(window, test("scheduled-details"));

  await rename(missing, cwd);
  await scheduledReload(window);
  await rowAction(window, id, "scheduled-edit");
  await assertNoProjectSelector(window);
  await click(window, save);
  await gone(window, editor);
  const recovered = await taskById(window, id);
  assert.deepEqual(recovered.project, project);
  assert.equal(recovered.projectUnavailable, false);
  await rowMenu(window, id);
  await shown(window, `${inMenu(id, "scheduled-run-now")}:not([aria-disabled=true])`);
  key(window, "Escape");
  await gone(window, menu(id));
}

async function deleteTask(window: BrowserWindow, task: ScheduledTaskView, cancel: boolean): Promise<void> {
  await rowAction(window, task.id, "scheduled-delete");
  await textIncludes(window, confirm, task.name);
  await click(window, cancel ? confirmCancel : confirmAccept);
  await gone(window, confirm);
  if (cancel) {
    await shown(window, row(task.id));
  } else {
    await gone(window, row(task.id));
    await shown(window, undo);
    const state = await snapshot(window);
    assert.ok(!state.tasks.some(({ id }) => id === task.id));
    assert.ok(!state.runs.some(({ taskId }) => taskId === task.id));
    assert.ok(state.undoableDeletes.some(({ taskName }) => taskName === task.name));
  }
}

async function undoDelete(window: BrowserWindow, task: ScheduledTaskView, run: ScheduledRun): Promise<void> {
  await click(window, undo);
  await textIncludes(window, row(task.id), task.name);
  await gone(window, undo);
  const state = await snapshot(window);
  assert.deepEqual(state.tasks.find(({ id }) => id === task.id), { ...task, enabled: false, nextRunAt: null });
  assert.deepEqual(state.runs.find(({ id }) => id === run.id), run);
}

type Checkpoint = { task: ScheduledTaskView; run: ScheduledRun; state?: ScheduledTaskResult };
const checkpointFile = (root: string) => join(root, "scheduled-smoke-checkpoint.json");
async function restartCheck(window: BrowserWindow, root: string, projectless: boolean): Promise<void> {
  const before: Checkpoint = JSON.parse(await readFile(checkpointFile(root), "utf8"));
  const actual = await snapshot(window);
  if (projectless) {
    assert.equal(before.state, undefined);
    assert.deepEqual(actual.tasks, [before.task]);
    assert.deepEqual(actual.runs, [before.run]);
  } else {
    assert.ok(before.state);
    assert.deepEqual(actual.tasks, before.state.tasks);
    assert.deepEqual(actual.runs, before.state.runs);
    assert.deepEqual(actual.undoableDeletes, before.state.undoableDeletes);
    await gone(window, row(before.task.id));
    await undoDelete(window, before.task, before.run);
  }
  await rowAction(window, before.task.id, "scheduled-open-records");
  await textIncludes(window, test("scheduled-result"), fixtureOutput);
}

async function firstBoot(window: BrowserWindow, root: string, projectless: boolean): Promise<void> {
  await window.webContents.executeJavaScript("window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}})");
  const cwd = join(root, "workspace");
  const projectId = await createProjectFixture(window, cwd);
  await scheduledReload(window);
  await openPage(window);
  await shown(window, test("scheduled-empty"));
  assert.ok((await snapshot(window)).projects.some(({ ref, available }) => ref.kind === "named" && ref.projectId === projectId && available));
  if (!projectless) await checkDiscard(window);
  const task = await create(window, projectless ? "SCHEDULE_SUCCESS projectless smoke" : "SCHEDULE_SUCCESS lifecycle smoke", true);
  const run = await checkSuccess(window, task);
  if (projectless) {
    await writeFile(checkpointFile(root), JSON.stringify({ task: await taskById(window, task.id), run } satisfies Checkpoint));
    return;
  }

  await rowAction(window, task.id, "scheduled-toggle");
  await scheduledWait(window, `window.bosagent.scheduledTasks({action:'list'}).then(r=>r.tasks.some(t=>t.id===${JSON.stringify(task.id)} && !t.enabled && t.nextRunAt===null))`);
  await click(window, test("scheduled-filter-paused"));
  await shown(window, row(task.id));
  await click(window, test("scheduled-filter-all"));
  await rowAction(window, task.id, "scheduled-toggle");
  await scheduledWait(window, `window.bosagent.scheduledTasks({action:'list'}).then(r=>r.tasks.some(t=>t.id===${JSON.stringify(task.id)} && t.enabled && t.nextRunAt!==null))`);
  await scheduledField(window, test("scheduled-search"), "not a smoke task");
  await shown(window, test("scheduled-no-match"));
  await click(window, test("scheduled-clear-filters"));
  await shown(window, row(task.id));
  await checkFailureRetry(window);
  await checkStop(window);
  await checkLegacyBinding(window, projectId, cwd);

  const saved = await taskById(window, task.id);
  await deleteTask(window, saved, true);
  await deleteTask(window, saved, false);
  await undoDelete(window, saved, run);
  // The restart driver must relaunch within Main's real undo window.
  await deleteTask(window, saved, false);
  await writeFile(checkpointFile(root), JSON.stringify({ task: saved, run, state: await snapshot(window) } satisfies Checkpoint));
}

async function openPage(window: BrowserWindow): Promise<void> {
  await window.webContents.executeJavaScript("window.location.hash='/scheduled'");
  await shown(window, test("scheduled-page"));
}

export async function runScheduledTasksSmoke(
  window: BrowserWindow,
  options: { root: string; shutdown(): Promise<void>; restart?: boolean },
): Promise<void> {
  let status = 1;
  try {
    const projectless = process.env.BOSAGENT_SCHEDULED_PROJECTLESS_SMOKE === "1";
    assert.equal(app.getPath("userData"), options.root, "scheduled smoke must use its isolated data root");
    window.setSize(1440, 900);
    window.show();
    window.focus();
    window.webContents.focus();
    await scheduledWait(window, "document.hasFocus()");
    if (options.restart) {
      await openPage(window);
      await restartCheck(window, options.root, projectless);
      console.log(projectless ? "BOSAGENT_PROJECTLESS_RESTART_OK" : "BOSAGENT_SCHEDULED_RESTART_OK durable=tasks,runs,undo");
    } else {
      await firstBoot(window, options.root, projectless);
      console.log(projectless ? "BOSAGENT_PROJECTLESS_CREATE_RUN_OK" : "BOSAGENT_SCHEDULED_FIRST_BOOT_OK model=local-fixture");
    }
    status = 0;
  } catch (error) {
    console.error("BOSAGENT_SCHEDULED_PROTOTYPE_SMOKE_FAILED", error);
    const artifacts = process.env.BOSAGENT_SCHEDULED_SMOKE_ARTIFACTS;
    if (artifacts) {
      await mkdir(artifacts, { recursive: true });
      await writeFile(join(artifacts, "failure.png"), (await window.capturePage()).toPNG()).catch(() => {});
    }
  } finally {
    await options.shutdown();
    closeScheduledFixture();
    app.exit(status);
  }
}
