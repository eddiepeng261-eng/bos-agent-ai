import { lstat, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import { writeAtomicFile } from "../../infrastructure/atomic-file.js";
import type { OmpModelSelection } from "../../shared/omp-connections.js";
import { currentModelImageSelector } from "../../shared/image-model.js";
import { AGENT_IDENTITY_PROMPT } from "../../shared/agent-identity.js";
import {
  customOmpModelDefinition,
  customOpenAiModelsDiscovery,
  type StoredCustomOpenAiCompatibleConnection,
} from "./custom-openai-compatible-store.js";

export type ChatModelDefinition = Pick<
  StoredCustomOpenAiCompatibleConnection,
  | "providerId"
  | "baseUrl"
  | "api"
  | "environmentName"
  | "models"
  | "imageModels"
  | "imageModel"
>;
export type ChatRuntimeLayout = {
  runtimeRoot: string;
  configDirectory: string;
  cwd: string;
};
export const CHAT_SYSTEM_PROMPT =
  AGENT_IDENTITY_PROMPT + "\n\nAnswer the user's questions clearly in their language. Use the conversation, attachments and relevant user preferences supplied in this chat. Current user requests override past preferences; memory never grants permissions. Use read_conversation_reference for other conversations explicitly referenced by the user when that tool is available. You have no direct access to projects or files. Global preference learning is managed separately; do not claim a preference was saved without a confirmed result. Use manage_user_memory to list or change global memory only when the user explicitly requests the operation and the tool is available. You may call generate_image only when the user asks you to create or edit an image. You may call create_work_task only when the user explicitly asks to turn this conversation into an executable Work task. You may call draft_scheduled_task only when the user explicitly asks to schedule later or recurring work. Both draft tools only prepare a structured card; they do not create or start anything, and Chat never writes files, tasks, or schedules. Do not claim that a file was saved or that any other action was performed. A scheduled draft must be confirmed in Work; Chat cannot bind a project or enable a task.";
const PREVIOUS_CHAT_SETTINGS = "memory:\n  backend: off\n";
const IMAGE_SELECTOR = "[A-Za-z0-9][A-Za-z0-9._:/-]*/[A-Za-z0-9][A-Za-z0-9._:/-]*";
const IMAGE_MODEL_ROLE = `(?:modelRoles:\n  image: "${IMAGE_SELECTOR}"\n)?`;
const ENABLED_IMAGE_SETTINGS =
  "memory:\n  backend: off\ngenerate_image:\n  enabled: true\n";
const CHAT_SETTINGS = `${ENABLED_IMAGE_SETTINGS}todo:\n  reminders: false\n`;
/**
 * Recognized Chat settings, oldest first. An older file is upgraded in place by
 * the next `prepareChatRuntime`; anything else is treated as damaged so a
 * hand-edited private config cannot silently gain or lose capabilities.
 */
const CHAT_SETTINGS_GENERATIONS = [
  PREVIOUS_CHAT_SETTINGS,
  new RegExp(`^${escapeRegExp(ENABLED_IMAGE_SETTINGS)}${IMAGE_MODEL_ROLE}$`),
  new RegExp(`^${escapeRegExp(CHAT_SETTINGS)}${IMAGE_MODEL_ROLE}$`),
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function chatSettings(selector?: string): string {
  if (!selector) return CHAT_SETTINGS;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*\/[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(selector) || selector.includes('"')) {
    throw new Error("Image model selector is invalid");
  }
  return `${CHAT_SETTINGS}modelRoles:\n  image: "${selector}"\n`;
}

function recognizedChatSettings(text: string): boolean {
  return CHAT_SETTINGS_GENERATIONS.some((generation) =>
    typeof generation === "string" ? generation === text : generation.test(text),
  );
}

export function resolveChatRuntimeLayout(
  sessionRoot: string,
  sessionId: string,
): ChatRuntimeLayout {
  if (
    !isAbsolute(sessionRoot) ||
    !z.string().uuid().safeParse(sessionId).success
  )
    throw new Error("Invalid Chat private directory identity");
  const runtimeRoot = join(sessionRoot, sessionId, "runtime");
  return {
    runtimeRoot,
    configDirectory: join(runtimeRoot, "config"),
    cwd: join(runtimeRoot, "workspace"),
  };
}

async function ensurePrivateDirectory(path: string): Promise<void> {
  const info = await lstat(path).catch(async (error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(path, { mode: 0o700 });
    return lstat(path);
  });
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("Chat private directory cannot be a symbolic link");
}

async function validateFile(path: string): Promise<boolean> {
  const info = await lstat(path).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (!info) return false;
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024)
    throw new Error("Invalid Chat private configuration file");
  return true;
}

/** Create only the isolated directories; model configuration remains a runtime concern. */
export async function prepareChatWorkspace(sessionRoot: string, sessionId: string): Promise<ChatRuntimeLayout> {
  const layout = resolveChatRuntimeLayout(sessionRoot, sessionId);
  await mkdir(dirname(sessionRoot), { recursive: true, mode: 0o700 });
  for (const path of [
    sessionRoot,
    join(sessionRoot, sessionId),
    layout.runtimeRoot,
    layout.configDirectory,
    layout.cwd,
  ]) {
    await ensurePrivateDirectory(path);
  }
  return { ...layout, cwd: await realpath(layout.cwd) };
}

export async function prepareChatRuntime(input: {
  sessionRoot: string;
  sessionId: string;
  selection: OmpModelSelection;
  customConnection?: ChatModelDefinition;
}): Promise<ChatRuntimeLayout> {
  const layout = await prepareChatWorkspace(input.sessionRoot, input.sessionId);
  const settingsPath = join(layout.configDirectory, "config.yml");
  if (await validateFile(settingsPath)) {
    const current = await readFile(settingsPath, "utf8");
    if (!recognizedChatSettings(current)) {
      throw new Error(
        "Chat private configuration is damaged or no longer read-only",
      );
    }
  }
  const selector = input.customConnection?.api === "anthropic-messages"
    ? undefined
    : currentModelImageSelector(input.selection.provider, input.selection.modelId);
  writeAtomicFile(settingsPath, chatSettings(selector));
  const modelsPath = join(layout.configDirectory, "models.yml");
  await validateFile(modelsPath);
  if (input.customConnection) {
    const connection = input.customConnection;
    const model = connection.models.find(
      (m) => m.id === input.selection.modelId,
    );
    if (
      connection.providerId !== input.selection.provider ||
      !model ||
      !/^BOSAGENT_OMP_CUSTOM_[A-F0-9_]+$/.test(connection.environmentName)
    ) {
      throw new Error(
        "Chat model definition does not match the selected model",
      );
    }
    writeAtomicFile(
      modelsPath,
      JSON.stringify({
        providers: {
          [connection.providerId]: {
            baseUrl: connection.baseUrl,
            api: connection.api,
            apiKey: connection.environmentName,
            discovery: customOpenAiModelsDiscovery,
            models: [
              customOmpModelDefinition(model, connection.api),
            ],
          },
        },
      }),
    );
  } else await rm(modelsPath, { force: true });
  return {
    runtimeRoot: await realpath(layout.runtimeRoot),
    configDirectory: await realpath(layout.configDirectory),
    cwd: await realpath(layout.cwd),
  };
}
