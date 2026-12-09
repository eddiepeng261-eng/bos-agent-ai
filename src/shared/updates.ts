import { z } from "zod";

export const UPDATE_CHANNEL = "desktop:update";
export const UPDATE_EVENT = "desktop:update-state";
export const UPDATE_PREPARE = "desktop:update-prepare";
export const updateBlockerSchema = z.object({
  reason: z.enum([
    "admitted_operation", "configuration", "session_preparation", "session_starting", "prompt_admission",
    "session_operation", "queue_admission", "queue_dispatch", "queued_follow_up",
    "session_running", "session_waiting_input", "session_stopping", "session_retrying",
    "session_compacting", "session_busy", "scheduled_work", "doctor_command", "doctor_running",
  ]),
  count: z.number().int().positive(),
  sessionId: z.string().max(256).optional(),
}).strict();
export type UpdateBlocker = Readonly<z.infer<typeof updateBlockerSchema>>;
export const updatePreparationFailureSchema = z.object({
  reason: z.enum([
    "attachment_selection_in_progress",
    "unsent_attachment",
    "unsent_folder_reference",
    "submission_in_progress",
    "draft_snapshot_serialize_failed",
    "draft_snapshot_too_large",
    "draft_storage_quota_exceeded",
    "draft_storage_write_failed",
    "draft_storage_read_failed",
    "draft_storage_readback_mismatch",
    "prepare_unexpected_failure",
  ]),
  composer: z.enum(["work", "chat"]).optional(),
  targetScope: z.enum(["draft", "session"]).optional(),
  sessionId: z.string().uuid().optional(),
}).strict();
export type UpdatePreparationFailure = Readonly<z.infer<typeof updatePreparationFailureSchema>>;

export const updateStateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    stage: z.enum([
      "unavailable",
      "idle",
      "checking",
      "latest",
      "available",
      "downloading",
      "ready",
      "waiting",
      "preparing",
      "installing",
    ]),
    currentVersion: z.string(),
    channel: z.enum(["stable", "beta"]),
    version: z.string().nullable(),
    notes: z.string(),
    forceUpdate: z.boolean(),
    percent: z.number().min(0).max(100),
    autoDownload: z.boolean(),
    lastCheckedAt: z.number().nullable(),
    blockers: z.array(updateBlockerSchema).readonly(),
    error: z
      .enum([
        "source",
        "check",
        "download",
        "revoked",
        "shutdown",
        "install",
        "install_signature",
        "install_readonly",
        "install_permission",
        "install_verify",
        "preferences",
      ])
      .nullable(),
  })
  .strict();
export type UpdateState = Readonly<Omit<z.infer<typeof updateStateSchema>, "blockers">> & {
  readonly blockers: readonly UpdateBlocker[];
};
export type PreInstallUpdateError =
  | "install_signature"
  | "install_readonly"
  | "install_permission"
  | "install_verify";
export const isTerminalUpdateError = (error: UpdateState["error"]): error is "shutdown" | "install" =>
  error === "shutdown" || error === "install";
export const isPreInstallUpdateError = (error: UpdateState["error"]): error is PreInstallUpdateError =>
  error === "install_signature" ||
  error === "install_readonly" ||
  error === "install_permission" ||
  error === "install_verify";
export const updateCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read") }).strict(),
  z.object({ action: z.literal("check") }).strict(),
  z.object({ action: z.literal("download") }).strict(),
  z.object({ action: z.literal("install") }).strict(),
  z.object({ action: z.literal("cancelInstall") }).strict(),
  z.object({ action: z.literal("quit") }).strict(),
  z
    .object({ action: z.literal("preferences"), autoDownload: z.boolean() })
    .strict(),
  z
    .object({
      action: z.literal("prepared"),
      token: z.string().uuid(),
      failure: updatePreparationFailureSchema.nullable(),
    })
    .strict(),
]);
export type UpdateCommand = z.infer<typeof updateCommandSchema>;
export interface UpdateBridge {
  update(command: UpdateCommand): Promise<UpdateState>;
  subscribeUpdates(listener: (state: UpdateState) => void): () => void;
  prepareUpdate(handler: () => Promise<UpdatePreparationFailure | null>): () => void;
}
export const initialUpdateState = (currentVersion = ""): UpdateState => ({
  revision: 0,
  stage: "unavailable",
  currentVersion,
  channel: "stable",
  version: null,
  notes: "",
  forceUpdate: false,
  percent: 0,
  autoDownload: true,
  lastCheckedAt: null,
  blockers: [],
  error: null,
});
