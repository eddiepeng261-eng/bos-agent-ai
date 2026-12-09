import { createHash } from "node:crypto";
import { z } from "zod";

const identitySchema = z
  .object({
    sessionId: z.string().uuid(),
    runId: z.string().uuid(),
    connectionId: z.string().uuid(),
    generation: z.number().int().nonnegative(),
    role: z.literal("root"),
    mode: z.literal("agent"),
    sourceCwd: z.string().max(4096).nullable(),
    executionCwd: z.string().max(4096).nullable(),
  })
  .strict();
const credentials = {
  agentToken: z.string().regex(/^[a-f0-9]{64}$/),
  peerToken: z.string().regex(/^[a-f0-9]{64}$/),
};
export const relayControlSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("initialize"),
      identity: identitySchema,
      ...credentials,
    })
    .strict()
    .refine((v) => v.agentToken !== v.peerToken),
  z.object({ type: z.literal("stop") }).strict(),
]);
export const relayConnectionSchema = z
  .object({
    identity: identitySchema,
    ...credentials,
    endpoint: z.string().refine((value) => {
      try {
        const url = new URL(value);
        return (
          url.protocol === "http:" &&
          url.hostname === "127.0.0.1" &&
          Number(url.port) > 0 &&
          url.pathname === "/" &&
          !url.search &&
          !url.hash &&
          !url.username &&
          !url.password
        );
      } catch {
        return false;
      }
    }),
  })
  .strict()
  .refine((v) => v.agentToken !== v.peerToken);

export async function startWithPortRetries(findPort, start) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = await findPort();
    try {
      return start(port);
    } catch (error) {
      if (error?.code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error("Managed browser relay failed to bind after three attempts");
}

const contextSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("begin"),
      identity: identitySchema,
      endpoint: z.string(),
      agentToken: credentials.agentToken,
    })
    .strict(),
  z
    .object({
      action: z.literal("resume"),
      identity: identitySchema,
      endpoint: z.string(),
      agentToken: credentials.agentToken,
    })
    .strict(),
  z.object({ action: z.literal("suspend"), identity: identitySchema }).strict(),
  z.object({ action: z.literal("end"), identity: identitySchema }).strict(),
]);
let active = null,
  paused = null,
  poisoned = false;
