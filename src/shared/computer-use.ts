import { z } from "zod";
import { cuaSnapshotFields, cuaCommandOptions, cuaResultOptions } from "./cua-ui";
import type { CuaPreviewState } from "./cua-computer";

export const COMPUTER_USE_TOOLS = [
  "computer_list_targets",
  "computer_open_target",
  "computer_observe",
  "computer_act",
  "computer_release",
] as const;

export type ComputerUseToolName = (typeof COMPUTER_USE_TOOLS)[number];

const COMPUTER_USE_TOOL_SET = new Set<string>(COMPUTER_USE_TOOLS);

export function isComputerUseTool(name: string): boolean {
  return COMPUTER_USE_TOOL_SET.has(name);
}

export const COMPUTER_USE_ERROR_CODES = [
  "STALE_OBSERVATION",
  "OUTCOME_UNKNOWN",
  "LEASE_HELD",
  "UNAUTHORIZED",
  "TARGET_CLOSED",
  "CANCELLED",
  "DEBUGGER_UNAVAILABLE",
  "NAVIGATION_FAILED",
  "UNSUPPORTED_PROTOCOL",
  "SENSITIVE_ACTION",
  "ARTIFACT_LIMIT",
  "INVALID_REQUEST",
  "MODE_DENIED",
  "ORIGIN_DENIED",
  "DOWNLOAD_DENIED",
] as const;

export const computerUseErrorCodeSchema = z.enum(COMPUTER_USE_ERROR_CODES);
export type ComputerUseErrorCode = (typeof COMPUTER_USE_ERROR_CODES)[number];

export class ComputerUseError extends Error {
  readonly code: ComputerUseErrorCode;
  readonly retryable: boolean;
  readonly pendingAuthId?: string;
  readonly origin?: string;
  constructor(
    code: ComputerUseErrorCode,
    message: string,
    options: {
      retryable?: boolean;
      pendingAuthId?: string;
      origin?: string;
    } = {},
  ) {
    super(message);
    this.name = "ComputerUseError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.pendingAuthId = options.pendingAuthId;
    this.origin = options.origin;
  }
}

export const computerUseIdentitySchema = z
  .object({
    sessionId: z.string().uuid(),
    runId: z.string().uuid().nullable(),
    generation: z.number().int().nonnegative(),
    sourceCwd: z.string().max(4096).nullable(),
    executionCwd: z.string().max(4096).nullable(),
    mode: z.enum(["agent", "ask", "plan"]),
    role: z.enum(["root", "child"]).optional(),
  })
  .strict();
export type ComputerUseIdentity = z.infer<typeof computerUseIdentitySchema>;

export const computerActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("navigate"),
      url: z.string().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      type: z.literal("click"),
      elementRef: z.string().min(1).max(64),
    })
    .strict(),
  z
    .object({
      type: z.literal("clickAt"),
      x: z.number().finite(),
      y: z.number().finite(),
    })
    .strict(),
  z
    .object({
      type: z.literal("fill"),
      elementRef: z.string().min(1).max(64),
      text: z.string().max(8000),
    })
    .strict(),
  z
    .object({
      type: z.literal("key"),
      key: z.string().min(1).max(40),
    })
    .strict(),
  z
    .object({
      type: z.literal("scroll"),
      elementRef: z.string().min(1).max(64).optional(),
      dx: z.number().finite().optional(),
      dy: z.number().finite().optional(),
    })
    .strict(),
]);
export type ComputerAction = z.infer<typeof computerActionSchema>;

const elementBoundsSchema = z
  .object({
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number(),
  })
  .strict();

export const observationElementSchema = z
  .object({
    ref: z.string().min(1).max(64),
    role: z.string().max(80),
    name: z.string().max(120),
    value: z.string().max(120).optional(),
    bounds: elementBoundsSchema.optional(),
  })
  .strict();

export const observationSchema = z
  .object({
    targetId: z.string().uuid(),
    observationId: z.string().uuid(),
    capturedAt: z.string(),
    pageVersion: z.number().int().nonnegative(),
    url: z.string().max(4096),
    title: z.string().max(300),
    viewport: z
      .object({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      })
      .strict(),
    screenshot: z
      .object({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        scale: z.number().positive(),
      })
      .strict(),
    transform: z
      .object({
        cssToScreenshotX: z.number(),
        cssToScreenshotY: z.number(),
      })
      .strict(),
    elements: z.array(observationElementSchema).max(80),
    artifactId: z.string().uuid(),
  })
  .strict();
export type Observation = z.infer<typeof observationSchema>;

