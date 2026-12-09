import { appKey } from "./omp-computer-native-policy.mjs";
export { appKey, bindNativeComputerSession, nativeComputerObservation } from "./omp-computer-native-policy.mjs";
import { restartableComputerController, sanitizeCapabilities, desktopCapabilityReady } from "./omp-computer-controller.mjs";
import { timeComputerEntry, timeComputerProbe, noteComputerResult, computerTimings } from './omp-computer-timing.mjs';
import { z } from "zod";
import { randomUUID } from "node:crypto";

const phaseSchema = z.enum([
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
export const computerContextSchema = z
  .object({
    enabled: z.boolean(),
    acceptedPlatform: z.boolean(),
    sessionId: z.string().uuid(),
    runId: z.string().uuid().nullable(),
    generation: z.number().int().nonnegative(),
    phase: phaseSchema,
    inputAllowed: z.boolean(),
    observeAllowed: z.boolean(),
    foregroundAllowed: z.boolean(),
    authorization: z.enum(["unasked", "allowed", "disabled"]),
    authorized: z.boolean(),
    // Main verifies macOS TCC before it lets this process initialize the native
    // desktop session. Missing is "not checked yet": an older host that never
    // sends this field must not create the worker before the check.
    systemPermissionsReady: z.boolean().optional(),
  })
  .strict();

const READ_ROOT = new Set([
  "capabilities",
  "displays",
  "windows",
  "window",
  "focusedWindow",
  "apps.list",
  "screenshot",
  "display",
]);
const WINDOW_OBSERVE = new Set(["screenshot", "observe", "ax", "find", "ref"]);
const WINDOW_INPUT = new Set([
  "click",
  "doubleClick",
  "move",
  "drag",
  "scroll",
  "type",
  "press",
  "raise",
]);
const ELEMENT_OBSERVE = new Set([
  "value",
  "bounds",
  "attributes",
  "actions",
  "parent",
  "children",
]);
const ELEMENT_INPUT = new Set(["setValue", "type", "perform", "press", "click", "focus"]);

/** @type {z.infer<typeof computerContextSchema> | null} */
let context = null;
/** @type {Array<{ id: string, app: string, appKey: string, title: string, pid?: number }>} */
let windows = [];
/** @type {Array<{ fingerprint: string, controller: AbortController, signal: AbortSignal, input: boolean, sessionId: string, runId: string | null, generation: number, observationRevision: number }>} */
let active = [];
/** @type {{ capabilities: (snapshot: unknown, signal?: AbortSignal) => Promise<unknown> } | null} */
let controller = null;
/** @type {{ mimeType: "image/png" | "image/jpeg", data: string, token: string, runId: string, generation: number, capturedAt: string, windowId: string | null } | null} */
let preview = null;
/** @type {{ id: string, app: string, appKey: string, title: string } | null} */
let target = null;
/** @type {Record<string, unknown> | null} */
let capabilities = null;
let capabilityRevision = 0;
let observationRevision = 0;
const callScopes = new WeakMap();


function resetObservation() {
  observationRevision++;
  windows = [];
  preview = null;
  target = null;
}

export function setComputerContext(input) {
  const next = computerContextSchema.parse(input);
  const runChanged =
    !context ||
    context.sessionId !== next.sessionId ||
    context.runId !== next.runId ||
    context.generation !== next.generation;
  // A worker holds the policy copied at call start. Cancel it before acknowledging
  // reduced grants, including read-only scripts that could keep taking screenshots.
  const grantsReduced = context?.authorized === true && !next.authorized;
  const closeAll = runChanged || grantsReduced || !next.enabled || !next.observeAllowed || next.systemPermissionsReady !== true;
  const closeInput =
    !next.enabled ||
    !next.inputAllowed ||
    next.phase === "user_control" ||
    next.phase === "stopping" ||
    next.phase === "disconnected" ||
    next.phase === "waiting_user" ||
    next.phase === "idle";
  context = next;
  if (runChanged) resetObservation();
  if (closeAll) invalidateComputerCapabilities();
  let abortedInputs = 0;
  if (closeInput || closeAll) {
    for (const scope of active) {
      if ((!scope.input && !closeAll) || scope.controller.signal.aborted) continue;
      scope.controller.abort();
      if (scope.input) abortedInputs += 1;
    }
  }
  return { enabled: next.enabled, phase: next.phase, abortedInputs };
}

/** The Cua tool is the only desktop entry in a worker that carries its binding. */
function cuaExclusive() {
  return process.env.BOSAGENT_CUA_EXCLUSIVE === "1";
}

export function preludeEnabled() {
  // A Cua-bound worker registers its own `computer` tool (omp-cua-extension.ts).
  // Do not also register OMP's native `computer` tool or the eval `computer`
  // prelude: they share the tool name but speak a different action vocabulary
  // (capabilities/windows/run), so a model reaching for the legacy entry has
  // those calls classified by the Cua authorizer, rejected as invalid, and
  // reported as a spurious cancel. Hosts without a Cua backend keep the
  // legacy path as a fallback.
  if (cuaExclusive()) return false;
  // Register the consent entry before authorization; native gates remain closed.
  return context?.enabled === true ||
    (context?.acceptedPlatform === true && context.runId !== null &&
      context.authorization === "unasked" && context.phase === "preparing");
}

/** Policy copied into the native-session worker for every computer run. */
export function computerWorkerPolicy() {
  if (!context) return null;
  return {
    enabled: context.enabled,
    acceptedPlatform: context.acceptedPlatform,
    sessionId: context.sessionId,
    runId: context.runId,
    generation: context.generation,
    phase: context.phase,
    inputAllowed: context.inputAllowed,
    observeAllowed: context.observeAllowed,
    foregroundAllowed: context.foregroundAllowed,
    authorization: context.authorization,
    authorized: context.authorized,
    readOnly: context.readOnly,
  };
}


export function assertComputerClipboard() {
  throw new Error("剪贴板不是默认电脑操作，当前不可用。");
}

function hasFunctionMarker(value, seen = new Set()) {
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Object.prototype.hasOwnProperty.call(value, "__omp_fn")) return true;
  return (Array.isArray(value) ? value : Object.values(value)).some((child) => hasFunctionMarker(child, seen));
}

export function bindController(value, create) {
  resetObservation();
  invalidateComputerCapabilities();
  controller = create ? restartableComputerController(create, () => {
    resetObservation();
    invalidateComputerCapabilities();
  }) : value ?? null;
  return controller;
}

export async function closeComputerSession(signal) {
  signal?.throwIfAborted();
  await controller.reset();
  signal?.throwIfAborted();
  return { content: [{ type: "text", text: "Closed computer session; observe again before further actions" }] };
}

export function computerCatalog() {
  return windows.map((item) => ({ ...item }));
}

export function computerStatus() {
  return {
    enabled: context?.enabled === true,
    phase: context?.phase ?? "idle",
    activeOperations: active.length,
    timings: computerTimings(),
    windows: computerCatalog(),
    capabilities,
    previewToken: preview?.token ?? null,
    preview: preview ? {
      token: preview.token, runId: preview.runId, generation: preview.generation,
      capturedAt: preview.capturedAt, windowId: preview.windowId,
    } : null,
    target,
  };
}

export function computerPreview() {
  return preview ? { mimeType: preview.mimeType, data: preview.data, token: preview.token, runId: preview.runId } : null;
}

function asWindow(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = "id" in value && value.id != null ? String(value.id) : "";
  const app = "app" in value && typeof value.app === "string" ? value.app : "";
  const key = appKey(app);
  if (!id || id.length > 400 || !key) return null;
  const title = "title" in value && typeof value.title === "string" ? value.title.slice(0, 300) : "";
  const pid = "pid" in value && Number.isInteger(value.pid) ? value.pid : undefined;
  return { id, app: app.slice(0, 200), appKey: key, title, ...(pid !== undefined ? { pid } : {}) };
}

function rememberWindows(value) {
  const list = Array.isArray(value) ? value : [];
  const next = [];
  for (const item of list) {
    const window = asWindow(item);
    if (window) next.push(window);
    if (next.length >= 200) break;
  }
  windows = next;
}

function chainOf(params) {
  if (!params || typeof params !== "object") return null;
  if (params.action === "capabilities") return { action: "capabilities" };
  if (params.action === "close") return { action: "close" };
  if (params.action === "run") return { action: "run" };
  if (params.action !== "call" || !Array.isArray(params.chain)) return { action: "invalid" };
  return { action: "call", chain: params.chain };
}

function selectorWindows(selector, known = windows) {
  selector = normalizeWindowSelector(selector);
  if (selector === INVALID_WINDOW_SELECTOR)
    return { windows: [], titleOnly: false, invalid: true };
  if (typeof selector === "string") {
    const found = known.filter((item) => item.id === selector);
    return { windows: found, titleOnly: false, invalid: false };
  }
  if (!selector || typeof selector !== "object" || Array.isArray(selector))
    return { windows: [], titleOnly: false, invalid: false };
  const id = typeof selector.id === "string" ? selector.id : undefined;
  const key = typeof selector.app === "string" ? appKey(selector.app) : undefined;
  const title =
    typeof selector.title === "string" ? selector.title.trim().toLocaleLowerCase() : undefined;
  if (!id && !key && title) return { windows: [], titleOnly: true, invalid: false };
  return {
    titleOnly: false,
    invalid: false,
    windows: known.filter(
      (item) =>
        (id === undefined || item.id === id) &&
        (key === undefined || item.appKey === key) &&
        (title === undefined || item.title.toLocaleLowerCase().includes(title)),
    ),
  };
}

const INVALID_WINDOW_SELECTOR = Symbol("invalid-window-selector");

export function normalizeWindowSelector(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number")
    return Number.isInteger(value) && value >= 0 ? String(value) : INVALID_WINDOW_SELECTOR;
  if (!value || typeof value !== "object" || Array.isArray(value))
    return INVALID_WINDOW_SELECTOR;
  if (typeof value.id === "number") {
    if (!Number.isInteger(value.id) || value.id < 0) return INVALID_WINDOW_SELECTOR;
    return { ...value, id: String(value.id) };
  }
  return value;
}

export function coordinateSafeSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return snapshot;
  return {
    ...snapshot,
    captureMaxWidth: Math.min(1280, typeof snapshot.captureMaxWidth === "number" ? snapshot.captureMaxWidth : 1280),
    captureMaxHeight: Math.min(896, typeof snapshot.captureMaxHeight === "number" ? snapshot.captureMaxHeight : 896),
  };
}

