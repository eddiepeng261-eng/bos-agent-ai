import { z } from "zod";
import { cuaExpectedTextSchema, cuaSequenceChecksShape } from "./cua-conditions";

/**
 * Boundaries for one `computer` tool call. They are engineering limits for the
 * local tool bridge, never a widening of business permission.
 */
export const CUA_LIMITS = Object.freeze({
  requestBytes: 65_536,
  textChars: 20_000,
  catalogItems: 200,
  // The Driver's own default. A smaller budget labelled ordinary windows as
  // "truncated" and made label targeting unusable on real interfaces.
  observationElements: 250,
  queryChars: 200,
  keys: 4,
  scrollAmount: 50,
  coordinateMax: 100_000,
  sequenceSteps: 16,
  imageEdge: 1_280,
  imageBytes: 8 * 1_048_576,
});

const opaqueRef = z.string().min(1).max(160);
const observationId = z.string().uuid();
const axis = z.number().finite().min(-CUA_LIMITS.coordinateMax).max(CUA_LIMITS.coordinateMax);

export const cuaPointSchema = z.object({ x: axis, y: axis }).strict();
export type CuaPoint = z.infer<typeof cuaPointSchema>;

const pointOrElementSchema = z.union([
  z.object({ elementRef: opaqueRef }).strict(),
  z.object({ label: z.string().min(1).max(300), role: z.string().min(1).max(80).optional() }).strict(),
  cuaPointSchema,
]);
export type CuaPointOrElement = z.infer<typeof pointOrElementSchema>;

const keyTokenSchema = z
  .string()
  .min(1)
  .max(24)
  .regex(/^[A-Za-z0-9+_\- ]+$/);

/** Normalized gestures. Native Driver fields only exist inside the client. */
const cuaGestureShapes = [
  z.object({ type: z.literal("click"), at: pointOrElementSchema }).strict(),
  z.object({ type: z.literal("double_click"), at: pointOrElementSchema }).strict(),
  z.object({ type: z.literal("move"), at: cuaPointSchema }).strict(),
  z
    .object({
      type: z.literal("type"),
      text: z.string().min(1).max(CUA_LIMITS.textChars),
      elementRef: opaqueRef.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("key"),
      keys: z.array(keyTokenSchema).min(1).max(CUA_LIMITS.keys),
    })
    .strict(),
  z
    .object({
      type: z.literal("scroll"),
      direction: z.enum(["up", "down", "left", "right"]),
      amount: z.number().int().min(1).max(CUA_LIMITS.scrollAmount),
      at: cuaPointSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("drag"),
      from: cuaPointSchema,
      to: cuaPointSchema,
    })
    .strict(),
] as const;
export const cuaGestureSchema = z.discriminatedUnion("type", cuaGestureShapes);
export type CuaGesture = z.infer<typeof cuaGestureSchema>;
const [firstGestureShape, ...remainingGestureShapes] = cuaGestureShapes;
const cuaSequenceGestureSchema = z.discriminatedUnion("type", [
  firstGestureShape.extend(cuaSequenceChecksShape),
  ...remainingGestureShapes.map(shape => shape.extend(cuaSequenceChecksShape)),
]);

const screenshotTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("window"), targetRef: opaqueRef }).strict(),
  z.object({ kind: z.literal("display"), displayRef: opaqueRef.optional() }).strict(),
]);
export type CuaScreenshotTarget = z.infer<typeof screenshotTargetSchema>;

