import {
  cuaActionMutates,
  cuaComputerParamsSchema,
  cuaResultSchema,
  cuaResultSummary,
  type CuaComputerParams,
  type CuaStep,
  type CuaValue,
  type CuaCheckpointResult,
} from "../src/shared/cua-computer";
import { cuaSequenceChecks } from "../src/shared/cua-conditions";
import { cuaToolParameters, invalidComputerRequest } from "./omp-cua-parameters";
import { cuaToolGuidance } from "./omp-cua-guidance";
import { createHostExtensionBridge } from "./omp-extension-bridge";

const unavailableCodes = new Set(["DRIVER_NOT_FOUND", "DRIVER_DISCONNECTED", "DRIVER_INCOMPATIBLE", "DESKTOP_UNAVAILABLE", "PERMISSION_DENIED"]);
const shellTools = new Set(["bash", "powershell", "eval", "run_scoped_command"]);
const driverReference = /(?:^|[^\w.-])(?:cua-driver(?:\.exe)?|CuaDriver\.app)(?![\w.-])/i;

function backgroundTypingHint(input: CuaComputerParams, value: CuaValue): string | undefined {
  if (value.kind !== "observation" || value.inputBlocked || value.foregroundRecovery === "unconfirmed" ||
      (input.action !== "act" && input.action !== "act_sequence") || input.delivery === "foreground" ||
      input.targetRef !== value.targetRef || !value.elements.length) return;
  const index = input.action === "act" ? 0 : input.gestures.length - 1;
  const gesture = input.action === "act" ? input.gesture : input.gestures[index];
  const step = value.steps?.at(-1);
  if (gesture?.type !== "type" || step?.index !== index) return;
  const checkpointFailed = value.checkpoints?.some(check => check.afterStep === index + 1 && check.status === "failed");
  if (step.status !== "unknown" && step.code !== "ACTIVATION_BLOCKED" && !checkpointFailed) return;
  return 'Inspect the fresh observation and screenshot. If they clearly show that the intended non-submitting field is still empty, use one act with a type gesture, delivery:"foreground", the new observationId and the observed field elementRef. Main handles approval. Never replay the sequence or any action that may have submitted. If the field state is unclear, observe it before deciding.';
}

/**
 * The single model-facing desktop tool. Main owns consent, ownership and the
 * Driver; this extension only forwards a structured request and renders the
 * normalized result. It never learns the Driver endpoint or binary path.
 */