export const computerUseTargetSchema = z
  .object({
    targetId: z.string().uuid(),
    url: z.string().max(4096),
    title: z.string().max(300),
    origin: z.string().max(4096),
    granted: z.boolean(),
  })
  .strict();
export type ComputerUseTargetInfo = z.infer<typeof computerUseTargetSchema>;

const imagePayloadSchema = z
  .object({
    mimeType: z.enum(["image/png", "image/jpeg"]),
    data: z.string().min(1).max(6_000_000),
  })
  .strict();

export const computerUsePayloadSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("listTargets"),
      driver: z.enum(["browser"]).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("openTarget"),
      url: z.string().min(1).max(4096).optional(),
      path: z.string().min(1).max(4096).optional(),
      candidateId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("observe"),
      targetId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("act"),
      targetId: z.string().uuid(),
      observationId: z.string().uuid(),
      actionId: z.string().uuid(),
      gesture: computerActionSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("release"),
      targetId: z.string().uuid(),
    })
    .strict(),
  z.object({ action: z.literal("beginRun") }).strict(),
  z.object({ action: z.literal("stopRun") }).strict(),
  z
    .object({
      action: z.literal("resolveAuth"),
      pendingAuthId: z.string().uuid(),
      decision: z.enum(["allow_run", "allow_persist", "deny"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("fetchImage"),
      artifactId: z.string().uuid(),
    })
    .strict(),
  z.object({ action: z.literal("purgeSession") }).strict(),
]);
export type ComputerUsePayload = z.infer<typeof computerUsePayloadSchema>;

export const computerUseValueSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("targets"),
      targets: z.array(computerUseTargetSchema).max(32),
    })
    .strict(),
  z
    .object({
      kind: z.literal("opened"),
      target: computerUseTargetSchema,
      observation: observationSchema.optional(),
      image: imagePayloadSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("observation"),
      observation: observationSchema,
      image: imagePayloadSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("acted"),
      outcome: z.enum(["completed", "unknown"]),
      observation: observationSchema.optional(),
      image: imagePayloadSchema.optional(),
    })
    .strict(),
  z.object({ kind: z.literal("released") }).strict(),
  z.object({ kind: z.literal("ok") }).strict(),
  z
    .object({
      kind: z.literal("image"),
      mimeType: z.enum(["image/png", "image/jpeg"]),
      data: z.string().min(1).max(6_000_000),
    })
    .strict(),
]);
export type ComputerUseValue = z.infer<typeof computerUseValueSchema>;
export type ComputerUseCall = (
  identity: ComputerUseIdentity,
  payload: ComputerUsePayload,
  signal?: AbortSignal,
) => Promise<ComputerUseValue>;

export const computerUseFailureSchema = z
  .object({
    code: computerUseErrorCodeSchema,
    message: z.string().min(1).max(500),
    retryable: z.boolean(),
    pendingAuthId: z.string().uuid().optional(),
    origin: z.string().max(4096).optional(),
  })
  .strict();
export type ComputerUseFailure = z.infer<typeof computerUseFailureSchema>;

export const computerUseRequestSchema = z
  .object({
    type: z.literal("computerUse"),
    id: z.string().uuid(),
    identity: computerUseIdentitySchema,
    payload: computerUsePayloadSchema,
  })
  .strict();
export type ComputerUseRequest = z.infer<typeof computerUseRequestSchema>;

export const computerUseCancelSchema = z
  .object({
    type: z.literal("computerUseCancel"),
    id: z.string().uuid(),
  })
  .strict();
export type ComputerUseCancel = z.infer<typeof computerUseCancelSchema>;

export const computerUseResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      type: z.literal("computerUseResult"),
      id: z.string().uuid(),
      ok: z.literal(true),
      value: computerUseValueSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("computerUseResult"),
      id: z.string().uuid(),
      ok: z.literal(false),
      error: computerUseFailureSchema,
    })
    .strict(),
]);
export type ComputerUseResult = z.infer<typeof computerUseResultSchema>;

const layoutBoundsSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite(),
    height: z.number().finite(),
  })
  .strict();