function reject(message, fields = {}) {
  return { ok: false, message, ...fields };
}

/**
 * Decide one computer tool call against the current context and observation.
 * The same function runs in the OMP process and in Main before approval.
 */
export function decideComputerCall(params, state = currentState()) {
  if (hasFunctionMarker(params)) return reject("电脑参数不接受可执行函数。");
  const parsed = chainOf(params);
  if (state?.authorization !== "allowed" || state.authorized !== true)
    return reject("Computer Use 未授权或已关闭，请在应用设置中开启后重试。");
  if (!state?.enabled) return reject("电脑控制未启用。");
  if (!parsed || parsed.action === "invalid") return reject("电脑调用无效。");
  if (parsed.action === "close") return { ok: true, effect: "discover" };
  if (parsed.action === "run") {
    if (params.read_only === true)
      return state.observeAllowed
        ? { ok: true, effect: "discover" }
        : reject("当前不能观察电脑。");
    return state.inputAllowed
      ? { ok: true, effect: "input" }
      : reject("电脑输入已关闭。");
  }
  if (parsed.action === "capabilities") {
    if (!state.observeAllowed) return reject("当前不能读取电脑能力。");
    return { ok: true, effect: "discover" };
  }
  const chain = parsed.chain;
  if (chain.length < 1 || chain.length > 2) return reject("电脑调用链无效。");
  const root = chain[0];
  const step = chain[1];
  if (!root || typeof root.method !== "string" || !Array.isArray(root.args))
    return reject("电脑调用链无效。");
  if (root.method.startsWith("clipboard")) return reject("剪贴板不是默认电脑操作。");
  if (step && (typeof step.method !== "string" || !Array.isArray(step.args)))
    return reject("电脑调用链无效。");
  if (step && (step.method === "clipboard.read" || step.method === "clipboard.write"))
    return reject("剪贴板不是默认电脑操作。");
  if (!step && !READ_ROOT.has(root.method) && root.method !== "ref" && root.method !== "apps.open") {
    if (WINDOW_INPUT.has(root.method) || root.method === "screenshot" || root.method === "elementAt" || root.method === "focusedElement")
      return reject("不能对整个桌面截图、点击或读取焦点元素，请先用 computer.window(id) 选择具体窗口。");
    return reject("不支持这个电脑操作。");
  }
  if (!state.observeAllowed && root.method !== "close")
    return reject("当前不能观察电脑。");
  if (root.method === "screenshot" && !step) return { ok: true, effect: "observe" };
  if (root.method === "display") {
    if (typeof root.args[0] !== "string" || !root.args[0] || ["active", "all"].includes(root.args[0]))
      return reject("请用 computer.displays() 返回的具体显示器 id；默认主显示器截图使用 computer.screenshot()。");
    return !step || step.method === "screenshot"
      ? { ok: true, effect: "observe" } : reject("显示器只支持截图；输入请先选择具体窗口。");
  }
  if (!step && root.method === "apps.list") return { ok: true, effect: "discover" };
  if (!step && root.method === "apps.open")
    return state.inputAllowed ? { ok: true, effect: "input" } : reject("电脑输入已关闭。");
  if (root.method === "ref") {
    if (typeof root.args[0] !== "string" || !root.args[0]) return reject("辅助功能引用无效。");
    // The worker owns ref provenance and resolves the owning window before every native call.
    if (!step || ELEMENT_OBSERVE.has(step.method)) return { ok: true, effect: "observe" };
    if (!ELEMENT_INPUT.has(step.method)) return reject("不支持这个电脑操作。");
    if (!state.inputAllowed) return reject("电脑输入已关闭。");
    return { ok: true, effect: "input" };
  }
  if (!step && (root.method === "windows" || root.method === "displays" || root.method === "capabilities" || root.method === "focusedWindow"))
    return { ok: true, effect: "discover" };
  if (!step && root.method === "window") {
    const selected = selectorWindows(root.args[0], state.windows);
    if (selected.invalid) return reject('窗口 id 无效。请传入 computer.windows() 返回的 id 字符串，例如 computer.window("75890").');
    if (selected.titleOnly) return reject("不能只按窗口标题选择目标。");
    if (selected.windows.length !== 1)
      return reject(selected.windows.length === 0 ? "原窗口不在当前观察中。请先调用 computer.windows() 重新列出窗口。" : "有多个匹配窗口，需要指定具体窗口。");
    return { ok: true, effect: "discover" };
  }
  if (root.method !== "window" || !step) return reject("不支持这个电脑操作。");
  const selected = selectorWindows(root.args[0], state.windows);
  if (selected.invalid) return reject('窗口 id 无效。请传入 computer.windows() 返回的 id 字符串，例如 computer.window("75890").');
  if (selected.titleOnly) return reject("不能只按窗口标题选择目标。");
  if (selected.windows.length !== 1)
    return reject(selected.windows.length === 0 ? "原窗口不在当前观察中。请先调用 computer.windows() 重新列出窗口。" : "有多个匹配窗口，需要指定具体窗口。");
  const target = selected.windows[0];
  if (WINDOW_OBSERVE.has(step.method)) return { ok: true, effect: "observe", appKey: target.appKey, app: target.app };
  if (!WINDOW_INPUT.has(step.method)) return reject("不支持这个电脑操作。");
  if (!state.inputAllowed) return reject("电脑输入已关闭。");
  return { ok: true, effect: "input", appKey: target.appKey, app: target.app };
}

