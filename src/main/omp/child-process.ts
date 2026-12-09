import { projectSourcesPrompt } from "./project-sources";
import { privateDaemonEnvironment, ownPrivateDaemon } from "./private-daemon";
import { WORKSPACE_OUTPUT_POLICY } from "./workspace-policy";
import { LOCAL_FILE_READ_POLICY } from "./local-read-policy";
import { MCP_ACCESS_POLICY } from "./mcp-policy";
import { APPROVAL_DENIAL_POLICY } from "./approval-review-policy";
import { figmaProcessBinding } from "./figma-process-binding.js";
import { cuaProcessBinding } from "./cua-process-binding.js";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { dirname, isAbsolute, join } from "node:path";
import { ompPermissionArgs } from "./permission-policy.mjs";
import type { OmpSessionOptions } from "./process-manager.js";
import { MACOS_SANDBOX_EXEC } from "./macos-seatbelt.js";
import { ompModelSelectionSchema } from "../../shared/omp-connections.js";
import { isImageGeneratorModel } from "../../shared/image-model.js";
import { PLAN_SYSTEM_PROMPT } from "../../shared/plan.js";
import { AGENT_IDENTITY_PROMPT } from "../../shared/agent-identity.js";
import {
  expertAppendSystemPrompt,
  expertSnapshotSchema,
} from "../../shared/experts.js";
import { writeAtomicFile } from "../../infrastructure/atomic-file.js";
import { CHAT_SYSTEM_PROMPT } from "./chat-runtime.js";
import { desktopAgentPolicy } from "../computer-use/agent-policy.js";
import {
  clearImageModelRole,
  ensureGenerateImageEnabled,
  ensureImageModelRole,
} from "./generate-image-settings.js";
import { ensureTodoRemindersDisabled } from "./todo-reminder-settings.js";
import { proxyRuntimeEnv } from "./proxy-config.js";
import { prepareProjectStorage } from "./project-storage.js";
import { globalMemoryProcessBinding } from "./global-memory-process-binding";

// OpenAI-compatible reasoning models can legitimately stay silent while the
// provider is still thinking. The bundled OMP catalog gives known slow
// reasoning models a 600s floor, but BosAgent's private custom-model catalog
// only stores id/name and therefore cannot carry that per-model metadata.
// Keep the watchdog enabled while matching that supported slow-model floor.
const OPENAI_STREAM_IDLE_TIMEOUT_MS = String(10 * 60 * 1000);

/** Host-owned environment keys a session must never be able to inject. */
export const HOST_ONLY_ENV_KEYS: readonly string[] = Object.freeze([
  "BOSAGENT_GLOBAL_MEMORY_URL", "BOSAGENT_GLOBAL_MEMORY_TOKEN", "BOSAGENT_GLOBAL_MEMORY_SESSION_DIRECTORY", "BOSAGENT_GLOBAL_MEMORY_RECALL_ONLY",
  "BOSAGENT_PROJECT_MEMORY_ROOT", "BOSAGENT_PROJECT_MEMORY_ID",
  "BOSAGENT_WORK_MEMORY_DEFAULT",
  "BOSAGENT_PROJECT_RENAME_URL",
  "BOSAGENT_PROJECT_RENAME_TOKEN",
  "BOSAGENT_PROJECT_RENAME_SESSION_DIRECTORY",
  "BOSAGENT_REFERENCE_URL", "BOSAGENT_REFERENCE_TOKEN", "BOSAGENT_REFERENCE_DIRECTORY",
  "BOSAGENT_FIGMA_TOOL_URL",
  "BOSAGENT_FIGMA_TOOL_TOKEN",
  "BOSAGENT_FIGMA_SESSION_DIRECTORY",
  "BOSAGENT_MCP_CREATE_URL",
  "BOSAGENT_MCP_CREATE_TOKEN",
  "BOSAGENT_MCP_CREATE_SESSION_DIRECTORY",
  "BOSAGENT_SKILLS_URL", "BOSAGENT_SKILLS_TOKEN", "BOSAGENT_SKILLS_SESSION_DIRECTORY",
  "BOSAGENT_SCHEDULED_TOOL_URL",
  "BOSAGENT_SCHEDULED_TOOL_TOKEN",
  "BOSAGENT_SCHEDULED_SESSION_DIRECTORY",
  "BOSAGENT_OMP_SCHEDULED_EXTENSION",
  "BOSAGENT_OMP_CHAT_TASK_EXTENSION",
  "BOSAGENT_HOST_HOME",
  "BOSAGENT_DIRECT_IMAGE_MODEL",
  "BOSAGENT_OMP_HOST_SHELL_EXTENSION",
  "BOSAGENT_SCOPED_COMMAND_URL", "BOSAGENT_SCOPED_COMMAND_TOKEN", "BOSAGENT_SCOPED_COMMAND_SESSION_DIRECTORY",
  "BOSAGENT_CUA_TOOL_URL", "BOSAGENT_CUA_TOOL_TOKEN", "BOSAGENT_CUA_SESSION_DIRECTORY",
  "BOSAGENT_CUA_EXCLUSIVE",
]);

