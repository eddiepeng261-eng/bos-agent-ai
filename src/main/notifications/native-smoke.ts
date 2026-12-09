import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { BrowserWindow } from "electron";
import type { ScheduledRun, ScheduledTask } from "../../shared/scheduled";
import type { OmpAgentProjection } from "../omp/agent-adapter";
import { scheduledClick, scheduledWait } from "../scheduled-tasks-smoke-test";
import type { NotificationService } from "./service";

type ModelMessage = { role: string; content?: unknown; tool_call_id?: string };

/** Local model only: session ownership, requests and responses stay in production. */
async function startModel() {
  const results = new Map<string, unknown>();
  let requests = 0;
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/notification-result") {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("BOSAGENT_NOTIFICATION_APPROVED");
      return;
    }
    if (
      request.method !== "POST" ||
      !request.url?.endsWith("/chat/completions")
    ) {
      response.writeHead(404).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests++;
      const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as {
        messages: ModelMessage[];
      };
      const review = messages.some(
        (message) =>
          message.role === "system" &&
          JSON.stringify(message.content).includes(
            "independent approval reviewer",
          ),
      );
      const approval = JSON.stringify(messages).includes(
        "NOTIFICATION_APPROVAL",
      );
      const id = approval ? "notification-approval" : "notification-question";
      const result = messages.find((message) => message.tool_call_id === id);
      if (result) results.set(id, result.content);
      const delta = review
        ? {
            role: "assistant",
            content: JSON.stringify({
              decision: "ask",
              reason: "通知验收需要用户确认本次执行。",
            }),
          }
        : result
          ? {
              role: "assistant",
              content: approval
                ? "BOSAGENT_NOTIFICATION_APPROVAL_COMPLETE"
                : "BOSAGENT_NOTIFICATION_QUESTION_COMPLETE",
            }
          : {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id,
                  type: "function",
                  function: approval
                    ? {
                        name: "bash",
                        arguments: JSON.stringify({
                          command: `curl -fsS ${downloadUrl}`,
                        }),
                      }
                    : {
                        name: "ask",
                        arguments: JSON.stringify({
                          questions: [
                            {
                              id: "notification-test",
                              question:
                                "你是否看到了问题通知？此问题仅用于通知测试。",
                              options: [{ label: "已看到" }],
                            },
                          ],
                        }),
                      },
                },
              ],
            };
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const [value, finish] of [
        [delta, null],
        [{}, result || review ? "stop" : "tool_calls"],
      ])
        response.write(
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created: 1,
            model: "notification-fixture",
            choices: [{ index: 0, delta: value, finish_reason: finish }],
          })}\n\n`,
        );
      response.end("data: [DONE]\n\n");
    } catch {
      response.writeHead(400).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const downloadUrl = `http://127.0.0.1:${address.port}/notification-result`;
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    results,
    requestCount: () => requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Native visibility is manual; --notification-smoke-responses verifies UI replies. */
