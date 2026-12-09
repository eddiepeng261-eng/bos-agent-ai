import { z } from "zod";
import { defaultOnboarding, onboardingStateSchema, pinTargetSchema } from "../../shared/workspace.js";
import { ProjectLoadStatus } from "../../shared/enums/main";
import { configInputSchema } from "../../shared/agent.js";
import { availableModelSchema } from "../../shared/auth-types.js";
import { expertIdSchema, expertSnapshotSchema } from "../../shared/experts.js";
import { chatGroupSchema } from "../../shared/chat.js";
import { localPreferencesSchema } from "../../shared/settings.js";
import { localePreferenceSchema } from "../../shared/locale.js";
import { LOCAL_TOOL_SET, READ_TOOL_SET } from "../../shared/permissions.js";
import { trustedFolderSchema } from "../../shared/folder-trust.js";

const persistedOnboardingSchema = onboardingStateSchema.transform((onboarding) =>
  onboarding.firstTask || onboarding.completed || onboarding.step !== "welcome"
    ? onboarding
    : { ...onboarding, firstTask: "pending" as const },
);

export const desktopStateSchema = z
  .object({
    chatGroups: z.array(chatGroupSchema).default([]),
    chatGroupBySession: z.record(z.string(), z.string().uuid()).default({}),
    preferences: localPreferencesSchema.default(() =>
      localPreferencesSchema.parse({}),
    ),
    version: z.literal(1),
    trustedFolders: z.array(trustedFolderSchema).default([]),
    onboarding: persistedOnboardingSchema.default(defaultOnboarding()),
    currentSessionId: z.string().uuid().nullable().default(null),
    defaultCwd: z.string().nullable().default(null),
    projects: z.array(z.string()).default([]),
    projectOrder: z.array(z.string().min(1).max(4104)).default([]),
    namedProjects: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          cwd: z.string().nullable(),
          sourceFolders: z.array(z.string().min(1).max(4096)).max(32).optional(),
          createdAt: z.string(),
          sdkManaged: z.boolean().optional(),
          pinned: z.boolean().optional(),
          sortOrder: z.number().int().optional(),
          chatWork: z.union([z.literal(1), z.literal(2)]).optional(),
        }),
      )
      .default([]),
    projectRevision: z.number().int().nonnegative().default(0),
    projectStatus: z.preprocess(
      (value) =>
        value === "identity-pending" ? ProjectLoadStatus.Loading : value,
      z.enum(ProjectLoadStatus).default(ProjectLoadStatus.Ready),
    ),
    hiddenProjects: z.array(z.string()).default([]),
    pins: z.array(pinTargetSchema).default([]),
    sessionMeta: z
      .record(
        z.string(),
        z.object({
          projectId: z.string().nullable(),
          unbound: z.boolean(),
          systemWorkspace: z.boolean().optional(),
          renamed: z.boolean(),
          purpose: z.literal("computer-use-setup").optional(),
        }),
      )
      .default({}),
    theme: z.enum(["light", "dark", "system"]).default("system"),
    locale: localePreferenceSchema.default("system"),
    linkOpenTarget: z.enum(["browser", "external"]).default("browser"),
    authCatalogs: z
      .record(
        z.string(),
        z.object({
          models: z.array(availableModelSchema),
          selectedModel: z.string().nullable(),
        }),
      )
      .default({}),
    selectedProvider: z.string().nullable().default(null),
    configRevision: z.string().default("0"),
    runtimeSettings: configInputSchema
      .pick({ thinking: true, compaction: true, retry: true })
      .default({ thinking: "off", compaction: true, retry: true }),
    sessionThinking: z.record(z.string(), configInputSchema.shape.thinking).default({}),
    sessionPermissions: z
      .record(
        z.string(),
        z.object({
          tools: configInputSchema.shape.tools,
          localExecutionAccepted: z.boolean(),
        }),
      )
      .default({}),
    localTools: configInputSchema.shape.tools.default([...READ_TOOL_SET]),
    localExecutionAccepted: z.boolean().default(false),
    allowedTools: z
      .record(z.string(), z.array(z.enum(["write", "edit", "bash"])))
      .default({}),
    expertSelections: z
      .record(z.string(), expertIdSchema.nullable())
      .default({}),
    expertSnapshots: z.record(z.string(), expertSnapshotSchema).default({}),
    expertLocked: z.record(z.string(), z.boolean()).default({}),
  })
  .strict();
export type DesktopState = z.infer<typeof desktopStateSchema>;

/** Defaults for new and legacy unselected desktop Work sessions. */
export function newSessionPermissions(state: DesktopState): DesktopState["sessionPermissions"][string] {
  const tier = state.preferences.composerPermissionTier;
  if (tier) return { tools: tier === "readonly" ? [...READ_TOOL_SET] : [...LOCAL_TOOL_SET], localExecutionAccepted: tier === "auto" };
  if (state.preferences.defaultApproval === "automatic")
    return { tools: [...LOCAL_TOOL_SET], localExecutionAccepted: false };
  if (state.preferences.defaultApproval === "request")
    return { tools: [...READ_TOOL_SET], localExecutionAccepted: false };
  return {
    tools: [...LOCAL_TOOL_SET],
    localExecutionAccepted: state.localExecutionAccepted,
  };
}