export interface OmpSpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdio: ["pipe", "pipe", "pipe"];
  windowsHide: boolean;
}

export function spawnOmpProcess(
  bunPath: string,
  ompCliPath: string,
  session: OmpSessionOptions,
): ChildProcess {
  if (
    session.kind === "chat" &&
    (session.permissionProfile !== "ask" || session.expertContext)
  )
    throw new Error("Chat sessions must use Ask without expert context");
  if (
    ![
      bunPath,
      ompCliPath,
      session.cwd,
      session.ompConfigDirectory,
      session.sessionDirectory,
    ].every(isAbsolute)
  )
    throw new Error("OMP process paths must be absolute");
  if (session.kind !== "chat") {
    ensureGenerateImageEnabled(session.ompConfigDirectory);
    if (session.imageModelSelector)
      ensureImageModelRole(session.ompConfigDirectory, session.imageModelSelector);
    else clearImageModelRole(session.ompConfigDirectory);
    // Stop must stay stopped: OMP's stop-time todo reminder would otherwise
    // start a fresh turn whenever the user stops with unfinished todos.
    ensureTodoRemindersDisabled(session.ompConfigDirectory);
  }
  const runtimeRoot = dirname(session.ompConfigDirectory);
  const inherited: NodeJS.ProcessEnv = {};
  for (const key of [
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "USER",
    "LOGNAME",
    "SHELL",
    "PATH",
    "SystemRoot",
    "WINDIR",
  ]) {
    if (process.env[key] !== undefined) inherited[key] = process.env[key];
  }
  const env: NodeJS.ProcessEnv = {
    ...inherited,
    ...session.environment,
    // Committed proxy preferences override session values and keep loopback direct.
    ...proxyRuntimeEnv(),
    // OMP's config root and secondary provider discovery use HOME independently
    // of PI_CODING_AGENT_DIR. Keep both inside the fresh application data root.
    HOME: runtimeRoot,
    USERPROFILE: runtimeRoot,
    PI_CONFIG_DIR: ".",
    // Bosagent's explicit Doctor flow owns feedback. Upstream auto-QA must not
    // add reporting/consent/network work to a failed user operation.
    PI_AUTO_QA: "0",
    PI_AUTO_QA_PUSH: "0",
    PI_CODING_AGENT_DIR: session.ompConfigDirectory,
    XDG_CONFIG_HOME: session.ompConfigDirectory,
    XDG_CACHE_HOME: join(runtimeRoot, "cache"),
    XDG_DATA_HOME: join(runtimeRoot, "data"),
    XDG_STATE_HOME: join(runtimeRoot, "state"),
    BOSAGENT_PERMISSION_PROFILE: session.permissionProfile,
    BOSAGENT_SESSION_KIND: session.kind ?? "work",
    BOSAGENT_AUTO_TITLE: session.autoTitle ? "1" : "0",
    BOSAGENT_BOUND_WORKSPACE: session.kind === "chat" ? "" : session.sandboxSourceCwd ?? session.cwd,
    BOSAGENT_WORKSPACE_MISSING: session.workspaceMissing ? "1" : "0",
    BOSAGENT_OMP_WORKSPACE_EXTENSION: session.kind === "chat" ? "" : join(dirname(bunPath), "..", "scripts", "omp-workspace-extension.ts"),
    BOSAGENT_OMP_PLUGIN_ROOT: join(runtimeRoot, "plugins"),
    PI_OPENAI_STREAM_IDLE_TIMEOUT_MS: OPENAI_STREAM_IDLE_TIMEOUT_MS,
  };
  if (session.executionSandbox?.kind === "macos-seatbelt") {
    if (process.platform !== "darwin")
      throw new Error("macOS Seatbelt is unavailable on this platform");
    if (!session.executionSandbox.profilePath)
      throw new Error("macOS Seatbelt profile was not prepared");
    const tempDirectory = session.executionSandbox.tempDirectory;
    if (!tempDirectory || !isAbsolute(tempDirectory))
      throw new Error("macOS Seatbelt temp directory is invalid");
    env.TMPDIR = tempDirectory;
    env.TMP = tempDirectory;
    env.TEMP = tempDirectory;
    // Shell HOME points at the desktop user, but common package managers must
    // use the writable application cache when running under Seatbelt.
    env.npm_config_cache = join(runtimeRoot, "cache", "npm");
    env.YARN_CACHE_FOLDER = join(runtimeRoot, "cache", "yarn");
    env.PIP_CACHE_DIR = join(runtimeRoot, "cache", "pip");
  }
  // Session-supplied environment cannot inject host capabilities. In particular
  // BOSAGENT_CUA_EXCLUSIVE is host-owned: a session must not be able to forge it.
  for (const key of HOST_ONLY_ENV_KEYS) delete env[key];
  const daemonDirectory = privateDaemonEnvironment(
    env,
    session.sessionDirectory,
    session.executionSandbox?.privateDaemonDirectory,
  );
  const projectStorage = prepareProjectStorage(session);
  const globalMemoryArgs = globalMemoryProcessBinding(bunPath, session, env);
  if (projectStorage.memory) {
    env.BOSAGENT_PROJECT_MEMORY_ROOT = projectStorage.memory.root;
    env.BOSAGENT_PROJECT_MEMORY_ID = projectStorage.memory.folderId;
    env.BOSAGENT_WORK_MEMORY_DEFAULT = "mnemopi";
  }
  // Work shells resolve ordinary user paths against the host HOME. OMP's own
  // global HOME stays private; the sandbox only bounds writes and network.
  const hostHome =
    session.kind !== "chat" && session.permissionProfile === "default" &&
      (session.sandboxMode === "danger-full-access" || session.executionSandbox?.kind === "macos-seatbelt")
      ? process.platform === "win32"
        ? (process.env.USERPROFILE ?? process.env.HOME)
        : process.env.HOME
      : undefined;
  const hostShellArgs: string[] = [];
  if (hostHome && isAbsolute(hostHome)) {
    env.BOSAGENT_HOST_HOME = hostHome;
    env.BOSAGENT_OMP_HOST_SHELL_EXTENSION = join(
      dirname(bunPath),
      "..",
      "scripts",
      "omp-host-shell-extension.ts",
    );
    hostShellArgs.push("--extension", env.BOSAGENT_OMP_HOST_SHELL_EXTENSION);
  }
  const renameArgs: string[] = [];
  const scopedArgs: string[] = [];
  if (session.kind !== "chat" && session.permissionProfile === "default" && session.sandboxMode !== "read-only" &&
      session.sandboxMode !== "danger-full-access" && session.executionSandbox?.kind === "macos-seatbelt" && session.scopedCommandBinding) {
    env.BOSAGENT_SCOPED_COMMAND_URL = session.scopedCommandBinding.url;
    env.BOSAGENT_SCOPED_COMMAND_TOKEN = session.scopedCommandBinding.token;
    env.BOSAGENT_SCOPED_COMMAND_SESSION_DIRECTORY = session.sessionDirectory;
    scopedArgs.push("--extension", join(dirname(bunPath), "..", "scripts", "omp-scoped-command-extension.ts"));
  }
  if (session.kind !== "chat" && session.permissionProfile === "default" && session.sandboxMode !== "read-only" && session.projectRenameBinding) {
    env.BOSAGENT_PROJECT_RENAME_URL = session.projectRenameBinding.url;
    env.BOSAGENT_PROJECT_RENAME_TOKEN = session.projectRenameBinding.token;
    env.BOSAGENT_PROJECT_RENAME_SESSION_DIRECTORY = session.sessionDirectory;
    renameArgs.push("--extension", join(dirname(bunPath), "..", "scripts", "omp-project-rename-extension.ts"));
  }
  const scheduledArgs: string[] = [];
  if (session.permissionProfile === "default" && session.scheduledToolBinding) {
    env.BOSAGENT_SCHEDULED_TOOL_URL = session.scheduledToolBinding.url;
    env.BOSAGENT_SCHEDULED_TOOL_TOKEN = session.scheduledToolBinding.token;
    env.BOSAGENT_SCHEDULED_SESSION_DIRECTORY = session.sessionDirectory;
    env.BOSAGENT_OMP_SCHEDULED_EXTENSION = join(
      dirname(bunPath),
      "..",
      "scripts",
      "omp-scheduled-extension.ts",
    );
    scheduledArgs.push("--extension", env.BOSAGENT_OMP_SCHEDULED_EXTENSION);
  }
  const selection =
    session.modelSelection &&
    ompModelSelectionSchema.parse(session.modelSelection);
  const modelArgs = selection
    ? selection.provider === "bos-official"
      ? ["--model", `${selection.provider}/${selection.modelId}`]
      : ["--provider", selection.provider, "--model", selection.modelId]
    : [];
  if (selection && isImageGeneratorModel(selection.modelId)) {
    if (!env.BOSAGENT_MODEL_GATEWAY_URL)
      throw new Error("当前模型的生图接口尚未接入。");
    env.BOSAGENT_DIRECT_IMAGE_MODEL = selection.modelId;
  }
  const gatewayArgs = ["--extension", join(dirname(bunPath), "..", "scripts", "omp-model-gateway-extension.ts")];
  let prompt = session.permissionProfile === "plan"
    ? PLAN_SYSTEM_PROMPT
    : session.kind !== "chat" && session.permissionProfile === "default"
      ? desktopAgentPolicy(Boolean(session.cuaToolBinding))
      : "";
  prompt = [
    AGENT_IDENTITY_PROMPT,
    prompt,
    session.kind !== "chat" && session.permissionProfile === "default"
      ? "If the user asks for SVG or image drawing code, use the requested format or method. For other requests to generate or edit an image, use generate_image. Call it only for a user image request and at most once per turn. If it fails, report the failure and end the turn."
      : "",
    session.kind !== "chat" && session.permissionProfile === "default"
      ? [LOCAL_FILE_READ_POLICY, ...(hostHome ? [`The host user's home directory is ${JSON.stringify(hostHome)}. For file tools use its absolute path; the session process HOME is private runtime storage.`] : [])].join("\n")
      : "",
    session.kind !== "chat" && session.permissionProfile === "default"
      ? WORKSPACE_OUTPUT_POLICY
      : "",
    session.kind !== "chat" && session.permissionProfile === "default"
      ? MCP_ACCESS_POLICY
      : "",
    session.kind !== "chat" && session.permissionProfile === "default" ? APPROVAL_DENIAL_POLICY : "",
    scopedArgs.length ? "When a task requires writing outside the workspace or connecting to a nonstandard TCP port, use run_scoped_command before attempting that operation. Give the current absolute working directory and any known intended absolute write paths and ports (or empty arrays). This exact command is reviewed under the current approval mode and runs with its subprocesses outside the application sandbox with current user permissions. Paths and ports are hints, not restrictions. Detached background processes may survive stopping. An approved ordinary bash or file tool does not expand its sandbox. Do not automatically repeat a command whose side effects may have happened."
      : session.executionSandbox?.kind === "macos-seatbelt" && session.permissionProfile === "default" && session.sandboxMode !== "read-only"
        ? "Additional sandbox permissions are unavailable in this session. An approval does not expand the sandbox. Explain this limitation instead of claiming the operation was authorized or successful." : "",
    projectSourcesPrompt(session.sourceFolders),
  ].filter(Boolean).join("\n\n");
  const expertArgs: string[] = [];
  if (session.expertContext) {
    const snapshot = expertSnapshotSchema.parse(session.expertContext.snapshot);
    const contextPath = join(session.sessionDirectory, "bosagent-expert.json");
    writeAtomicFile(
      contextPath,
      JSON.stringify({
        snapshot,
        skillPaths: session.expertContext.skillPaths,
      }),
    );
    env.BOSAGENT_OMP_EXPERT_CONTEXT = contextPath;
    env.BOSAGENT_OMP_EXPERT_EXTENSION = join(
      dirname(bunPath),
      "..",
      "scripts",
      "omp-expert-extension.ts",
    );
    expertArgs.push("--extension", env.BOSAGENT_OMP_EXPERT_EXTENSION);
    prompt = [prompt, expertAppendSystemPrompt(snapshot)]
      .filter(Boolean)
      .join("\n\n");
  }
  const promptArgs: string[] = [];
  if (session.expertContext && prompt) {
    const path = join(session.sessionDirectory, "bosagent-append-system.md");
    writeAtomicFile(path, prompt);
    promptArgs.push("--append-system-prompt", path);
  } else if (prompt) promptArgs.push("--append-system-prompt", prompt);
  const chatPrompt =
    session.kind === "chat"
      ? ["--system-prompt", CHAT_SYSTEM_PROMPT, "--append-system-prompt", " "]
      : [];
  const chatTaskExtension =
    session.kind === "chat"
      ? join(
          dirname(bunPath),
          "..",
          "scripts",
          "omp-chat-task-extension.ts",
        )
      : undefined;
  if (chatTaskExtension)
    env.BOSAGENT_OMP_CHAT_TASK_EXTENSION = chatTaskExtension;
  const chatTaskArgs = chatTaskExtension
    ? ["--extension", chatTaskExtension]
    : [];
  const referenceArgs: string[] = [];
  if (session.referenceBinding) {
    env.BOSAGENT_REFERENCE_URL = session.referenceBinding.url;
    env.BOSAGENT_REFERENCE_TOKEN = session.referenceBinding.token;
    env.BOSAGENT_REFERENCE_DIRECTORY = session.sessionDirectory;
    referenceArgs.push("--extension", join(dirname(bunPath), "..", "scripts", "omp-conversation-reference-extension.ts"));
  }
  const figmaArgs = figmaProcessBinding(bunPath, session, env);
  const cuaArgs = cuaProcessBinding(bunPath, session, env);
  const mcpCreateArgs: string[] = [];
  const skillArgs: string[] = [];
  if (session.kind !== "chat" && session.permissionProfile === "default" && session.sandboxMode !== "read-only" && session.skillToolBinding) {
    env.BOSAGENT_SKILLS_URL = session.skillToolBinding.url;
    env.BOSAGENT_SKILLS_TOKEN = session.skillToolBinding.token;
    env.BOSAGENT_SKILLS_SESSION_DIRECTORY = session.sessionDirectory;
    skillArgs.push("--extension", join(dirname(bunPath), "..", "scripts", "omp-skills-extension.ts"));
  }
  if (session.kind !== "chat" && session.permissionProfile === "default" && session.sandboxMode !== "read-only" && session.mcpCreateBinding) {
    env.BOSAGENT_MCP_CREATE_URL = session.mcpCreateBinding.url;
    env.BOSAGENT_MCP_CREATE_TOKEN = session.mcpCreateBinding.token;
    env.BOSAGENT_MCP_CREATE_SESSION_DIRECTORY = session.sessionDirectory;
    mcpCreateArgs.push("--extension", join(dirname(bunPath), "..", "scripts", "omp-mcp-create-extension.ts"));
  }
  const bunArgs = [
    "--no-env-file",
    ompCliPath,
    ...ompPermissionArgs(
      session.permissionProfile,
      session.kind,
      session.sandboxMode,
      figmaArgs.length > 0 || cuaArgs.length > 0,
      referenceArgs.length > 0,
      globalMemoryArgs.length > 0,
      session.autoTitle,
    ),
    ...chatPrompt,
    ...chatTaskArgs,
    ...globalMemoryArgs,
    ...(session.kind === "chat" ? [] : ["--extension", env.BOSAGENT_OMP_WORKSPACE_EXTENSION!]),
    ...(session.workspaceMissing ? ["--no-prewalk", "--no-rules", ...(!session.skillRuntime ? ["--no-skills"] : []), "--no-lsp"] : []),
    ...(projectStorage.sourceConfigPath ? ["--config", projectStorage.sourceConfigPath] : []),
    ...(session.kind !== "chat" && session.skillRuntime ? ["--config", session.skillRuntime.overlayPath] : []),
    "--config", projectStorage.configPath,
    ...promptArgs,
    ...expertArgs,
    ...scheduledArgs,
    ...renameArgs,
    ...scopedArgs,
    "--extension", join(dirname(bunPath), "..", "scripts", "omp-resource-delivery-extension.ts"),
    ...referenceArgs,
    ...figmaArgs,
    ...cuaArgs,
    ...mcpCreateArgs,
    ...skillArgs,
    ...hostShellArgs,
    ...gatewayArgs,
    ...modelArgs,
    "--session-dir",
    session.sessionDirectory,
  ];
  const command =
    session.executionSandbox?.kind === "macos-seatbelt"
      ? MACOS_SANDBOX_EXEC
      : bunPath;
  const commandArgs =
    session.executionSandbox?.kind === "macos-seatbelt"
      ? ["-f", session.executionSandbox.profilePath!, bunPath, ...bunArgs]
      : bunArgs;
  // All native module imports must see the managed boundary from process start.
  // Never defer this to extension registration or trust session-supplied values.
  env.PI_O2_MANAGED_TOOLS = "1";
  env.BOSAGENT_OMP_FIXED_EXTENSION_PROFILE = session.kind === "chat" ? "chat" : "work";
  const child = nodeSpawn(
    command,
    commandArgs,
    {
      cwd: session.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  ownPrivateDaemon(child, bunPath, daemonDirectory, env);
  return child;
}
