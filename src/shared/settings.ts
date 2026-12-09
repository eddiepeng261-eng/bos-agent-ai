import { z } from "zod";
import { permissionTierSchema } from "./permissions";

/** Local, implemented preferences only. Service capabilities are not flags. */
export const taskDefaultProjectSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("recent") }).strict(),
  z
    .object({ kind: z.literal("named"), projectId: z.string().min(1).max(64) })
    .strict(),
  z
    .object({ kind: z.literal("directory"), cwd: z.string().min(1).max(4096) })
    .strict(),
]);
export type TaskDefaultProject = z.infer<typeof taskDefaultProjectSchema>;
/**
 * Proxy host/port stay editable while incomplete: the form saves on every
 * change, so "enabled" without a valid address is a storable state and the
 * proxy module treats it as inactive. No credentials by design; an
 * authenticated proxy is out of scope until redesigned.
 */
export const proxyPreferencesSchema = z
  .object({
    enabled: z.boolean(),
    host: z.string().max(253),
    port: z.number().int().min(0).max(65535),
    bypass: z.array(z.string().max(253)).max(64),
  })
  .strict();
export type ProxyPreferences = z.infer<typeof proxyPreferencesSchema>;

const preferenceFields = {
  restoreSession: z.boolean(),
  keepAwake: z.boolean(),
  interactionSounds: z.boolean(),
  showThinking: z.boolean(),
  defaultApproval: z.enum(["request", "automatic"]),
  composerPermissionTier: z.enum(permissionTierSchema),
  defaultProject: taskDefaultProjectSchema,
  proxy: proxyPreferencesSchema,
};
// Patches must not contain defaults: omitted fields must remain untouched.
export const localPreferencesPatchSchema = z
  .object(preferenceFields)
  .partial()
  .strict();
const persistedPreferencesSchema = z
  .object({
    restoreSession: preferenceFields.restoreSession.default(true),
    keepAwake: preferenceFields.keepAwake.default(false),
    interactionSounds: preferenceFields.interactionSounds.default(false),
    showThinking: preferenceFields.showThinking.default(true),
    defaultApproval: preferenceFields.defaultApproval.optional(),
    composerPermissionTier: preferenceFields.composerPermissionTier.optional(),
    defaultProject: preferenceFields.defaultProject.default({ kind: "recent" }),
    proxy: preferenceFields.proxy.default({
      enabled: false,
      host: "",
      port: 0,
      bypass: [],
    }),
  })
  .strict();
// Retire only this known legacy field; retain strict validation of other keys.
export const localPreferencesSchema = z.preprocess((value) => {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const preferences = { ...value } as Record<string, unknown>;
    delete preferences.maxConcurrentAgents;
    return preferences;
  }
  return value;
}, persistedPreferencesSchema);
export type LocalPreferences = z.infer<typeof localPreferencesSchema>;
export type LocalPreferencesPatch = z.infer<typeof localPreferencesPatchSchema>;

export const keepAwakeStatusSchema = z.object({
  revision: z.number().int().nonnegative(),
  status: z.enum(["inactive", "active", "error", "unsupported"]),
}).strict();
export type KeepAwakeStatus = z.infer<typeof keepAwakeStatusSchema>;
export const defaultLocalPreferences = (): LocalPreferences =>
  localPreferencesSchema.parse({});

export const settingsCapabilities = {
  usageAnalysis: false,
  crashReporting: false,
  cloudSync: false,
  autoCommit: false,
  historyRetentionToggle: false,
} as const;