/** The single model-facing tool input. Ask/Plan never reaches execution. */
export const cuaComputerParamsSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list_apps") }).strict(),
  z.object({
    action: z.literal("list_windows"),
    appRef: opaqueRef.optional(),
    observeApp: z.string().trim().min(1).max(200).describe("Exact application name. Return a fresh observation for one match, or list matches with read-only control hints when available.").optional(),
  }).strict(),
  z.object({ action: z.literal("list_displays") }).strict(),
  z.object({ action: z.literal("open_app"), appRef: opaqueRef }).strict(),
  z
    .object({
      action: z.literal("observe"),
      targetRef: opaqueRef,
      query: z.string().trim().min(1).max(CUA_LIMITS.queryChars).describe("Filter the target tree by observed text or role when truncated; use the returned new observationId and elementRefs.").optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("act"),
      targetRef: opaqueRef,
      observationId,
      delivery: z.enum(["background", "foreground"]).describe("Background by default. Request foreground only when needed; Main obtains consent once for this run and exact window, then reuses it. Never replay unknown input.").optional(),
      gesture: cuaGestureSchema,
    })
    .strict(),
  z.object({
    action: z.literal("act_sequence"),
    targetRef: opaqueRef,
    observationId,
    delivery: z.enum(["background", "foreground"]).describe("Background by default. Request foreground only when needed; Main obtains consent once for this run and exact window, then reuses it. Never replay unknown input.").optional(),
    gestures: z.array(cuaSequenceGestureSchema).min(1).max(CUA_LIMITS.sequenceSteps),
    checkpoints: z.array(z.object({ afterStep: z.number().int().min(1).max(CUA_LIMITS.sequenceSteps), text: cuaExpectedTextSchema }).strict()).min(1).max(CUA_LIMITS.sequenceSteps).optional(),
  }).strict(),
  z.object({ action: z.literal("screenshot"), target: screenshotTargetSchema }).strict(),
  // `ComputerUsePreview(show/finish)`: text-only status for the user's Tab.
  // The model names an opaque ref; PID and window id stay inside Main.
  z
    .object({
      action: z.literal("preview"),
      mode: z.enum(["show", "finish"]),
      targetRef: opaqueRef.optional(),
      label: z.string().trim().min(1).max(300).optional(),
    })
    .strict(),
  z.object({ action: z.literal("release") }).strict(),
]);
export type CuaComputerParams = z.infer<typeof cuaComputerParamsSchema>;
export type CuaAction = CuaComputerParams["action"];

/** Actions that may change the target application. Everything else is a read. */
const MUTATING_ACTIONS: ReadonlySet<CuaAction> = new Set(["open_app", "act", "act_sequence", "release"]);
export function cuaActionMutates(action: CuaAction): boolean {
  return MUTATING_ACTIONS.has(action);
}

export const cuaImageSchema = z
  .object({
    mimeType: z.enum(["image/png", "image/jpeg"]),
    data: z.string().min(1).max(9_000_000),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  })
  .strict();
export type CuaImage = z.infer<typeof cuaImageSchema>;

export const cuaAppItemSchema = z
  .object({ appRef: opaqueRef, name: z.string().max(200), running: z.boolean() })
  .strict();
export const cuaWindowItemSchema = z
  .object({
    targetRef: opaqueRef,
    appRef: opaqueRef.nullable(),
    title: z.string().max(300),
    onScreen: z.boolean().describe("Native visibility; false can mean hidden, minimized, or off-screen. A valid screenshot does not prove the window can take foreground focus.").optional(),
    onCurrentSpace: z.boolean().optional(),
    accessibility: z.enum(["controls_found", "no_controls_found", "unresolved"]).optional(),
  })
  .strict();
export const cuaDisplayItemSchema = z
  .object({
    displayRef: opaqueRef,
    name: z.string().max(120),
    isPrimary: z.boolean(),
  })
  .strict();
export const cuaElementItemSchema = z
  .object({
    elementRef: opaqueRef,
    role: z.string().max(80),
    label: z.string().max(200),
  })
  .strict();
export type CuaAppItem = z.infer<typeof cuaAppItemSchema>;
export type CuaWindowItem = z.infer<typeof cuaWindowItemSchema>;
export type CuaDisplayItem = z.infer<typeof cuaDisplayItemSchema>;
export type CuaElementItem = z.infer<typeof cuaElementItemSchema>;