export async function submitNativeNotificationScenarios(
  window: BrowserWindow,
  service: NotificationService,
  projection: OmpAgentProjection,
  seed: {
    sessionId: string;
    otherSessionId: string;
    task: ScheduledTask;
    runs: ScheduledRun[];
  },
): Promise<boolean> {
  const model = await startModel();
  const js = (expression: string) =>
    window.webContents.executeJavaScript(expression, true);
  const command = async (value: object) => {
    const result = await js(`window.bosagent.agent(${JSON.stringify(value)})`);
    assert.ok(!result.error, JSON.stringify(result.error));
    return result;
  };
  const auto = process.argv.includes("--notification-smoke-responses");
  let stage = "configure";
  try {
    await js(
      `window.bosagent.auth(${JSON.stringify({
        action: "saveCustomProvider",
        input: {
          baseUrl: model.baseUrl,
          api: "openai-completions",
          apiKey: "local-notification-fixture",
          model: "notification-fixture",
          models: [
            { id: "notification-fixture", name: "Notification fixture" },
          ],
        },
      })})`,
    );
    const { config } = await command({ action: "config" });
    await command({
      action: "saveConfig",
      config: {
        provider: config.provider,
        model: config.model,
        thinking: "off",
        tools: ["read", "ls", "find", "grep"],
        compaction: false,
        retry: false,
        revision: config.revision,
      },
    });
    for (const [sessionId, name] of [
      [seed.sessionId, "通知授权测试"],
      [seed.otherSessionId, "通知问题测试"],
    ]) {
      await js(
        `window.bosagent.workspace(${JSON.stringify({ action: "rename", sessionId, name })})`,
      );
      await js(
        `window.bosagent.workspace(${JSON.stringify({ action: "open", sessionId })})`,
      );
      const { config: current } = await command({ action: "config" });
      await command({
        action: "savePermissions",
        sessionId,
        revision: current.revision,
        tools: ["read", "ls", "find", "grep"],
        localExecutionAccepted: false,
      });
    }
    // Hydrate the setup through the regular Renderer workspace snapshot.
    const loaded = once(window.webContents, "did-finish-load");
    window.webContents.reload();
    await loaded;
    await scheduledWait(window, "document.querySelector('[data-testid=notification-settings]')");
    stage = "start real sessions";
    window.hide();
    service.observeScheduled({
      task: seed.task,
      run: seed.runs[0],
      policy: seed.task.notificationPolicy,
      reason: "finished",
    });
    await command({
      action: "prompt",
      sessionId: seed.sessionId,
      mode: "agent",
      text: "通知授权验收 NOTIFICATION_APPROVAL",
    });
    await command({
      action: "prompt",
      sessionId: seed.otherSessionId,
      mode: "agent",
      text: "通知提问验收 NOTIFICATION_QUESTION",
    });
    stage = "wait for real requests";
    for (const sessionId of [seed.sessionId, seed.otherSessionId])
      await scheduledWait(
        window,
        `window.bosagent.notifications({ action: 'snapshot' }).then(({ snapshot }) =>
        snapshot.waiting.some(item => item.target.sessionId === ${JSON.stringify(sessionId)}))`,
      );
    const { snapshot } = await service.execute({ action: "snapshot" });
    assert.equal(snapshot.lastError, null);
    assert.ok(
      projection
        .state(seed.sessionId)
        .ui.some((request) => request.toolName === "bash"),
    );
    assert.ok(
      projection
        .state(seed.otherSessionId)
        .ui.some((request) => request.questions?.length),
    );
    assert.ok(
      snapshot.unread.some(
        (item) =>
          item.target.kind === "scheduledRun" &&
          item.target.runId === seed.runs[0].id,
      ),
    );
    process.stdout.write(
      "BOSAGENT_NOTIFICATION_NATIVE_SCENARIOS_SUBMITTED: scheduled-result, live OMP approval, live OMP question; awaiting native visibility and click acceptance\n",
    );
    if (!auto) return false;

    window.show();
    window.focus();
    for (const [sessionId, approval] of [
      [seed.sessionId, true],
      [seed.otherSessionId, false],
    ] as const) {
      stage = approval ? "submit approval" : "submit answer";
      await js("location.hash = '/'");
      const title = approval ? "通知授权测试" : "通知问题测试";
      await scheduledClick(window, `.workspace-session-row button[title="${title}"]`);
      if (approval) {
        await scheduledClick(window, "[data-testid=approval-scope-trigger]");
        await scheduledClick(
          window,
          "[data-testid=approval-scope-option-allow-once]",
        );
      } else {
        await scheduledClick(window, ".structured-question button[role=radio]");
        await scheduledClick(window, "[data-testid=question-send-answer]");
      }
      await scheduledWait(
        window,
        `window.bosagent.agent({ action: 'state' }).then(({ states }) => {
        const state = states[${JSON.stringify(sessionId)}];
        return state && !state.busy && !state.ui.length && state.finalReplyReceived;
      })`,
      );
      await scheduledWait(
        window,
        `window.bosagent.notifications({ action: 'snapshot' }).then(({ snapshot }) =>
        !snapshot.waiting.some(item => item.target.sessionId === ${JSON.stringify(sessionId)}))`,
      );
      await scheduledWait(
        window,
        `document.body.innerText.includes(${JSON.stringify(
          approval
            ? "BOSAGENT_NOTIFICATION_APPROVAL_COMPLETE"
            : "BOSAGENT_NOTIFICATION_QUESTION_COMPLETE",
        )})`,
      );
    }
    assert.match(
      JSON.stringify(model.results.get("notification-approval")),
      /BOSAGENT_NOTIFICATION_APPROVED/,
    );
    assert.match(
      JSON.stringify(model.results.get("notification-question")),
      /已看到/,
    );
    assert.equal(
      (await service.execute({ action: "snapshot" })).snapshot.lastError,
      null,
    );
    process.stdout.write(
      "BOSAGENT_NOTIFICATION_RESPONSES_OK: production host, allow-once, question answer, tool results, settled, waiting notices cleared; native clicks not automated\n",
    );
    model.close();
    return true;
  } catch (error) {
    process.stderr.write(
      `BOSAGENT_NOTIFICATION_SCENARIOS_FAILED: ${JSON.stringify({
        stage,
        modelRequests: model.requestCount(),
        states: [seed.sessionId, seed.otherSessionId].map((id) => {
          const state = projection.state(id);
          return {
            id,
            status: state.status,
            error: state.error,
            finalReplyReceived: state.finalReplyReceived,
            ui: state.ui,
            tools: state.tools,
            text: state.text,
          };
        }),
      })}\n`,
    );
    model.close();
    throw error;
  }
}