export const computerUseUiCommandSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("layout"),
      sessionId: z.string().uuid().nullable(),
      visible: z.boolean(),
      overlay: z.boolean(),
      bounds: layoutBoundsSchema.nullable(),
    })
    .strict(),
  z
    .object({
      action: z.literal("takeover"),
      sessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("resume"),
      sessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("createTarget"),
      sessionId: z.string().uuid(),
      url: z.string().min(1).max(4096).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("closeTarget"),
      sessionId: z.string().uuid(),
      targetId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("activateTarget"),
      sessionId: z.string().uuid(),
      targetId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("navigate"),
      sessionId: z.string().uuid(),
      url: z.string().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      action: z.literal("chromeAction"),
      sessionId: z.string().uuid(),
      chrome: z.enum(["back", "forward", "reload", "stop"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("openExternal"),
      sessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("clearBrowsingData"),
    })
    .strict(),
  z
    .object({
      action: z.literal("previewArtifact"),
      sessionId: z.string().uuid(),
      artifactId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("snapshot"),
      sessionId: z.string().uuid().nullable(),
    })
    .strict(),
  z.object({ action: z.literal("setDesktopEnabled"), enabled: z.boolean() }).strict(),
  z
    .object({
      action: z.literal("desktopTakeover"),
      sessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("desktopResume"),
      sessionId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("refreshDesktop"),
      sessionId: z.string().uuid().nullable(),
    })
    .strict(),
  z.object({ action: z.literal("checkDesktopPermissions") }).strict(),
  z.object({ action: z.literal("finishDesktopPermissionSetup") }).strict(),
  z.object({ action: z.literal("desktopPermissionDialog"), visible: z.boolean() }).strict(),
  z.object({
    action: z.enum(["continueDesktopAfterPermissions", "deferDesktopPermissions"]),
    waitId: z.string().uuid(),
    sessionId: z.string().uuid(),
    runId: z.string().uuid(),
    generation: z.number().int().nonnegative(),
  }).strict(),
  z
    .object({
      action: z.literal("requestDesktopPermission"),
      permission: z.enum(["screenCapture", "accessibility"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("openDesktopPermissionSettings"),
      permission: z.enum(["screenCapture", "accessibility"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("desktopPreview"),
      sessionId: z.string().uuid(),
    })
    .strict(),
  ...cuaCommandOptions,
]);
export type ComputerUseUiCommand = z.infer<typeof computerUseUiCommandSchema>;

export const computerControlPhaseSchema = z.enum([
  "idle",
  "preparing",
  "waiting_permission",
  "observing",
  "acting",
  "waiting_resource",
  "waiting_user",
  "user_control",
  "disconnected",
  "stopping",
]);
export type ComputerControlPhase = z.infer<typeof computerControlPhaseSchema>;

export const computerDesktopCapabilitySchema = z
  .object({
    backend: z.string().max(80),
    capture: z.boolean(),
    input: z.boolean(),
    ax: z.boolean(),
    backgroundWindowInput: z.boolean(),
    takeover: z.boolean(),
    capturePermission: z.string().max(80),
    inputPermission: z.string().max(80),
    axPermission: z.string().max(80),
  })
  .strict();
export type ComputerDesktopCapability = z.infer<
  typeof computerDesktopCapabilitySchema
>;

export const computerDesktopSchema = z
  .object({
    enabled: z.boolean(),
    acceptedPlatform: z.boolean(),
    phase: computerControlPhaseSchema,
    appKey: z.string().max(200).nullable(),
    appName: z.string().max(200).nullable(),
    windowTitle: z.string().max(300).nullable(),
    foregroundAllowed: z.boolean(),
    waitingReason: z.string().max(300).nullable(),
    actionResult: z.enum(["unknown"]).nullable(),
    chrome: z.literal("not_connected"),
    capabilities: computerDesktopCapabilitySchema.nullable(),
    previewToken: z.string().max(40).nullable(),
    previewAt: z.string().max(40).nullable(),
    error: z.string().max(500).nullable(),
  })
  .strict();
export type ComputerDesktopState = z.infer<typeof computerDesktopSchema>;

export const desktopPermissionStatusSchema = z.enum(["unknown", "not_granted", "granted", "restricted", "unsupported"]);
export const desktopSystemPermissionsSchema = z.object({
  screenCapture: desktopPermissionStatusSchema,
  accessibility: desktopPermissionStatusSchema,
}).strict();
export type DesktopSystemPermissions = z.infer<typeof desktopSystemPermissionsSchema>;
export const desktopPermissionWaitSchema = z.object({
  id: z.string().uuid(), sessionId: z.string().uuid(), runId: z.string().uuid(),
  generation: z.number().int().nonnegative(),
}).strict();
export type DesktopPermissionWait = z.infer<typeof desktopPermissionWaitSchema>;
export const desktopPermissionPreparationSchema = desktopSystemPermissionsSchema.extend({
  revision: z.number().int().nonnegative(),
  supported: z.boolean(),
  phase: z.enum(["idle", "checking", "requesting", "waiting", "error"]),
  activePermission: z.enum(["screenCapture", "accessibility"]).nullable(),
  checkedAt: z.string().nullable(),
  interaction: z.boolean(),
  error: z.string().nullable(),
  waits: z.array(desktopPermissionWaitSchema),
}).strict();
export type DesktopPermissionPreparation = z.infer<typeof desktopPermissionPreparationSchema>;
export function emptyDesktopPermissionPreparation(): DesktopPermissionPreparation {
  return { revision: 0, supported: false, phase: "idle", screenCapture: "unknown",
    accessibility: "unknown", activePermission: null, checkedAt: null,
    interaction: false, error: null, waits: [] };
}

export const computerUseSnapshotSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    sessionId: z.string().uuid().nullable(),
    visible: z.boolean(),
    takeover: z.boolean(),
    waitingLease: z.boolean(),
    targets: z.array(computerUseTargetSchema).max(32),
    activeTargetId: z.string().uuid().nullable(),
    url: z.string().max(4096),
    title: z.string().max(300),
    isLoading: z.boolean(),
    canGoBack: z.boolean(),
    canGoForward: z.boolean(),
    error: z.string().max(500).nullable(),
    isolatedCheckout: z.boolean(),
    desktop: computerDesktopSchema,
    permissions: desktopPermissionPreparationSchema.default(emptyDesktopPermissionPreparation),
    ...cuaSnapshotFields,
  })
  .strict();
export type ComputerUseSnapshot = z.infer<typeof computerUseSnapshotSchema>;
/** Renderer facts are deeply read only; Main continues to use the wire DTO. */
export type ComputerUseProjection = Readonly<Omit<ComputerUseSnapshot, "targets" | "desktop" | "permissions">> & {
  readonly targets: readonly Readonly<ComputerUseTargetInfo>[];
  readonly desktop: Readonly<Omit<ComputerDesktopState, "capabilities">> & {
    readonly capabilities: Readonly<ComputerDesktopCapability> | null;
  };
  readonly permissions: Readonly<Omit<DesktopPermissionPreparation, "waits">> & {
    readonly waits: readonly Readonly<DesktopPermissionWait>[];
  };
  readonly cuaPreview: Readonly<CuaPreviewState> | null;
};

export type ComputerUseBrowserProjection = Omit<ComputerUseProjection, "permissions" | "revision">;

export const computerUseArtifactPreviewSchema = z
  .object({
    mimeType: z.enum(["image/png", "image/jpeg"]),
    dataUrl: z.string().min(1).max(8_000_000),
  })
  .strict();
export type ComputerUseArtifactPreview = z.infer<
  typeof computerUseArtifactPreviewSchema
>;

export const computerUseUiResultSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("snapshot"),
      snapshot: computerUseSnapshotSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("artifact"),
      preview: computerUseArtifactPreviewSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("permissionRequest"),
      status: z.enum(["accepted", "requestSent", "alreadyGranted"]),
      operationId: z.string().uuid().optional(),
    })
    .strict(),
  ...cuaResultOptions,
  z.object({ kind: z.literal("ok") }).strict(),
]);
export type ComputerUseUiResult = z.infer<typeof computerUseUiResultSchema>;

