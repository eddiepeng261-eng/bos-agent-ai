import assert from "node:assert/strict";
import { app, type BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { prepareNotificationSmokeFixture } from "./notifications/smoke-fixture";
import { submitNativeNotificationScenarios } from "./notifications/native-smoke";
import { createOmpDataPaths } from "./omp/data-paths";
import type { OmpAgentProjection } from "./omp/agent-adapter";
import type {
  NotificationService,
  NotificationBackend,
  SystemNotice,
} from "./notifications/service";
import type { ScheduledTaskService } from "./scheduled-task-service";
import {
  scheduledWait,
  scheduledClick,
  scheduledOpenEditor,
  scheduledField,
} from "./scheduled-tasks-smoke-test";
import { click as clickVisibleControl } from "./scheduled-tasks-smoke-ui";

export const notificationSmokeBackend: NotificationBackend & {
  notices: Array<{
    notice: SystemNotice;
    callbacks: Parameters<NotificationBackend["show"]>[1];
  }>;
  supported: boolean;
  fail: boolean;
} = {
  notices: [],
  supported: true,
  fail: false,
  isSupported() {
    return this.supported;
  },
  show(notice, callbacks) {
    this.notices.push({ notice, callbacks });
    if (this.fail) callbacks.onFailed();
    return { close: () => callbacks.onClosed() };
  },
};
let seed: Awaited<ReturnType<typeof prepareNotificationSmokeFixture>>;
export async function prepareNotificationSmoke(root: string) {
  seed = await prepareNotificationSmokeFixture(root);
}
export async function runNotificationSmoke(
  window: BrowserWindow,
  deps: {
    service: NotificationService;
    projection: OmpAgentProjection;
    scheduledTasks: ScheduledTaskService;
    getWindow(): BrowserWindow | null;
    shutdown(): Promise<void>;
    root: string;
    native: boolean;
  },
) {
  try {
    const service = deps.service,
      projection = deps.projection,
      backend = notificationSmokeBackend;
    // A mock click must simulate OS app activation as well as its callback.
    const activateNotice = (index: number) => {
      app.focus({ steal: true });
      backend.notices.at(index)!.callbacks.onClick();
    };
    const js = (expression: string) =>
      window.webContents.executeJavaScript(expression, true);
    const route = async (path: string) => {
      await js(`location.hash=${JSON.stringify(path)}`);
    };
    const snapshot = async () =>
      (await service.execute({ action: "snapshot" })).snapshot;
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=workspace-root]')",
    );
    await route("/settings/notifications");
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=notification-settings]')",
    );
    for (const key of ["enabled", "sound", "preview", "details"])
      assert.equal(
        await js(
          `(() => { const control = document.querySelector('[data-testid=notifications-${key}]'); return control?.getAttribute('role') === 'switch' ? control.getAttribute('aria-checked') === 'true' : control?.checked; })()`,
        ),
        key !== "sound",
      );
    const executeNotification = service.execute.bind(service);
    let releaseTest!: () => void;
    if (!deps.native) {
      const testGate = new Promise<void>((resolve) => {
        releaseTest = resolve;
      });
      service.execute = async (command) => {
        if (command.action === "test") await testGate;
        return executeNotification(command);
      };
    }
    await scheduledClick(window, "[data-testid=notifications-test]");
    if (!deps.native) {
      assert.equal(
        await js(
          "document.querySelector('[data-testid=notifications-test]').disabled",
        ),
        true,
      );
      await js(
        "document.querySelector('[data-testid=notifications-test]').click()",
      );
      assert.equal(backend.notices.length, 0);
      releaseTest();
    }
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=notification-settings]').textContent.includes('已提交给系统')",
    );
    service.execute = executeNotification;
    if (deps.native) {
      if (await submitNativeNotificationScenarios(window, service, projection, seed)) {
        await deps.shutdown();
        app.exit(0);
      }
      return;
    }
    assert.equal(backend.notices.length, 1);
    assert.equal(backend.notices[0].notice.silent, true);
    activateNotice(0);
    await scheduledWait(
      window,
      "document.activeElement?.id==='notification-settings'",
    );
    await scheduledClick(window, "[data-testid=notifications-sound]");
    await snapshot();
    await scheduledClick(window, "[data-testid=notifications-preview]");
    assert.equal((await snapshot()).preferences.preview, false);
    await scheduledClick(window, "[data-testid=notifications-preview]");
    assert.equal((await snapshot()).preferences.preview, true);
    await scheduledClick(window, "[data-testid=notifications-details]");
    assert.equal((await snapshot()).preferences.details, false);
    await scheduledClick(window, "[data-testid=notifications-details]");
    assert.equal((await snapshot()).preferences.details, true);
    window.hide();
    projection.begin(seed.sessionId, "agent", "fixture");
    projection.ingest({
      sessionId: seed.sessionId,
      type: "runtime.ui-request",
      requestId: "notification-fixture",
      method: "input",
      title: "Notification input",
    });
    await new Promise((resolve) => setTimeout(resolve, 650));
    await snapshot();
    assert.equal(backend.notices.length, 2);
    assert.equal(backend.notices[1].notice.silent, false);
    assert.equal(backend.notices[1].notice.body, "Notification input");
    activateNotice(1);
    await scheduledWait(
      window,
      `location.hash==='#/' && document.body.textContent.includes('Notification input')`,
    );
    assert.equal(
      projection.state(seed.sessionId).ui.length,
      1,
      "click must not resolve the request",
    );
    projection.ingest({
      sessionId: seed.sessionId,
      type: "runtime.ui-cancel",
      requestId: "notification-fixture",
    });
    window.hide();
    projection.ingest({
      sessionId: seed.sessionId,
      type: "runtime.message",
      role: "assistant",
      phase: "end",
      messageId: randomUUID(),
      text: "**Visible final result**",
      finalReply: true,
    });
    projection.ingest({ sessionId: seed.sessionId, type: "runtime.settled" });
    await snapshot();
    assert.equal(backend.notices.length, 3);
    assert.ok(backend.notices[2].notice.body.includes("Visible final result"));
    activateNotice(2);
    await scheduledWait(window, "location.hash==='#/'");
    await scheduledWait(
      window,
      "window.bosagent.notifications({action:'snapshot'}).then(r=>r.snapshot.unread.length===0)",
    );
    // The pending click survives destroying and recreating the renderer.
    window.hide();
    projection.begin(seed.sessionId, "ask", "fixture");
    projection.failStart(seed.sessionId, "Fixture private error");
    await snapshot();
    assert.equal(backend.notices.length, 4);
    assert.ok(!backend.notices[3].notice.body.includes("private"));
    window.destroy();
    activateNotice(3);
    for (
      let n = 0;
      n < 200 &&
      (!deps.getWindow() || deps.getWindow()!.webContents.isLoading());
      n++
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    window = deps.getWindow()!;
    assert.ok(window);
    await scheduledWait(
      window,
      "location.hash==='#/' && document.querySelector('[data-testid=workspace-root]')",
    );
    await scheduledWait(
      window,
      "window.bosagent.notifications({action:'snapshot'}).then(r=>!r.snapshot.pendingActivation)",
    );
    // A retained Chat draft must not hide the Work session that is actually visible.
    await scheduledClick(window, "[data-testid=workspace-mode-chat]");
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=new-chat]')",
    );
    await scheduledClick(window, "[data-testid=new-chat]");
    await scheduledClick(window, "[data-testid=workspace-mode-work]");
    window.hide();
    projection.begin(seed.sessionId, "ask", "fixture");
    projection.failStart(seed.sessionId, "Fixture cross-mode error");
    await snapshot();
    assert.ok(
      (await snapshot()).unread.some(
        (entry) =>
          entry.target.kind === "session" &&
          entry.target.sessionId === seed.sessionId,
      ),
    );
    activateNotice(-1);
    await scheduledWait(
      window,
      "window.bosagent.notifications({action:'snapshot'}).then(r=>!r.snapshot.pendingActivation && !r.snapshot.unread.some(e=>e.target.kind==='session'))",
    );
    // Exact old scheduled result; editing must guard external navigation.
    window.hide();
    service.observeScheduled({
      task: seed.task,
      run: seed.runs[0],
      policy: "all",
      reason: "finished",
    });
    await snapshot();
    activateNotice(-1);
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=scheduled-result]')?.textContent==='OLD_RESULT'",
    );
    assert.equal(
      await js(
        "document.querySelector('[data-testid=scheduled-record-select]').value",
      ),
      seed.runs[0].id,
    );
    await scheduledWait(
      window,
      "window.bosagent.notifications({action:'snapshot'}).then(r=>!r.snapshot.pendingActivation)",
    );
    await js("location.hash='#/'");
    await scheduledWait(
      window,
      "!document.querySelector('[data-testid=scheduled-result]')",
    );
    await js("location.hash='#/scheduled'");
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=scheduled-page]')",
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(
      await js("!!document.querySelector('[data-testid=scheduled-details]')"),
      false,
    );
    await scheduledOpenEditor(window);
    await scheduledField(
      window,
      "[data-testid=scheduled-name]",
      "Keep this draft",
    );
    window.hide();
    projection.begin(seed.sessionId, "agent", "fixture");
    projection.ingest({ sessionId: seed.sessionId, type: "runtime.settled" });
    await snapshot();
    activateNotice(-1);
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=scheduled-confirm]')",
    );
    await js(
      "document.querySelector('[data-testid=scheduled-confirm] footer button').click()",
    );
    assert.equal(
      await js("document.querySelector('[data-testid=scheduled-name]').value"),
      "Keep this draft",
    );
    assert.ok((await snapshot()).pendingActivation);
    window.hide();
    projection.begin(seed.sessionId, "agent", "fixture");
    projection.ingest({ sessionId: seed.sessionId, type: "runtime.settled" });
    await snapshot();
    activateNotice(-1);
    await scheduledClick(window, "[data-testid=scheduled-confirm-accept]");
    await scheduledWait(
      window,
      "location.hash==='#/' && !document.querySelector('[data-testid=scheduled-editor]')",
    );
    // Notification navigation waits for an in-flight save before leaving the editor.
    await route("/scheduled");
    const rowMenu = `[data-testid=scheduled-task-${seed.task.id}] [data-testid=scheduled-more]`;
    const taskMenu = `[data-testid=scheduled-menu-${seed.task.id}]`;
    await clickVisibleControl(window, rowMenu);
    await clickVisibleControl(window, `${taskMenu} [data-testid=scheduled-edit]`);
    const executeScheduled = deps.scheduledTasks.execute.bind(
      deps.scheduledTasks,
    );
    let releaseSave!: () => void,
      enteredSave = false;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    deps.scheduledTasks.execute = async (command) => {
      if (command.action === "update") {
        enteredSave = true;
        await saveGate;
      }
      return executeScheduled(command);
    };
    await scheduledClick(window, "[data-testid=scheduled-save]");
    while (!enteredSave) await new Promise((resolve) => setTimeout(resolve, 5));
    window.hide();
    projection.begin(seed.sessionId, "agent", "fixture");
    projection.ingest({ sessionId: seed.sessionId, type: "runtime.settled" });
    await snapshot();
    activateNotice(-1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await js("location.hash"), "#/scheduled");
    assert.equal(
      await js("!!document.querySelector('[data-testid=scheduled-editor]')"),
      true,
    );
    assert.ok((await snapshot()).pendingActivation);
    releaseSave();
    await scheduledWait(
      window,
      "location.hash==='#/' && !document.querySelector('[data-testid=scheduled-editor]')",
    );
    deps.scheduledTasks.execute = executeScheduled;
    // A retained notice whose list response no longer contains the target must show a visible explanation.
    await route("/scheduled");
    await clickVisibleControl(window, rowMenu);
    await clickVisibleControl(window, `${taskMenu} [data-testid=scheduled-open-records]`);
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=scheduled-result]')?.textContent==='NEW_RESULT'",
    );
    deps.scheduledTasks.execute = async (command) => {
      const result = await executeScheduled(command);
      return command.action === "list"
        ? { ...result, tasks: [], runs: [] }
        : result;
    };
    window.hide();
    service.observeScheduled({
      task: seed.task,
      run: seed.runs[1],
      policy: "all",
      reason: "finished",
    });
    await snapshot();
    activateNotice(-1);
    await scheduledWait(
      window,
      "location.hash==='#/scheduled' && window.bosagent.notifications({action:'snapshot'}).then(r=>!r.snapshot.pendingActivation)",
    );
    assert.equal(
      await js(
        "[...document.querySelectorAll('[role=alert]')].some(e=>e.textContent.includes('此通知对应的会话或运行记录已不可用'))",
      ),
      true,
    );
    deps.scheduledTasks.execute = executeScheduled;

    await route("/settings/notifications");
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=notification-settings]')",
    );
    backend.supported = false;
    await scheduledClick(window, "[data-testid=notifications-test]");
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=notification-settings]').textContent.includes('不支持')",
    );
    backend.supported = true;
    backend.fail = true;
    await scheduledClick(window, "[data-testid=notifications-test]");
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=notification-settings]').textContent.includes('发送失败')",
    );
    backend.fail = false;
    window.hide();
    projection.begin(seed.archivedId, "ask", "fixture");
    projection.ingest({ sessionId: seed.archivedId, type: "runtime.settled" });
    await snapshot();
    activateNotice(-1);
    await scheduledWait(
      window,
      "location.hash==='#/settings/archived' && document.activeElement?.tagName==='LI' && document.activeElement.textContent.includes('此会话已归档')",
    );
    assert.ok(
      (await snapshot()).unread.some(
        (entry) =>
          entry.target.kind === "session" &&
          entry.target.sessionId === seed.archivedId,
      ),
      "archived metadata is not read history",
    );
    await route("/");
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=workspace-root]')",
    );
    window.hide();
    projection.begin(seed.otherSessionId, "ask", "fixture");
    projection.failStart(seed.otherSessionId, "Private fixture");
    await snapshot();
    window.show();
    window.focus();
    await scheduledWait(
      window,
      `document.querySelector('span[aria-label="1 条未读结果"] > span > span')`,
    );
    // Saved preferences and UI theme colors are checked in the actual Electron renderer.
    const colors: string[] = [];
    for (const theme of ["light", "dark"]) {
      await js(
        `window.bosagent.workspace({action:'setTheme',theme:${JSON.stringify(theme)}})`,
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
      colors.push(
        await js(
          "getComputedStyle(document.querySelector('[data-testid=workspace-root]')).backgroundColor",
        ),
      );
      const dotColor = await js(
        `getComputedStyle(document.querySelector('span[aria-label="1 条未读结果"] > span > span')).backgroundColor`,
      );
      assert.ok(
        !["rgba(0, 0, 0, 0)", "transparent", colors.at(-1)].includes(dotColor),
      );
      const captureRoot =
        process.env.BOSAGENT_NOTIFICATION_SCREENSHOTS_DIR ??
        join(deps.root, "captures");
      await mkdir(captureRoot, { recursive: true });
      await writeFile(
        join(captureRoot, theme + ".png"),
        (await window.webContents.capturePage()).toPNG(),
      );
    }
    assert.notEqual(colors[0], colors[1]);
    await route("/settings/notifications");
    await scheduledWait(
      window,
      "document.querySelector('[data-testid=notifications-preview]')",
    );
    const notificationFile = join(
      (await createOmpDataPaths(deps.root)).hostRoot,
      "notifications.json",
    );
    await rename(notificationFile, notificationFile + ".smoke-backup");
    await mkdir(notificationFile);
    try {
      const oldValue = await js(
        "document.querySelector('[data-testid=notifications-preview]').checked",
      );
      await scheduledClick(window, "[data-testid=notifications-preview]");
      await scheduledWait(
        window,
        "document.querySelector('[data-testid=notification-settings]').textContent.includes('保存失败') && !document.querySelector('[data-testid=notifications-test]').disabled",
      );
      assert.equal(
        await js(
          "document.querySelector('[data-testid=notifications-preview]').checked",
        ),
        oldValue,
      );
    } finally {
      await rm(notificationFile, { recursive: true });
      await rename(notificationFile + ".smoke-backup", notificationFile);
    }

    process.stdout.write(
      "BOSAGENT_NOTIFICATION_SMOKE_OK: settings, waiting, completed, failed, recreated-window, exact-run, dirty-guard, theme, unsupported, failed-backend\n",
    );
    await deps.shutdown();
    app.exit(0);
  } catch (error) {
    process.stderr.write(
      `BOSAGENT_NOTIFICATION_SMOKE_FAILED: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
    await deps.shutdown();
    app.exit(1);
  }
}
