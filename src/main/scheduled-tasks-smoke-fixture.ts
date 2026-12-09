import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createOmpDataPaths } from "./omp/data-paths.js";
import { CustomOpenAiCompatibleStore } from "./omp/custom-openai-compatible-store.js";
import { createLocalCredentialStore } from "./local-credential-store.js";
import { OmpDesktopProjection } from "./omp/desktop-projection.js";

let fixture: ReturnType<typeof createServer> | undefined;
const requests: { text: string; tools: string[] }[] = [];
let failCount = 0;
let blockedClosed = false;
export const fixtureOutput = "SCHEDULE_NATIVE_RESULT";
export const findFixtureRequest = (text: string) =>
  requests.find((request) => request.text.includes(text));
export const blockedStreamClosed = () => blockedClosed;

export async function prepareScheduledTasksSmoke(root: string): Promise<void> {
  fixture = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString());
      if (!Array.isArray(body?.messages)) throw new Error("Expected chat messages");
    } catch {
      response.writeHead(400).end();
      return;
    }
    const text = JSON.stringify(body.messages);
    requests.push({
      text,
      tools: body.tools?.map((tool: { function: { name: string } }) => tool.function.name) ?? [],
    });
    if (text.includes("SCHEDULE_FAIL") && failCount++ === 0) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          error: {
            message: "Controlled scheduled failure",
            type: "invalid_request_error",
          },
        }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (text.includes("SCHEDULE_BLOCK")) {
      response.write(": native stream remains active\n\n");
      response.once("close", () => {
        blockedClosed = true;
      });
      return;
    }
    for (const [value, finish] of [
      [{ role: "assistant", content: fixtureOutput }, null],
      [{}, "stop"],
    ])
      response.write(
        "data: " +
          JSON.stringify({
            id: "fixture",
            object: "chat.completion.chunk",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, delta: value, finish_reason: finish }],
          }) +
          "\n\n",
      );
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((done) => fixture!.listen(0, "127.0.0.1", done));
  const address = fixture.address();
  assert.ok(address && typeof address === "object");
  const paths = await createOmpDataPaths(root),
    store = new CustomOpenAiCompatibleStore(paths);
  await store.initialize();
  const connection = await store.create({
    label: "Scheduled fixture",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    api: "openai-completions",
    models: [{ id: "fixture", name: "Scheduled fixture" }],
  });
  await createLocalCredentialStore(
    join(paths.hostRoot, "secrets-v1"),
  ).set(connection.credentialStoreKey, "bounded-scheduled-fixture");
  const desktop = new OmpDesktopProjection(paths);
  await desktop.saveAuthCatalog(
    connection.providerId,
    connection.models,
    "fixture",
  );
  await desktop.workspace({ action: "setLocale", locale: "zh-CN" });
  await mkdir(join(root, "workspace"), { recursive: true });
}

export function closeScheduledFixture(): void {
  fixture?.closeAllConnections();
  fixture?.close();
}