export const CUA_ERROR_CODES = [
  "COMPUTER_BUSY",
  "COMPUTER_USER_CONTROL",
  "MODE_DENIED",
  "UNAUTHORIZED",
  "DRIVER_NOT_FOUND",
  "DRIVER_DISCONNECTED",
  "DRIVER_INCOMPATIBLE",
  "DESKTOP_UNAVAILABLE",
  "PERMISSION_DENIED",
  "TARGET_CLOSED",
  "STALE_OBSERVATION",
  "ACTIVATION_BLOCKED",
  "CAPTURE_FAILED",
  "TIMEOUT",
  "OUTCOME_UNKNOWN",
  "ARTIFACT_LIMIT",
  "INVALID_REQUEST",
  "UNSUPPORTED_OPERATION",
  "MODEL_IMAGE_UNSUPPORTED",
  "CANCELLED",
  "DRIVER_ERROR",
  "STALE_EPOCH",
] as const;
export const cuaErrorCodeSchema = z.enum(CUA_ERROR_CODES);
export type CuaErrorCode = (typeof CUA_ERROR_CODES)[number];

export const cuaFailureSchema = z
  .object({
    code: cuaErrorCodeSchema,
    message: z.string().min(1).max(500),
    retryable: z.literal(false),
    outcome: z.enum(["not_executed", "unknown"]),
  })
  .strict();
export type CuaFailure = z.infer<typeof cuaFailureSchema>;

/** Per-step execution facts, distinct from observation success and business completion. */
export const cuaStepSchema = z.object({
  index: z.number().int().nonnegative(),
  status: z.enum(["confirmed", "dispatched", "unknown", "not_executed"]),
  code: cuaErrorCodeSchema.optional(),
}).strict();
export type CuaStep = z.infer<typeof cuaStepSchema>;
export const cuaCheckpointResultSchema = z.object({ afterStep: z.number().int().min(1), status: z.enum(["verified", "failed", "not_checked"]) }).strict();
export type CuaCheckpointResult = z.infer<typeof cuaCheckpointResultSchema>;
const cuaCheckpointResultsSchema = z.array(cuaCheckpointResultSchema).max(CUA_LIMITS.sequenceSteps);
const cuaStepsSchema = z.array(cuaStepSchema).max(CUA_LIMITS.sequenceSteps);

/** Observation availability and per-step input effects are reported separately. */
export const cuaValueSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("apps"),
      items: z.array(cuaAppItemSchema).max(CUA_LIMITS.catalogItems),
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("windows"),
      items: z.array(cuaWindowItemSchema).max(CUA_LIMITS.catalogItems),
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("displays"),
      items: z.array(cuaDisplayItemSchema).max(CUA_LIMITS.catalogItems),
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("opened"),
      appRef: opaqueRef,
      targets: z.array(cuaWindowItemSchema).max(CUA_LIMITS.catalogItems),
      launchState: z.enum(["requested", "running", "window_ready"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("observation"),
      targetRef: opaqueRef,
      observationId,
      elements: z.array(cuaElementItemSchema).max(CUA_LIMITS.observationElements),
      truncated: z.boolean(),
      accessibilityStatus: z.enum(["window_unresolved", "app_launching"]).optional(),
      recoveryRequired: z.literal(true).optional(),
      // The Driver reported that every background route is refused for this
      // window and named the foreground as the remaining one. Informational:
      // input stays background until the user approves the focus switch.
      foregroundRecommended: z.literal(true).optional(),
      foregroundRecovery: z.enum(["activated", "unconfirmed"]).optional(),
      inputBlocked: z.literal(true).optional(),
      inputOutcome: z.literal("unknown").optional(),
      image: cuaImageSchema.optional(),
      imageSaved: z.boolean().optional(),
      steps: cuaStepsSchema.optional(),
      checkpoints: cuaCheckpointResultsSchema.optional(),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("acted"),
      targetRef: opaqueRef,
      dispatch: z.literal("completed"),
    })
    .strict(),
  z
    .object({
      kind: z.literal("screenshot"),
      image: cuaImageSchema,
      artifactId: z.string().uuid(),
    })
    .strict(),
  z.object({ kind: z.literal("released") }).strict(),
  z
    .object({
      kind: z.literal("preview"),
      mode: z.enum(["show", "finish"]),
      shown: z.boolean(),
      previewId: z.string().uuid().nullable(),
      label: z.string().max(300),
      reason: z.enum(["dismissed", "unavailable"]).optional(),
    })
    .strict(),
]);
export type CuaValue = z.infer<typeof cuaValueSchema>;

