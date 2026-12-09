import { OpenAiCompatibleCatalogClient } from "./omp/openai-compatible-catalog.js";
import { app, type BrowserWindow } from "electron";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CredentialStore } from "./credential-store.js";
import { authSnapshotSchema } from "../shared/auth-types.js";
import { createLocalOAuthVault } from "./local-credential-store.js";
import { resolveOmpDataPaths } from "./omp/data-paths.js";
import { OmpDesktopProjection } from "./omp/desktop-projection.js";

// Invalid credential value used only in an isolated desktop boundary check.
export const CREDENTIAL_SMOKE_VALUE = "bosagent-credential-boundary-invalid-sentinel";
export const CREDENTIAL_SMOKE_CUSTOM_LABEL = "受控兼容模型服务";
export const CREDENTIAL_SMOKE_CUSTOM_BASE_URL = "http://127.0.0.1:11434/v1";
export const CREDENTIAL_SMOKE_CUSTOM_MODEL_ID = "credential-smoke-compatible-model";

import {
  assertNoPlaintext as assertNoPlaintextSecret,
  waitForDom,
} from "./smoke-harness.js";

const assertNoPlaintext = (root: string) =>
  assertNoPlaintextSecret(
    root,
    CREDENTIAL_SMOKE_VALUE,
    "Credential sentinel was persisted as plaintext",
  );

const waitFor = (window: BrowserWindow, selector: string) =>
  waitForDom(window, `document.querySelector(${JSON.stringify(selector)})`, {
    timeoutMs: 5000,
    errorPrefix: "Original auth control did not render",
  });

async function clickOriginalAuthControl(window: BrowserWindow, expression: string): Promise<void> {
  window.show(); window.focus();
  const point = await window.webContents.executeJavaScript(`(async () => {
    const item = ${expression}; if (!item) throw new Error('Original auth control is unavailable');
    item.scrollIntoView({block:'center'});
    const deadline = Date.now()+1500; let previous = '';
    while (Date.now()<deadline) {
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const rect = item.getBoundingClientRect(); const point = {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
      const position = JSON.stringify(point);
      if (position === previous && item.contains(document.elementFromPoint(point.x,point.y))) return point;
      previous = position;
    }
    throw new Error('Original auth control is obscured');
  })()`);
  window.webContents.focus();
  window.webContents.sendInputEvent({type:"mouseMove",...point});
  window.webContents.sendInputEvent({type:"mouseDown",button:"left",clickCount:1,...point});
  window.webContents.sendInputEvent({type:"mouseUp",button:"left",clickCount:1,...point});
}

const waitAuthCondition = (window: BrowserWindow, expression: string) =>
  waitForDom(window, expression, {
    timeoutMs: 15000,
    errorPrefix: "Credential control did not settle",
  });

async function click(window: BrowserWindow, selector: string) {
  await waitAuthCondition(
    window,
    `document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`,
  );
  await clickOriginalAuthControl(
    window,
    `document.querySelector(${JSON.stringify(selector)})`,
  );
}

async function removeConnection(window: BrowserWindow, id: string) {
  await click(window, `[data-testid="connection-delete-${id}"]`);
  await click(window, '[data-testid="connection-delete-confirm"]');
  await waitAuthCondition(
    window,
    `!document.querySelector('[data-testid="connection-row-${id}"]')`,
  );
}

async function selectOfficialProvider(window: BrowserWindow, id: string): Promise<void> {
  const label = id === "openai" ? "GPT (OpenAI)" : "Claude (Anthropic)";
  await click(window, '[data-testid="official-provider-select"]');
  await click(window, `[data-testid="official-provider-${id}"]`);
  await waitAuthCondition(window,
    `document.querySelector('[data-testid="official-provider-select"]')?.getAttribute('aria-label') === ${JSON.stringify(label)}`);
}

