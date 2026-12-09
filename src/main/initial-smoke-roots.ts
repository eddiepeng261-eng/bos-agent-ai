import { app } from "electron";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { UiParitySmokeProfile } from "./smoke-test.js";

const UI_PARITY_PROFILES: readonly UiParitySmokeProfile[] = [
  "usage",
  "welcome",
  "project-edit",
  "workspace",
  "sessions",
  "theme",
  "files",
  "approvals",
  "queue",
  "review",
  "settings",
];

const DOCTOR_SMOKE_MODES = new Set([
  "capture",
  "restart",
  "onboarding",
  "entries",
]);

const DIAGNOSTICS_WORKFLOW_SMOKE_MODES = new Set([
  "bundle",
  "restart",
  "triage",
  "onboarding",
  "quick-save",
  "quick-upload",
]);

function argValue(prefix: string): string | undefined {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match?.slice(prefix.length);
}

function createTempSmokeRoot(
  prefix: string,
  options: { cleanup?: boolean; sessionData?: boolean } = {},
): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  app.setPath("userData", root);
  if (options.sessionData) app.setPath("sessionData", root);
  if (options.cleanup !== false) {
    process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  }
  return root;
}

/** Set up all smoke userData roots in their original order before app initialization. */
export function prepareInitialSmokeRoots() {
  const notificationSmokeNative = process.argv.includes(
    "--notification-smoke-native",
  );
  const notificationSmokeRoot =
    process.argv.includes("--notification-smoke-test") ||
    notificationSmokeNative
      ? createTempSmokeRoot("bosagent-notification-smoke-")
      : undefined;

  const realModelSmokeRoot = process.argv.includes("--real-model-smoke")
    ? mkdtempSync(join(tmpdir(), "bosagent-real-model-smoke-"))
    : undefined;

  const browserSmokeScale = argValue("--browser-smoke-scale=");
  if (
    process.argv.includes("--browser-smoke-test") &&
    ["1", "2"].includes(browserSmokeScale ?? "")
  ) {
    app.commandLine.appendSwitch(
      "force-device-scale-factor",
      browserSmokeScale!,
    );
  }
  const browserSmokeRoot = process.argv.includes("--browser-smoke-test")
    ? createTempSmokeRoot("bosagent-browser-smoke-")
    : undefined;

  const scheduledRestartRoot = argValue("--scheduled-tasks-smoke-restart=");
  const scheduledDriverRoot = process.env.BOSAGENT_SCHEDULED_SMOKE_ROOT;
  const scheduledSmokeRoot =
    scheduledRestartRoot ||
    (process.argv.includes("--scheduled-tasks-smoke-test")
      ? scheduledDriverRoot ||
        mkdtempSync(join(tmpdir(), "bosagent-scheduled-smoke-"))
      : undefined);
  if (scheduledSmokeRoot) {
    app.setPath("userData", scheduledSmokeRoot);
    if (!scheduledRestartRoot && !scheduledDriverRoot) {
      process.on("exit", () =>
        rmSync(scheduledSmokeRoot, { recursive: true, force: true }),
      );
    }
  }

  const task6dSmokeRoot = process.argv.includes("--task6d-smoke-test")
    ? createTempSmokeRoot("bosagent-task6d-smoke-")
    : undefined;

  if (realModelSmokeRoot) {
    app.setPath("userData", realModelSmokeRoot);
    process.on("exit", () =>
      rmSync(realModelSmokeRoot, { recursive: true, force: true }),
    );
  }

  const credentialSmokeRoot = process.argv.includes("--credential-smoke-test")
    ? createTempSmokeRoot("bosagent-credential-smoke-", { cleanup: false })
    : undefined;

  const mcpSmokeRoot = process.argv.includes("--mcp-smoke-test")
    ? createTempSmokeRoot("bosagent-mcp-smoke-")
    : undefined;

  const subagentSmokeRoot = process.argv.includes("--subagent-smoke-test")
    ? createTempSmokeRoot("bosagent-subagent-smoke-")
    : undefined;

  const uiParityProfile = UI_PARITY_PROFILES.find((profile) =>
    process.argv.includes(`--ui-parity-smoke=${profile}`),
  );
  const uiParitySmokeRoot = uiParityProfile
    ? createTempSmokeRoot("bosagent-ui-parity-smoke-")
    : undefined;
  if (uiParitySmokeRoot && uiParityProfile === "files") {
    const fixture = join(uiParitySmokeRoot, "file-query-project");
    mkdirSync(join(fixture, "nested-folder"), { recursive: true });
    writeFileSync(
      join(fixture, "real-ipc-file.txt"),
      "Real Main/preload filesystem fixture",
    );
    writeFileSync(
      join(fixture, "nested-folder", "real-ipc-nested-file.txt"),
      "Nested Main/preload filesystem fixture",
    );
  }
  if (
    uiParitySmokeRoot &&
    (uiParityProfile === "workspace" || uiParityProfile === "theme")
  ) {
    const hostRoot = join(uiParitySmokeRoot, "host");
    mkdirSync(hostRoot, { recursive: true });
    writeFileSync(
      join(hostRoot, "desktop.json"),
      JSON.stringify({
        version: 1,
        onboarding: { completed: false, step: "welcome" },
        theme: uiParityProfile === "theme" ? "dark" : "light",
      }),
    );
  }

  const diagnosticsDesktopMode = argValue("--diagnostics-desktop-gate=");
  if (
    diagnosticsDesktopMode !== undefined &&
    !["on", "off"].includes(diagnosticsDesktopMode)
  ) {
    throw new Error("diagnostics desktop gate requires on or off");
  }
  let diagnosticsDesktopRoot: string | undefined;
  if (diagnosticsDesktopMode) {
    diagnosticsDesktopRoot = mkdtempSync(
      join(tmpdir(), "bosagent-diagnostics-desktop-"),
    );
    app.setPath("userData", diagnosticsDesktopRoot);
    // The driver owns cleanup only after Electron/Chromium have exited.
    console.log(
      "BOSAGENT_DIAGNOSTICS_DESKTOP_ROOT:" +
        JSON.stringify(diagnosticsDesktopRoot),
    );
  }

  const doctorSmokeMode = argValue("--doctor-smoke=");
  let doctorSmokeRoot: string | undefined;
  if (doctorSmokeMode !== undefined) {
    if (!DOCTOR_SMOKE_MODES.has(doctorSmokeMode)) {
      throw new Error(`unsupported doctor smoke mode: ${doctorSmokeMode}`);
    }
    const root = process.env.BOSAGENT_DOCTOR_SMOKE_ROOT;
    if (!root) throw new Error("BOSAGENT_DOCTOR_SMOKE_ROOT is required");
    doctorSmokeRoot = root;
    mkdirSync(doctorSmokeRoot, { recursive: true, mode: 0o700 });
    app.setPath("userData", doctorSmokeRoot);
    app.setPath("sessionData", doctorSmokeRoot);
  }

  const diagnosticsWorkflowSmokeMode = argValue(
    "--diagnostics-workflow-smoke=",
  );
  let diagnosticsWorkflowSmokeRoot: string | undefined;
  if (diagnosticsWorkflowSmokeMode !== undefined) {
    if (!DIAGNOSTICS_WORKFLOW_SMOKE_MODES.has(diagnosticsWorkflowSmokeMode)) {
      throw new Error("unsupported diagnostics workflow smoke mode");
    }
    const root = process.env.BOSAGENT_DIAGNOSTICS_WORKFLOW_SMOKE_ROOT;
    if (!root || !isAbsolute(root)) {
      throw new Error(
        "BOSAGENT_DIAGNOSTICS_WORKFLOW_SMOKE_ROOT must be an absolute path",
      );
    }
    if (resolve(root) === resolve(app.getPath("userData"))) {
      throw new Error("must not use the normal application profile");
    }
    diagnosticsWorkflowSmokeRoot = root;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    app.setPath("userData", root);
    app.setPath("sessionData", root);
  }

  const chatSmokeRoot = process.argv.includes("--chat-smoke-test")
    ? createTempSmokeRoot("bosagent-chat-smoke-")
    : undefined;

  const windowLifecycleSmokeRoot = process.argv.includes(
    "--window-lifecycle-smoke-test",
  )
    ? process.env.BOSAGENT_WINDOW_LIFECYCLE_SMOKE_ROOT
    : undefined;
  if (
    process.argv.includes("--window-lifecycle-smoke-test") &&
    !windowLifecycleSmokeRoot
  ) {
    throw new Error(
      "BOSAGENT_WINDOW_LIFECYCLE_SMOKE_ROOT must name an isolated directory",
    );
  }
  if (windowLifecycleSmokeRoot) {
    app.setPath("userData", windowLifecycleSmokeRoot);
    app.setPath("sessionData", windowLifecycleSmokeRoot);
  }

  const isSmokeTest =
    Boolean(diagnosticsWorkflowSmokeRoot) ||
    Boolean(doctorSmokeRoot) ||
    Boolean(diagnosticsDesktopRoot) ||
    Boolean(notificationSmokeRoot) ||
    Boolean(scheduledSmokeRoot) ||
    Boolean(chatSmokeRoot) ||
    Boolean(windowLifecycleSmokeRoot) ||
    process.argv.includes("--smoke-test") ||
    Boolean(credentialSmokeRoot) ||
    Boolean(uiParityProfile) ||
    Boolean(realModelSmokeRoot) ||
    Boolean(mcpSmokeRoot) ||
    Boolean(subagentSmokeRoot) ||
    Boolean(task6dSmokeRoot) ||
    Boolean(browserSmokeRoot);

  return {
    notificationSmokeNative,
    notificationSmokeRoot,
    realModelSmokeRoot,
    browserSmokeRoot,
    scheduledRestartRoot,
    scheduledSmokeRoot,
    task6dSmokeRoot,
    credentialSmokeRoot,
    mcpSmokeRoot,
    subagentSmokeRoot,
    uiParityProfile,
    uiParitySmokeRoot,
    diagnosticsDesktopMode,
    diagnosticsDesktopRoot,
    doctorSmokeMode,
    doctorSmokeRoot,
    diagnosticsWorkflowSmokeMode,
    diagnosticsWorkflowSmokeRoot,
    chatSmokeRoot,
    windowLifecycleSmokeRoot,
    isSmokeTest,
  };
}

export type DesktopStartupProfile = ReturnType<typeof prepareInitialSmokeRoots>;