let contextTransition = Promise.resolve();
function sameRun(left, right) {
  return [
    "sessionId",
    "runId",
    "generation",
    "role",
    "mode",
    "sourceCwd",
    "executionCwd",
  ].every((key) => left[key] === right[key]);
}
function bounded(promise, ms = 2000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error("Native browser release could not be confirmed")),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}
export async function setBrowserContext(input, nativeOwnerId, releaseOwner) {
  const command = contextSchema.parse(input);
  if (["ask", "plan"].includes(process.env.BOSAGENT_PERMISSION_PROFILE))
    throw new Error("Browser execution is disabled in this mode");
  if (!nativeOwnerId) throw new Error("Native browser owner is unavailable");
  // Revoke synchronously, before any release await or competing native command.
  if (
    command.action === "end" &&
    !active &&
    paused &&
    sameRun(paused, command.identity) &&
    paused.connectionId === command.identity.connectionId
  ) {
    paused = null;
    await contextTransition;
    return { active: false };
  }
  if (command.action === "suspend" || command.action === "end") {
    if (
      !active ||
      !sameRun(active.identity, command.identity) ||
      active.identity.connectionId !== command.identity.connectionId
    )
      throw new Error("Browser context is stale");
    const previous = active;
    active = null;
    previous.controller.abort();
    paused = command.action === "suspend" ? previous.identity : null;
    contextTransition = contextTransition.then(async () => {
      try {
        await bounded(
          Promise.all([
            Promise.all([...previous.pending]),
            releaseOwner(nativeOwnerId),
          ]),
        );
      } catch (error) {
        poisoned = true;
        paused = null;
        throw error;
      }
    });
    await contextTransition;
    return { active: false };
  }
  await contextTransition;
  if (poisoned || active) throw new Error("Browser context cannot be replaced");
  if (
    command.action === "resume" &&
    (!paused ||
      !sameRun(paused, command.identity) ||
      paused.connectionId === command.identity.connectionId)
  )
    throw new Error("Browser resume is stale");
  if (command.action === "begin" && paused)
    throw new Error("A suspended browser run must be ended first");
  // Reuse endpoint validation without constructing any durable configuration.
  relayConnectionSchema.parse({
    identity: command.identity,
    endpoint: command.endpoint,
    agentToken: command.agentToken,
    peerToken:
      command.agentToken === "f".repeat(64) ? "e".repeat(64) : "f".repeat(64),
  });
  active = {
    identity: command.identity,
    endpoint: command.endpoint,
    agentToken: command.agentToken,
    nativeOwnerId,
    controller: new AbortController(),
    pending: new Set(),
  };
  paused = null;
  return { active: true };
}
function current(session) {
  if (
    !active ||
    active.controller.signal.aborted ||
    session?.getSessionId?.() !== active.nativeOwnerId
  )
    throw new Error("Managed browser context is unavailable：内置浏览器尚未就绪或控制已结束，并非网站授权被拒绝。请重新发起任务；仍失败时重启 Bosagent 后重试。");
  return active;
}
const DEFAULT_BROWSER_METHODS = new Set([
  "url",
  "title",
  "goto",
  "back",
  "forward",
  "reload",
  "frames",
  "dialog",
  "handleDialog",
  "observe",
  "ariaSnapshot",
  "a11y",
  "screenshot",
  "click",
  "dblclick",
  "hover",
  "focus",
  "check",
  "uncheck",
  "keyDown",
  "keyUp",
  "mouseMove",
  "mouseDown",
  "mouseUp",
  "clickAt",
  "wheel",
  "type",
  "fill",
  "press",
  "scroll",
  "scrollIntoView",
  "select",
  "text",
  "html",
  "value",
  "attr",
  "count",
  "box",
  "styles",
  "isVisible",
  "isEnabled",
  "isChecked",
  "isHidden",
  "waitFor",
  "waitForSelector",
  "waitForText",
  "waitForUrl",
  "id",
  "ref",
  "frame",
  "boundingBox",
]);
function assertParameters(parameters) {
  const containsFunction = (value, seen = new Set()) => {
    if (!value || typeof value !== "object" || seen.has(value)) return false;
    seen.add(value);
    if (Object.prototype.hasOwnProperty.call(value, "__omp_fn")) return true;
    return (Array.isArray(value) ? value : Object.values(value)).some((item) => containsFunction(item, seen));
  };
  if (containsFunction(parameters))
    throw new Error("Browser parameters cannot contain executable functions");
  const app = parameters?.app;
  if (
    app &&
    (app.cdp_url !== undefined ||
      app.path !== undefined ||
      app.args !== undefined ||
      app.relay === false)
  )
    throw new Error("Browser discovery is managed by Bosagent：请省略 app 连接参数，使用应用内置浏览器；无需安装或连接 Chrome relay 扩展。");
  if (parameters?.downloads !== undefined)
    throw new Error("Browser downloads are disabled");
  if (parameters?.init_scripts != null || parameters?.action === "run")
    throw new Error("Browser page scripts are disabled");
  if (parameters?.action === "call") {
    const chain = parameters.chain;
    if (!Array.isArray(chain) || chain.length === 0)
      throw new Error("Browser call is invalid");
    for (const step of chain)
      if (
        !step ||
        typeof step.method !== "string" ||
        !DEFAULT_BROWSER_METHODS.has(step.method)
      )
        throw new Error("Browser page scripts are disabled");
  }
}
export function managedBrowserKind(parameters, session) {
  assertParameters(parameters);
  const context = current(session);
  return { kind: "relay", cdpUrl: context.endpoint };
}
export function enterBrowser(session, parameters, callContext) {
  assertParameters(parameters);
  const context = current(session);
  let finish;
  const pending = new Promise((done) => {
    finish = () => {
      context.pending.delete(pending);
      done();
    };
  });
  context.pending.add(pending);
  return {
    signal: callContext?.signal
      ? AbortSignal.any([context.controller.signal, callContext.signal])
      : context.controller.signal,
    finish,
  };
}
export function managedHeaders(browserWSEndpoint) {
  if (!active || active.controller.signal.aborted)
    throw new Error("Managed browser connection is revoked");
  const endpoint = new URL(browserWSEndpoint),
    owned = new URL(active.endpoint);
  if (
    endpoint.protocol !== "ws:" ||
    endpoint.host !== owned.host ||
    endpoint.pathname !== "/cdp" ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.username ||
    endpoint.password
  )
    throw new Error("Browser endpoint is not owned by this run");
  return { Authorization: "Bearer " + active.agentToken };
}
export async function connectManagedBrowser(puppeteer, kind, options) {
  const context = active;
  if (!context || kind.kind !== "relay" || kind.cdpUrl !== context.endpoint)
    throw new Error("Browser relay context is unavailable");
  const signal = options.signal
    ? AbortSignal.any([
        context.controller.signal,
        options.signal,
        AbortSignal.timeout(10_000),
      ])
    : AbortSignal.any([context.controller.signal, AbortSignal.timeout(10_000)]);
  let data;
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await fetch(context.endpoint + "/json/version", {
      headers: { Authorization: "Bearer " + context.agentToken },
      signal,
      redirect: "error",
    });
    if (response.status === 200) {
      const text = await response.text();
      if (Buffer.byteLength(text) > 65536)
        throw new Error("Browser discovery exceeds limits");
      data = JSON.parse(text);
      break;
    }
    if (response.status !== 503)
      throw new Error("Browser relay authentication failed");
    await new Promise((done, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        done();
      }, 100);
      const abort = () => {
        clearTimeout(timer);
        reject(new Error("Browser discovery cancelled"));
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  }
  if (!data || active !== context || signal.aborted)
    throw new Error("Browser relay did not become ready");
  const browser = await puppeteer.connect({
    browserWSEndpoint: data.webSocketDebuggerUrl,
    headers: managedHeaders(data.webSocketDebuggerUrl),
    defaultViewport: null,
    protocolTimeout: 30_000,
  });
  if (active !== context || signal.aborted) {
    browser.disconnect();
    throw new Error("Browser connection was revoked");
  }
  return browser;
}