async function expectOfficialKeyForm(window: BrowserWindow, provider: string): Promise<void> {
  await selectOfficialProvider(window, provider);
  await waitFor(window, `[data-testid="save-official-key-${provider}"]`);
  const accountAction = await window.webContents.executeJavaScript(
    `Boolean(document.querySelector('[data-testid="official-oauth-authorize"], [data-testid="official-use-oauth"], [data-testid="official-use-api-key"]'))`,
  );
  if (accountAction) throw new Error(`${provider} still offers account authorization`);
}

async function verifyApiKeyOnlyOnboarding(window: BrowserWindow, root: string): Promise<void> {
  const vault = createLocalOAuthVault(join(root, "host", "secrets-v1"));
  const loaded = new Promise<void>(resolve => window.webContents.once("did-finish-load", resolve));
  await window.webContents.executeJavaScript("void window.__resetOnboarding('ai')");
  await loaded;
  await click(window, ".phone-setup-own-key");
  await waitFor(window, '[data-testid="connect-ai-page"]');
  await expectOfficialKeyForm(window, "openai");
  await expectOfficialKeyForm(window, "anthropic");
  await window.webContents.executeJavaScript(
    `(() => {
      const input = document.querySelector('[data-testid="connect-ai-page"] input[type=password]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(CREDENTIAL_SMOKE_VALUE)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`,
  );
  await click(window, '[data-testid="save-official-key-anthropic"]');
  await waitFor(window, '[data-testid="workspace-root"]');
  const setup = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
  if (!setup.onboarding.completed || setup.sessions.length)
    throw new Error("API Key setup did not complete onboarding without creating a session");
  const snapshot = authSnapshotSchema.parse(await window.webContents.executeJavaScript("window.bosagent.auth({action:'list'})"));
  if (!snapshot.providers.some(row => row.providerId === "anthropic" && row.credentialType === "api_key" && row.status === "configured"))
    throw new Error("Claude API Key did not become the active credential");
  if (snapshot.providers.some(row => row.providerId === "openai-codex"))
    throw new Error("Retired Codex connection is still visible");
  for (const providerId of ["openai-codex", "anthropic"]) {
    const rejected = await window.webContents.executeJavaScript(
      `window.bosagent.auth(${JSON.stringify({ action: "login", providerId, type: "oauth" })})
        .then(() => false, error => String(error).includes('API Key'))`,
    );
    if (!rejected || (await vault.read(providerId)).credential?.access !== CREDENTIAL_SMOKE_VALUE)
      throw new Error(`${providerId} OAuth was not rejected without changing its archived credential`);
  }
  process.stdout.write("BOSAGENT_CREDENTIAL_SCENARIO_OK api-key-only claude=verified openai=key-form retired-oauth=rejected history=empty\n");
}

/** Strict in-memory HTTP fixture, only installed in --credential-smoke-test. */
export const credentialSmokeVerificationFetch: import("./omp/openai-compatible-network.js").OpenAiCompatibleCatalogFetch =
  async (input, init) => {
    const url = String(input);
    if (
      !url.startsWith(CREDENTIAL_SMOKE_CUSTOM_BASE_URL + "/") &&
      !url.startsWith("https://api.openai.com/v1/") &&
      !url.startsWith("https://api.anthropic.com/v1/")
    )
      throw new Error("Unexpected credential verification URL");
    const headers = new Headers(init?.headers);
    if (
      ![
        headers.get("authorization")?.replace(/^Bearer /, ""),
        headers.get("x-api-key"),
        headers.get("x-goog-api-key"),
      ].includes(CREDENTIAL_SMOKE_VALUE)
    )
      throw new Error("Unexpected credential verification key");
    if (init?.method === "GET")
      return Response.json({
        data: [
          {
            id: url.includes("api.anthropic.com") ? "claude-sonnet-4-6" : "gpt-4o",
            name: url.includes("api.anthropic.com") ? "Claude Sonnet" : "GPT-4o",
          },
        ],
      });
    if (init?.method !== "POST")
      throw new Error("Unexpected credential verification method");
    return Response.json({
      choices: [{ message: { content: "OK" } }],
      content: [{ type: "text", text: "OK" }],
      output: [
        { type: "message", content: [{ type: "output_text", text: "OK" }] },
      ],
      candidates: [{ content: { parts: [{ text: "OK" }] } }],
    });
  };

