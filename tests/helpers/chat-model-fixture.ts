import { createServer, type ServerResponse } from "node:http";

export type RecordedChatRequest = {
  messages: unknown[];
  tools?: unknown[];
  model?: string;
  reasoning_effort?: string;
  max_tokens?: number;
  max_completion_tokens?: number;
};

export async function createChatModelFixture(expectedApiKey?: string) {
  const requests: RecordedChatRequest[] = [];
  const pending = new Set<ServerResponse>();
  let delay: ((request: RecordedChatRequest) => boolean) | undefined;
  let fail = false;
  let replies: string[] = [];
  const respond = (response: ServerResponse) => {
    if (response.destroyed) return;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const reply = replies.shift() ?? "Chat fixture reply";
    for (const [delta, finish_reason] of [
      [{ role: "assistant", content: reply }, null],
      [{}, "stop"],
    ]) {
      response.write(
        "data: " +
          JSON.stringify({
            id: "chat-fixture",
            object: "chat.completion.chunk",
            created: 1,
            model: "chat-fixture",
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    }
    response.end("data: [DONE]\n\n");
  };
  const server = createServer(async (request, response) => {
    try {
      if (expectedApiKey && request.headers.authorization !== "Bearer " + expectedApiKey) {
        request.resume();
        response.writeHead(401, { "content-type": "application/json" });
        response.end('{"error":{"message":"Fixture rejected incorrect model credential"}}');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(
        Buffer.concat(chunks).toString(),
      ) as RecordedChatRequest;
      requests.push(body);
      if (fail) {
        fail = false;
        response.writeHead(400);
        response.end('{"error":{"message":"CHAT_FIXTURE_FAILURE"}}');
        return;
      }
      if (delay?.(body)) {
        delay = undefined;
        pending.add(response);
        response.once("close", () => pending.delete(response));
        return;
      }
      respond(response);
    } catch {
      response.writeHead(500);
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Chat model fixture did not bind");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    delayNext(when: (request: RecordedChatRequest) => boolean = () => true) {
      delay = when;
    },
    releaseNext() {
      const response = [...pending][0];
      if (response) {
        pending.delete(response);
        respond(response);
      }
    },
    failNext() {
      fail = true;
    },
    replyNext(content: string, count = 1) {
      replies = Array.from({ length: count }, () => content);
    },
    async close() {
      for (const response of pending) response.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function waitForChatCondition(
  condition: () => boolean,
  timeout = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() >= deadline)
      throw new Error("Chat fixture condition timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