export default function (pi: any) {
  const bridge = createHostExtensionBridge({
    url: process.env.BOSAGENT_CUA_TOOL_URL,
    token: process.env.BOSAGENT_CUA_TOOL_TOKEN,
    directory: process.env.BOSAGENT_CUA_SESSION_DIRECTORY,
    unavailableMessage: "Computer tool binding unavailable",
    invalidMessage: "Invalid computer tool binding",
  })!;

  let desktopFailure: string | undefined;
  let candidates: string[] = [];
  const observed = new Map<string, { needsAlternate: boolean; inputBlocked: boolean; emptyTreeId?: string }>();
  const alternate = (targetRef: string) => candidates.includes(targetRef)
    ? candidates.find(candidate => candidate !== targetRef && !observed.has(candidate)) : undefined;
  const checkAlternate = (targetRef: string) => {
    const next = alternate(targetRef);
    return next ? `Observe the other candidate ${next} read-only before requesting foreground input.` : undefined;
  };
  const preflight = (input: CuaComputerParams) => {
    if (input.action !== "act" && input.action !== "act_sequence") return;
    const findings = observed.get(input.targetRef);
    if (findings?.inputBlocked)
      return { code: "ACTIVATION_BLOCKED", message: "Input to this exact window is blocked for this control segment. Stop all input to it, including after a new observation. Check other candidates read-only, or report the blocker." };
    const { error } = cuaSequenceChecks(input);
    if (error) return { code: "INVALID_REQUEST", message: `${error} Correct the plan before retrying.` };
    const first = input.action === "act" ? input.gesture : input.gestures[0];
    if (findings?.emptyTreeId === input.observationId && first &&
        (((first.type === "click" || first.type === "double_click") && !("x" in first.at)) ||
          (first.type === "type" && first.elementRef)))
      return { code: "INVALID_REQUEST", message: "The current observation has no accessibility controls. Do not guess a label or elementRef. Use a verified coordinate from the current image or a known shortcut." };
    if (input.delivery === "foreground" && findings?.needsAlternate) {
      const message = checkAlternate(input.targetRef);
      if (message) return { code: "ACTIVATION_BLOCKED", message };
    }
  };
  pi.on("before_agent_start", () => { desktopFailure = undefined; candidates = []; observed.clear(); });
  pi.on("tool_call", (event: { toolName: string; input?: Record<string, unknown> }) => {
    if (!desktopFailure) return;
    const command = event.input?.command ?? event.input?.code;
    if ((event.toolName === "computer" && event.input?.action !== "release") ||
        (shellTools.has(event.toolName) && typeof command === "string" && driverReference.test(command)))
      return { block: true, reason: desktopFailure };
  });

  pi.registerTool({
    name: "computer",
    label: "Computer use",
    // One tool carries both discovery and input. Deciding the tier from the
    // exact action keeps a directory read from being labelled as a desktop
    // mutation, and keeps an `act` from being auto-approved as a safe read.
    approval: (args: unknown) => {
      const parsed = cuaComputerParamsSchema.safeParse(args);
      if (!parsed.success) {
        // A Main approval refusal would make OMP report "denied by user".
        const { code, outcome, message } = invalidComputerRequest(parsed.error);
        return { tier: "exec", policy: "deny", reason: `${code} (${outcome}): ${message}` };
      }
      const blocked = preflight(parsed.data);
      if (blocked)
        return { tier: "exec", policy: "deny", reason: `${blocked.code} (not_executed): ${blocked.message}` };
      // Even discovery needs the one-time product consent. A bare tier lets
      // OMP skip Main (also in Full access), leaving execution to reject an
      // unasked user. Main silently reuses saved consent for ordinary calls;
      // only first consent or a new foreground scope becomes a visible card.
      return { tier: cuaActionMutates(parsed.data.action) ? "write" : "read", policy: "prompt" };
    },
    loadMode: "essential",
    description: cuaToolGuidance,
    parameters: cuaToolParameters(),
    async execute(
      toolCallId: string,
      raw: unknown,
      signal: AbortSignal | undefined,
      _update: unknown,
      ctx: any,
    ) {
      const fail = (code: string, message: string, outcome?: "unknown" | "not_executed", steps?: CuaStep[], checkpoints?: CuaCheckpointResult[]) => ({
        content: [{ type: "text", text: JSON.stringify({ code, message, ...(outcome ? { outcome } : {}), ...(steps ? { steps } : {}), ...(checkpoints ? { checkpoints } : {}) }) }],
        details: { code, message, ...(outcome ? { outcome } : {}), ...(steps ? { steps } : {}), ...(checkpoints ? { checkpoints } : {}) },
        isError: true,
      });
      try {
        // Child agents and nested entries never receive GUI authority.
        if (!bridge.isOwningMainSession(ctx))
          return fail("permission_denied", "Computer use is limited to the owning main session.");
        const parsed = cuaComputerParamsSchema.safeParse(raw);
        if (!parsed.success) {
          const { code, outcome, message } = invalidComputerRequest(parsed.error);
          return fail(code, message, outcome);
        }
        const input = parsed.data;
        const blocked = preflight(input);
        if (blocked) return fail(blocked.code, blocked.message, "not_executed");
        const response = await bridge.postJson(
          "/computer",
          { toolCallId, input },
          { signal, timeoutMs: 120_000 },
        );
        const result = cuaResultSchema.parse(await response.json());
        if (!result.ok) {
          if (unavailableCodes.has(result.error.code)) {
            desktopFailure = `${result.error.code}: ${result.error.message} Stop this desktop task and report the error. Do not use the Driver CLI or request shell approval to continue.`;
            return fail(result.error.code, desktopFailure, result.error.outcome, result.steps, result.checkpoints);
          }
          if (input.action === "open_app" && result.error.code === "INVALID_REQUEST" && result.error.outcome === "not_executed")
            return fail(result.error.code, `${result.error.message} No app was opened. Call list_apps again and retry once with the exact complete appRef returned for the intended app; do not guess or shorten it.`);
          if (input.action === "list_windows" && input.appRef && result.error.code === "INVALID_REQUEST" && result.error.outcome === "not_executed")
            return fail(result.error.code, `${result.error.message} Call list_apps again and use the exact complete appRef for the intended app; do not guess or shorten it.`);
          return fail(result.error.code, result.error.message, result.error.outcome, result.steps, result.checkpoints);
        }
        const value = result.value;
        if (value.kind === "released") { candidates = []; observed.clear(); }
        if (input.action === "list_windows" && input.observeApp && value.kind === "windows")
          candidates = value.items.slice(0, 3).map(item => item.targetRef);
        let next: string | undefined;
        if (value.kind === "observation") {
          const needsAlternate = !!(value.foregroundRecommended || value.accessibilityStatus);
          observed.set(value.targetRef, { needsAlternate,
            inputBlocked: value.inputBlocked === true || value.foregroundRecovery === "unconfirmed",
            emptyTreeId: value.elements.length ? undefined : value.observationId });
          if (needsAlternate) next = checkAlternate(value.targetRef);
        }
        const summary = [cuaResultSummary(value), next, backgroundTypingHint(input, value)].filter(Boolean).join(" ");
        const image = "image" in value && value.image ? value.image : undefined;
        // The image travels in its own multimodal content block. Serializing
        // its base64 into text as well inflates every later model request.
        const textValue = image ? { ...value, image: { mimeType: image.mimeType, width: image.width, height: image.height } } : value;
        const artifactId = "artifactId" in value ? value.artifactId : undefined;
        const parts: any[] = [
          {
            type: "text",
            text: JSON.stringify({
              action: input.action,
              result: textValue,
              summary,
              ...(artifactId ? { artifactId } : {}),
            }),
          },
        ];
        const supportsImage = Array.isArray(ctx.model?.input)
          ? ctx.model.input.includes("image")
          : false;
        if (image && supportsImage)
          parts.push({ type: "image", mimeType: image.mimeType, data: image.data });
        if (image && !supportsImage)
          parts[0] = {
            type: "text",
            text: JSON.stringify({
              action: input.action,
              result: { ...value, image: undefined },
              summary,
              notice:
                "The current model cannot receive images. Use the returned element structure instead, and tell the user the screenshot was not shown to you.",
              ...(artifactId ? { artifactId } : {}),
            }),
          };
        return {
          content: parts,
          details: {
            kind: value.kind,
            ...(artifactId ? { artifactId } : {}),
          },
        };
      } catch {
        return fail(
          signal?.aborted ? "cancelled" : "invalid_request",
          signal?.aborted
            ? "Computer action cancelled."
            : "Computer action failed. No desktop change is confirmed; re-observe before trying again.",
        );
      }
    },
  });
}