function currentState() {
  if (!context) return null;
  return {
    enabled: context.enabled,
    authorization: context.authorization,
    authorized: context.authorized,
    observeAllowed: context.observeAllowed,
    inputAllowed: context.inputAllowed,
    foregroundAllowed: context.authorized,
    windows,
  };
}

function targetForApproval(params) {
  const parsed = chainOf(params);
  if (parsed?.action !== "call") return null;
  const root = parsed.chain[0];
  if (root?.method !== "window") return null;
  return selectorWindows(root.args?.[0], windows).windows.length === 1
    ? selectorWindows(root.args?.[0], windows).windows[0]
    : null;
}

function needsLease() {
  return context?.enabled && ["preparing", "waiting_resource", "waiting_permission"].includes(context.phase);
}

/**
 * Runs before OMP's own prelude approval so invalid calls fail with the real
 * reason instead of a generic "denied by user". Missing app grants pass
 * through: OMP's approval card (exec) or enter() (read) grants them.
 */
export function assertApprovable(params) {
  // The Cua tool also uses the name `computer`, so this prelude gate sees its
  // arguments too. Its schema and approval contract belong to Main; the legacy
  // chain parser must not judge (or reject) a Cua action.
  if (cuaExclusive()) return;
  const parsed = chainOf(params);
  if (!parsed || parsed.action === "invalid") return;
  if (context?.authorization === "unasked") return;
  const state = currentState();
  const decision = decideComputerCall(params, needsLease() ? { ...state, inputAllowed: true, observeAllowed: true } : state);
  if (!decision.ok) throw new Error(decision.message);
}