export function emptyComputerDesktop(): ComputerDesktopState {
  return {
    enabled: false,
    acceptedPlatform: false,
    phase: "idle",
    appKey: null,
    appName: null,
    windowTitle: null,
    foregroundAllowed: false,
    waitingReason: null,
    actionResult: null,
    chrome: "not_connected",
    capabilities: null,
    previewToken: null,
    previewAt: null,
    error: null,
  };
}

export function emptyComputerUseSnapshot(
  sessionId: string | null = null,
): ComputerUseSnapshot {
  return {
    revision: 0,
    sessionId,
    visible: false,
    takeover: false,
    waitingLease: false,
    targets: [],
    activeTargetId: null,
    url: "",
    title: "",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    error: null,
    isolatedCheckout: false,
    desktop: emptyComputerDesktop(),
    permissions: emptyDesktopPermissionPreparation(),
    cuaPreview: null,
  };
}

export function sanitizeComputerUseJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeComputerUseJson);
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (record.type === "image" && typeof record.data === "string") {
    return { type: "image", mimeType: record.mimeType, data: "[image]" };
  }
  if (typeof record.data === "string" && record.data.length > 400) {
    const copy = { ...record, data: "[omitted]" };
    return Object.fromEntries(
      Object.entries(copy).map(([key, nested]) => [
        key,
        sanitizeComputerUseJson(nested),
      ]),
    );
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, nested]) => [
      key,
      sanitizeComputerUseJson(nested),
    ]),
  );
}