export async function runCredentialSmokeTest(
  window: BrowserWindow,
  options: {
    root: string;
    getCredentialStore(): Promise<CredentialStore>;
    shutdown(): Promise<void>;
  },
): Promise<void> {
  let passed = false;
  let stage = "initializing";
  const timeout = setTimeout(() => {
    process.stderr.write("BOSAGENT_CREDENTIAL_SMOKE_TIMEOUT\n");
    void options.shutdown().finally(() => app.exit(1));
  }, 45_000);
  try {
    const oauthPath = join(options.root, "host", "secrets-v1");
    const oauth = createLocalOAuthVault(oauthPath);
    const oauthCredential = {
      type: "oauth" as const,
      access: CREDENTIAL_SMOKE_VALUE,
      refresh: CREDENTIAL_SMOKE_VALUE,
      expires: 1_900_000_000_000,
    };
    await oauth.commit("openai-codex", 0, oauthCredential);
    await oauth.commit("anthropic", 0, oauthCredential);
    await new OmpDesktopProjection(resolveOmpDataPaths(options.root)).saveAuthCatalog(
      "openai-codex", [{ id: "retired-codex-smoke-model", name: "Retired Codex model" }], "retired-codex-smoke-model",
    );

    stage = "original-auth-page";
    await window.webContents.executeJavaScript(
      "window.bosagent.workspace({ action: 'setOnboarding', onboarding: { completed: true, step: 'done' } })",
    );
    await waitFor(window, '[data-testid="workspace-root"]');
    await window.webContents.executeJavaScript(
      "window.location.hash = '/settings/model'",
    );
    await waitFor(window, '[data-testid="auth-page"]');
    await click(window, '[data-testid="connection-add"]');
    await expectOfficialKeyForm(window, "anthropic");
    await expectOfficialKeyForm(window, "openai");
    await waitFor(
      window,
      '[data-testid="connection-editor"] input[type="password"]',
    );
    await window.webContents.executeJavaScript(
      `(() => {const input=document.querySelector('[data-testid="connection-editor"] input[type="password"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(CREDENTIAL_SMOKE_VALUE)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
    );
    stage = "shared-official-verify";
    await click(window, '[data-testid="save-official-key-openai"]');
    await waitAuthCondition(
      window,
      "!document.querySelector('[data-testid=connection-editor]') && !!document.querySelector('[data-testid=connection-row-openai]')",
    );
    const result = authSnapshotSchema.parse(
      await window.webContents.executeJavaScript(
        "window.bosagent.auth({action:'list'})",
      ),
    );
    if (JSON.stringify(result).includes(CREDENTIAL_SMOKE_VALUE))
      throw new Error("Credential leaked into status");
    await click(window, '[data-testid="connection-edit-openai"]');
    await waitAuthCondition(window, `(() => {
      const input = document.querySelector('[data-testid="connection-editor"] input[type="password"]');
      return input && input.value === '' && /已配置|Configured/.test(input.placeholder) && !document.querySelector('[data-testid="save-official-key-openai"]').disabled;
    })()`);
    stage = "official-edit-catalog";
    // The live catalog must preserve the current selection before the user changes it.
    await waitAuthCondition(window, `(() => {
      const buttons = [...document.querySelectorAll('[data-testid="official-model-list"] button')];
      return buttons.length === 2 && buttons.some(button => button.textContent.includes('gpt-4o') && button.getAttribute('aria-pressed') === 'true');
    })()`);
    await clickOriginalAuthControl(
      window,
      `[...document.querySelectorAll('[data-testid="official-model-list"] button')].find(button => button.textContent.includes(${JSON.stringify(CREDENTIAL_SMOKE_CUSTOM_MODEL_ID)}))`,
    );
    await click(window, '[data-testid="save-official-key-openai"]');
    await waitAuthCondition(window, "!document.querySelector('[data-testid=connection-editor]')");
    const edited = await window.webContents.executeJavaScript(
      "window.bosagent.agent({action:'config'})",
    );
    if (edited.config.provider !== "openai" || edited.config.model !== CREDENTIAL_SMOKE_CUSTOM_MODEL_ID)
      throw new Error("Official editor did not persist the selected model");
    process.stdout.write(
      "BOSAGENT_CREDENTIAL_SCENARIO_OK official-edit catalog=auto current=highlighted selection=verified-and-saved key=retained\n",
    );
    if (
      (await (await options.getCredentialStore()).get("openai")) !==
      CREDENTIAL_SMOKE_VALUE
    )
      throw new Error("OS vault round trip failed");
    stage = "model-catalog";
    const models = authSnapshotSchema.parse(
      await window.webContents.executeJavaScript(
        "window.bosagent.auth({action:'fetchAvailableModels',input:{providerId:'openai',baseUrl:'https://api.openai.com/v1'}})",
      ),
    );
    if (
      !models.availableModels?.some(
        (model) => model.id === CREDENTIAL_SMOKE_CUSTOM_MODEL_ID,
      )
    )
      throw new Error("Model catalog missing");
    await assertNoPlaintext(options.root);
    await removeConnection(window, "openai");
    for (const api of [
      "openai-completions",
      "openai-responses",
      "anthropic-messages",
      "google-generative-ai",
    ]) {
      stage = `shared-custom-${api}`;
      await click(window, '[data-testid="connection-add"]');
      await click(window, '[data-testid="segment-manual"]');
      await click(window, '[data-testid="relay-preset-select"]');
      await click(window, '[data-testid="relay-preset-custom"]');
      await waitFor(window, '[data-testid="connection-editor"] select');
      await window.webContents.executeJavaScript(`(() => {
        const select=document.querySelector('[data-testid=connection-editor] select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,${JSON.stringify(api)});select.dispatchEvent(new Event('change',{bubbles:true}));
        const set=(id,value)=>{const input=document.getElementById(id);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));};
        set('relay-base-url',${JSON.stringify(CREDENTIAL_SMOKE_CUSTOM_BASE_URL)});set('relay-api-key',${JSON.stringify(CREDENTIAL_SMOKE_VALUE)});set('relay-model-id',${JSON.stringify(`smoke-${api}`)});
      })()`);
      await click(window, '[data-testid="relay-fetch-models"]');
      await waitAuthCondition(
        window,
        `!document.querySelector('[data-testid=relay-fetch-models]').disabled && document.querySelector('[data-testid=relay-model-list]')?.textContent.includes(${JSON.stringify(CREDENTIAL_SMOKE_CUSTOM_MODEL_ID)})`,
      );
      await window.webContents.executeJavaScript(
        `(() => {const input=document.getElementById('relay-model-id');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(`smoke-${api}`)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
      await click(window, '[data-testid="relay-submit-button"]');
      await waitAuthCondition(
        window,
        "!document.querySelector('[data-testid=connection-editor]')",
      );
      const snapshot = authSnapshotSchema.parse(
        await window.webContents.executeJavaScript(
          "window.bosagent.auth({action:'list'})",
        ),
      );
      const custom = snapshot.providers.find(
        (item) =>
          item.custom &&
          item.models.some((model) => model.id === `smoke-${api}`),
      );
      if (
        !custom ||
        custom.api !== api ||
        custom.baseUrl !== CREDENTIAL_SMOKE_CUSTOM_BASE_URL
      )
        throw new Error("Protocol or address changed");
      if (
        (await (
          await options.getCredentialStore()
        ).get(`custom.${custom.providerId}`)) !== CREDENTIAL_SMOKE_VALUE
      )
        throw new Error("Custom bypassed OS vault");
      await assertNoPlaintext(options.root);
      await removeConnection(window, custom.providerId);
      if (
        (await (await options.getCredentialStore()).listProviders()).includes(
          `custom.${custom.providerId}`,
        )
      )
        throw new Error("Delete retained custom key");
    }
    process.stdout.write(
      "BOSAGENT_CREDENTIAL_SCENARIO_OK shared-custom-editor protocols=four verification=injected vault=roundtrip plaintext=absent delete=cleared real-provider=unverified\n",
    );
    stage = "oauth-local-file-store";
    await oauth.commit("xai-oauth", 0, oauthCredential);
    const restored = createLocalOAuthVault(oauthPath);
    const loaded = await restored.read("xai-oauth");
    if (
      loaded.revision !== 1 ||
      loaded.credential?.access !== CREDENTIAL_SMOKE_VALUE ||
      loaded.credential?.refresh !== CREDENTIAL_SMOKE_VALUE
    )
      throw new Error("OAuth OS vault round trip failed");
    await assertNoPlaintext(options.root);
    await restored.clear("xai-oauth", 1);
    let staleRejected = false;
    try {
      await restored.commit("xai-oauth", 1, oauthCredential);
    } catch {
      staleRejected = true;
    }
    if (
      !staleRejected ||
      (await createLocalOAuthVault(oauthPath).read("xai-oauth")).credential
    )
      throw new Error("OAuth clear fence did not survive reload");
    process.stdout.write(
      "BOSAGENT_CREDENTIAL_SCENARIO_OK oauth-vault aes-gcm=roundtrip plaintext=absent reload=retained stale-after-clear=rejected real-oauth=unverified\n",
    );
    stage = "api-key-only-onboarding";
    await verifyApiKeyOnlyOnboarding(window, options.root);
    passed = true;
    process.stdout.write(
      "BOSAGENT_CREDENTIAL_SMOKE_OK original-auth-page=save-button os-vault=roundtrip plaintext=absent catalog=injected real-provider=unverified\n",
    );
  } catch (error) {
    const reason = error instanceof Error
      ? /Original auth control is obscured|Original auth control is unavailable|Credential control did not settle/.exec(error.message)?.[0] ?? "assertion-or-runtime"
      : "unknown";
    process.stderr.write(`BOSAGENT_CREDENTIAL_FAILURE_REASON ${reason}\n`);
    await writeFile(
      join(tmpdir(), "bosagent-credential-form-failure.png"),
      (await window.webContents.capturePage()).toPNG(),
    ).catch(() => undefined);
    process.stderr.write(`BOSAGENT_CREDENTIAL_SMOKE_FAILED stage=${stage}\n`);
  } finally {
    clearTimeout(timeout);
    await options.shutdown().catch(() => undefined);
    await rm(options.root, { recursive: true, force: true }).catch(
      () => undefined,
    );
    app.exit(passed ? 0 : 1);
  }
}

export function createCredentialSmokeCatalogClient(): OpenAiCompatibleCatalogClient {
  return new OpenAiCompatibleCatalogClient({
    fetch: async (input, init) => {
      const url =
        input instanceof URL
          ? input.toString()
          : typeof input === "string"
            ? input
            : input.url;
      const headers = new Headers(init?.headers);
      const requestUrl = new URL(url);
      const googleCatalog = `${CREDENTIAL_SMOKE_CUSTOM_BASE_URL}/v1beta/models`;
      if (
        ![
          `${CREDENTIAL_SMOKE_CUSTOM_BASE_URL}/models`,
          "https://api.openai.com/v1/models",
          googleCatalog,
        ].includes(`${requestUrl.origin}${requestUrl.pathname}`) ||
        init?.method !== "GET" ||
        init.redirect !== "error" ||
        headers.get("accept") !== "application/json" ||
        ![
          headers.get("authorization")?.replace(/^Bearer /, ""),
          headers.get("x-api-key"),
          requestUrl.searchParams.get("key"),
        ].includes(CREDENTIAL_SMOKE_VALUE)
      ) {
        throw new Error(
          "credential smoke catalog fixture received an unexpected request",
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: CREDENTIAL_SMOKE_CUSTOM_MODEL_ID,
              name: CREDENTIAL_SMOKE_CUSTOM_LABEL,
            },
            { id: "gpt-4o", name: "GPT-4o" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
}