function untilAborted(signal, promise) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("电脑操作已取消。"));
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("电脑操作已取消。"));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * @param session OMP ToolSession; it carries no interactive UI.
 * @param callContext EvalPreludeContext; `context` is the AgentToolContext with `ui`.
 */
export const enter = timeComputerEntry(enterComputer, () => context);
async function enterComputer(session, params, callContext) {
  // The Cua tool replaces this entry point. A stale caller must fail with a
  // clear reason rather than the misleading "request cancelled" that comes
  // from the legacy approval card.
  if (cuaExclusive())
    throw new Error("原生电脑控制入口已停用，请使用 computer 工具（list_apps / list_windows / observe / act）。");
  const observedGeneration = context?.generation;
  // The native DesktopSession is created by the first capability probe. macOS
  // can keep an already-running process at its old TCC state, so the worker
  // must not be created before Main confirms both system permissions. Main
  // performs the probe itself after that check; this process then reuses the
  // session it created. A missing flag is treated as not checked.
  let systemReady = context?.systemPermissionsReady === true;
  // Main probes on preparation. Repeating that RPC before every helper stalls
  // hot calls; native execution still checks its live permissions on dispatch.
  const reported = capabilities;
  if (context?.authorization === "unasked" && params?.action !== "close") {
    assertApprovable(params);
    const ui = callContext?.context?.ui;
    if (!ui || callContext?.context?.hasUI === false || !callContext?.toolCallId)
      throw new Error("无法申请 Computer Use 授权，请重新发起操作。");
    const selected = await untilAborted(callContext.signal, ui.select(
      "允许 Computer Use 操作电脑？", ["Approve", "Deny"], {
        bosagentApproval: { toolCallId: callContext.toolCallId, toolName: "computer", toolArgs: JSON.stringify(params), providerSafety: false },
      },
    ));
    if (selected !== "Approve") throw new Error("用户未允许 Computer Use。可在设置中开启后重试。");
    // Main checks TCC while it handles this consent card. If that check
    // passed, the worker was created by Main; do not ask for the resource a
    // second time or probe it here.
    if (!systemReady) systemReady = context?.systemPermissionsReady === true;
  }
  const needsSystemPermission = !systemReady || (reported && !desktopCapabilityReady(reported));
  // Read-only prelude calls do not pass OMP's mutation approval. Use the same
  // typed Main bridge to acquire the resource; Main auto-acknowledges discovery.
  if ((needsLease() || needsSystemPermission) && params?.action !== "close") {
    assertApprovable(params);
    const ui = callContext?.context?.ui;
    if (!ui || callContext?.context?.hasUI === false || !callContext?.toolCallId)
      throw new Error("无法申请电脑控制权，请重新发起操作。");
    const selected = await untilAborted(callContext.signal, ui.select(
      "等待电脑控制权。", ["Approve", "Deny"], {
        bosagentApproval: { toolCallId: callContext.toolCallId, toolName: "computer", toolArgs: JSON.stringify(params), providerSafety: false },
      },
    ));
    if (context?.generation !== observedGeneration &&
        !(params?.action === "call" && params.chain?.length === 1 && ["windows", "displays", "capabilities"].includes(params.chain[0]?.method)))
      throw new Error("系统权限已准备，原观察已过期。请重新调用 computer.windows() 并观察目标，不要重放之前的点击或输入。");
    // The user approved the pending lease; the lease itself is granted by Main
    // through `tryAcquire` at execution time. Treating a still-outstanding
    // lease as a cancellation misreports a normal, in-flight grant and blocks
    // read-only prelude calls (capabilities/windows/displays) that never need
    // the lease in the first place.
    if (selected !== "Approve") throw new Error("电脑控制请求已取消。");
  }
  let decision = decideComputerCall(params);
  if (!decision.ok) throw new Error(decision.message);
  const input = decision.effect === "input";
  const controller = new AbortController();
  const fingerprint = JSON.stringify(params?.action === "call" ? params.chain : params?.action);
  if (input && active.some((item) => item.input && item.fingerprint === fingerprint))
    throw new Error("相同的电脑输入正在执行。");
  const signals = [controller.signal];
  if (callContext?.signal) signals.push(callContext.signal);
  const signal = signals.length === 1 ? controller.signal : AbortSignal.any(signals);
  const scope = { fingerprint, controller, signal, input,
    sessionId: context.sessionId, runId: context.runId, generation: context.generation, observationRevision };
  active.push(scope);
  callScopes.set(params, scope);
  return {
    signal,
    finish() {
      const index = active.indexOf(scope);
      if (index >= 0) active.splice(index, 1);
    },
  };
}