export const cuaResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: cuaValueSchema }).strict(),
  z.object({ ok: z.literal(false), error: cuaFailureSchema, steps: cuaStepsSchema.optional(), checkpoints: cuaCheckpointResultsSchema.optional() }).strict(),
]);
export type CuaResult = z.infer<typeof cuaResultSchema>;

/** Rendered card text for the model; never raw Driver output. */
export function cuaResultSummary(value: CuaValue): string {
  switch (value.kind) {
    case "apps":
      return `${value.items.length} app(s)${value.truncated ? " (truncated)" : ""}`;
    case "windows":
      return `${value.items.length} window(s)${value.truncated ? " (truncated)" : ""}${value.items.some(item => item.accessibility) ? "; prefer observing a candidate with controls_found before input. Inspect other candidates if the selected window is unresolved." : ""}`;
    case "displays":
      return `${value.items.length} display(s)${value.truncated ? " (truncated)" : ""}`;
    case "opened":
      return `${value.appRef} ${value.launchState}`;
    case "observation": {
      const steps = value.steps;
      const noInput = !!steps?.length && steps.every(step => step.status === "not_executed");
      const unknown = steps?.some(step => step.status === "unknown");
      const focus = value.foregroundRecovery === "unconfirmed" ? "focus for this exact window could not be verified"
        : value.foregroundRecovery === "activated" ? "foreground focus verified for this window" : undefined;
      return [
        `${value.elements.length} element(s)${value.truncated ? " (truncated)" : ""}`,
        value.truncated && "observe with query before semantic actions; use the new observationId and exact elementRefs",
        value.accessibilityStatus && `accessibility ${value.accessibilityStatus}`,
        focus,
        (value.inputBlocked || value.foregroundRecovery === "unconfirmed") && "stop input to this window for this control segment; other candidates may be observed read-only",
        value.foregroundRecommended && !focus && !value.inputBlocked && "Driver reports only a foreground route (request delivery=foreground; Main obtains or reuses consent)",
        value.recoveryRequired && !value.foregroundRecommended && "repeated failure; restore target and refresh list_windows",
        noInput && "no input was sent in this call",
        value.foregroundRecovery === "activated" && noInput && "plan the next input using this fresh observation",
        (value.inputOutcome || unknown) && "input outcome unknown; verify the effect in the readback before continuing and do not replay unknown steps",
        steps && `inputs: ${steps.map(step => `${step.index + 1}=${step.status}${step.code ? `(${step.code})` : ""}`).join(", ")}`,
        value.checkpoints && `checkpoints: ${value.checkpoints.map(check => `${check.afterStep}=${check.status}`).join(", ")}`,
      ].filter(Boolean).join("; ");
    }
    case "acted":
      return "action dispatched";
    case "screenshot":
      return "screenshot captured";
    case "released":
      return "released";
    case "preview":
      if (value.mode === "finish") return "preview finished";
      if (!value.shown)
        return value.reason === "dismissed"
          ? "preview stays closed: the user closed this target"
          : "preview unavailable";
      return `preview open: ${value.label || value.previewId || ""}`.trim();
  }
}

/** Result shape sent from the extension to the model, including image bytes. */
export const cuaToolResultSchema = z
  .object({
    result: cuaResultSchema,
    image: cuaImageSchema.optional(),
    artifactId: z.string().uuid().optional(),
  })
  .strict();
export type CuaToolResult = z.infer<typeof cuaToolResultSchema>;

/** Bridge request body: the model never supplies session, run or endpoint. */
export const cuaBridgeRequestSchema = z
  .object({
    toolCallId: z.string().min(1).max(300),
    input: cuaComputerParamsSchema,
  })
  .strict();
export type CuaBridgeRequest = z.infer<typeof cuaBridgeRequestSchema>;