export function browserImageDigests(content) {
  return content
    .filter(
      (item) =>
        item?.type === "image" &&
        ["image/png", "image/jpeg", "image/webp"].includes(item.mimeType) &&
        typeof item.data === "string",
    )
    .map((item) => ({
      mimeType: item.mimeType,
      sha256: createHash("sha256")
        .update(Buffer.from(item.data, "base64"))
        .digest("hex"),
    }));
}

// The legacy BrowserImages field carries both native screenshot sources.
// Match the actual bytes, and retain the source operation after normalization.
function screenshotPresentationSource(output, displays) {
  const source = browserImageDigests([output])[0];
  return source && displays.find(
      (display) =>
        display?.type === "status" &&
        ["browser", "computer"].includes(display.event?.op) &&
        display.event.bosagentBrowserImages?.some(
          (image) =>
            image.mimeType === source.mimeType &&
            image.sha256 === source.sha256,
        ),
    )?.event;
}
export function browserPresentationInput(output, displays) {
  return !!screenshotPresentationSource(output, displays);
}
export function browserPresentationProof(output, image, displays) {
  const source = screenshotPresentationSource(output, displays);
  return source
    ? {
        op: source.op,
        detail: "Screenshot presentation",
        bosagentBrowserImages: browserImageDigests([image]),
      }
    : undefined;
}