export function note(params, result) {
  noteComputerResult(params, result);
  // Tool results can outlive the call's run or permission boundary. Their old
  // success/error must not replace or invalidate the current run's facts.
  const scope = callScopes.get(params);
  if (scope && (scope.signal.aborted || scope.sessionId !== context?.sessionId ||
      scope.runId !== context?.runId || scope.generation !== context?.generation ||
      scope.observationRevision !== observationRevision)) return;
  if (result?.isError === true) { invalidateComputerCapabilities(); return; }
  const parsed = chainOf(params);
  if (!parsed || !["call", "run"].includes(parsed.action)) {
    if (parsed?.action === "capabilities" && result?.details && typeof result.details === "object") {
      invalidateComputerCapabilities();
      capabilities = sanitizeCapabilities(result.details);
    }
    return;
  }
  const observation = result?.details?.bosagentObservation;
  if (observation && (observation.sessionId !== context?.sessionId || observation.runId !== context?.runId ||
      observation.generation !== context?.generation || !context?.enabled || !context.authorized)) return;
  const root = parsed.chain?.[0];
  const value = result?.details?.value;
  if (root?.method === "windows") rememberWindows(value);
  if (root?.method === "apps.open") {
    const window = asWindow(value?.window);
    if (window) windows = [...windows.filter(item => item.id !== window.id), window];
  }
  if (context?.enabled && context.authorized && observation &&
      observation.sessionId === context.sessionId && observation.runId === context.runId &&
      observation.generation === context.generation && Array.isArray(observation.windows)) {
    rememberWindows(observation.windows);
    target = windows.find(item => item.id === observation.targetId) ?? null;
  }
  const selected = targetForApproval(params);
  if (selected) target = selected;
  const images = Array.isArray(result?.content)
    ? result.content.filter((item) => item?.type === "image" && typeof item.data === "string")
    : [];
  const image = images.at(-1);
  if (image && image.data.length <= 2_000_000 && context?.runId) {
    const captures = result?.details?.screenshots;
    const capture = Array.isArray(captures) ? captures.filter((item) => item?.silent !== true).at(-1) : null;
    if (typeof capture?.capturedAt !== "string" || !Number.isFinite(Date.parse(capture.capturedAt))) return;
    const capturedWindow = capture.target != null ? String(capture.target) : null;
    if (capturedWindow) target = windows.find((item) => item.id === capturedWindow) ??
      (capturedWindow.startsWith("display:") ? { id: capturedWindow, appKey: "desktop", app: "Desktop", title: capturedWindow } : null);
    preview = {
      mimeType: image.mimeType === "image/jpeg" ? "image/jpeg" : "image/png",
      data: image.data,
      token: randomUUID(), runId: context.runId, generation: context.generation,
      capturedAt: capture.capturedAt, windowId: capturedWindow || null,
    };
  }
  if (result?.details?.backend) {
    invalidateComputerCapabilities();
    capabilities = sanitizeCapabilities(result.details);
  }
}

export const probeComputer = timeComputerProbe(probe);
export function invalidateComputerCapabilities() { capabilities = null; capabilityRevision++; }
async function probe(signal) {
  invalidateComputerCapabilities();
  const observedController = controller, revision = capabilityRevision;
  if (!observedController?.capabilities) return { available: false, reason: "no-session" };
  try {
    const value = await observedController.capabilities(
      {
        cwd: "/",
        sessionId: context?.sessionId ?? "computer",
        captureMaxWidth: 1280,
        captureMaxHeight: 800,
        display: "all",
        readOnly: true,
      },
      signal,
    );
    signal?.throwIfAborted();
    if (controller !== observedController || revision !== capabilityRevision)
      return { available: false, reason: "probe-expired" };
    if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.backend !== "string" || !value.backend)
      return { available: false, reason: "invalid-capabilities" };
    capabilities = sanitizeCapabilities(value);
    return { available: true, capabilities };
  } catch (error) {
    return {
      available: false,
      reason: error instanceof Error ? error.message.slice(0, 300) : "probe-failed",
    };
  }
}

export function testingReset() {
  context = null;
  resetObservation();
  active = [];
  controller = null;
  preview = null;
  invalidateComputerCapabilities();
}