/** Bounded, redacted view of a Driver observation kept for reuse checks only. */
export const cuaObservationMetaSchema = z
  .object({
    targetRef: opaqueRef,
    observationId,
    capturedAt: z.string(),
    width: z.number().int().nonnegative(),
    height: z.number().int().nonnegative(),
    elements: z.number().int().nonnegative(),
  })
  .strict();

export const CUA_PLATFORM_SCHEMA = z.enum(["macos", "windows", "linux", "unsupported"]);
export type CuaPlatform = z.infer<typeof CUA_PLATFORM_SCHEMA>;

export const CUA_DISPLAY_SCHEMA = z.enum(["quartz", "x11", "wayland", "win32"]);
export type CuaDisplay = z.infer<typeof CUA_DISPLAY_SCHEMA>;

/**
 * What this host can actually drive, separate from whether the Driver is
 * installed. A headless service or a non-interactive Windows session is a
 * stated limit, never an installation failure to fix by reinstalling.
 */
export const cuaDesktopSessionSchema = z
  .object({
    interactive: z.boolean(),
    display: CUA_DISPLAY_SCHEMA.optional(),
    reasonCode: z.enum(["headless", "session_unavailable"]).optional(),
  })
  .strict();
export type CuaDesktopSessionState = z.infer<typeof cuaDesktopSessionSchema>;

/**
 * macOS TCC state the Driver reports for its own bundle. `null` means "not
 * asked/unknown", never "granted"; a missing grant is a real configuration
 * state the user must resolve in System Settings.
 */
export const cuaSystemPermissionsSchema = z
  .object({
    accessibility: z.boolean().nullable(),
    screenRecording: z.boolean().nullable(),
  })
  .strict();
export type CuaSystemPermissions = z.infer<typeof cuaSystemPermissionsSchema>;

export const cuaInstallationSchema = z
  .object({
    platform: CUA_PLATFORM_SCHEMA,
    status: z.enum(["not_installed", "installed", "needs_attention", "unsupported"]),
    version: z.string().max(80).optional(),
    driverPath: z.string().min(1).max(4096).optional(),
    checkedAt: z.string(),
    configurationRevision: z.number().int().nonnegative(),
    reasonCode: z.string().max(80).optional(),
    /** Reported separately: detection alone never claims the grants exist. */
    systemPermissions: cuaSystemPermissionsSchema.nullable().default(null),
    /** Electron preview permission; never inferred from the Driver's grants. */
    bosagentScreenRecording: z.boolean().nullable().optional(),
    /** Null on platforms/detections where no session read was performed. */
    session: cuaDesktopSessionSchema.nullable().default(null),
  })
  .strict();
export type CuaInstallation = z.infer<typeof cuaInstallationSchema>;

export function emptyCuaInstallation(
  platform: NodeJS.Platform | string = "",
  configurationRevision = 0,
): CuaInstallation {
  const mapped: CuaPlatform =
    platform === "darwin"
      ? "macos"
      : platform === "win32"
        ? "windows"
        : platform === "linux"
          ? "linux"
          : "unsupported";
  return {
    platform: mapped,
    status: mapped === "unsupported" ? "unsupported" : "not_installed",
    checkedAt: new Date(0).toISOString(),
    configurationRevision,
    systemPermissions: null,
    session: null,
  };
}

export const cuaPreviewTransportSchema = z.enum(["native-stream", "snapshot"]);
export type CuaPreviewTransport = z.infer<typeof cuaPreviewTransportSchema>;

export const cuaPreviewStateSchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    sessionId: z.string().uuid(),
    runId: z.string().uuid(),
    ownerEpoch: z.number().int().nonnegative(),
    targetRef: z.string().min(1).max(160),
    targetKind: z.enum(["window", "display"]),
    label: z.string().max(300),
    transport: cuaPreviewTransportSchema,
    status: z.enum(["running", "paused", "finished", "error"]),
    capturedAt: z.string().max(40).optional(),
    errorCode: z.string().max(80).optional(),
  })
  .strict();
export type CuaPreviewState = z.infer<typeof cuaPreviewStateSchema>;
