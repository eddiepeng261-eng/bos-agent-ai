import assert from "node:assert/strict";
import test from "node:test";
import { initialAgentState, type AgentCommand, type AgentResult, type AppConfig } from "../src/shared/agent";
import { UserFacingError } from "../src/shared/user-error";
import { ModelConfigController } from "../src/renderer/model-config";
import { createQueryClient } from "../src/renderer/wiring/query-client";

function config(revision: string): AppConfig {
  return { revision, provider: "openai", model: "test", thinking: "low",
    tools: ["read"], compaction: false, retry: false, localExecutionAccepted: false,
    models: [{ provider: "openai", id: "test", name: "Test", reasoning: true, thinkingLevels: ["low", "high", "max"] }],
    imageModels: [], imageModel: null, credentials: ["openai"], reauth: [], settingsText: "", modelsText: "", error: null };
}
function result(revision: string): AgentResult {
  return { state: initialAgentState(), states: {}, config: config(revision) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}
const thinking: AgentCommand = { action: "setThinking", provider: "openai", model: "test", thinking: "high", revision: "old" };

function harness(agent: (command: AgentCommand) => Promise<AgentResult>) {
  const client = createQueryClient();
  const controller = new ModelConfigController(() => ({ agent }), client);
  return { client, controller, current: () => client.getQueryData(controller.query.queryKey),
    close: () => { controller.dispose(); client.clear(); } };
}

test("refresh replaces the stale configuration and an old command reply cannot roll it back", async () => {
  const oldReply = deferred<AgentResult>();
  const started = deferred<void>();
  const h = harness(async command => {
    if (command.action === "config") return result("new");
    started.resolve(); return oldReply.promise;
  });
  try {
    h.client.setQueryData(h.controller.query.queryKey, config("old"));
    const command = h.controller.execute(thinking);
    await started.promise;
    await h.controller.refresh();
    assert.equal((h.current() as AppConfig).revision, "new");
    oldReply.resolve(result("old"));
    await command;
    assert.equal((h.current() as AppConfig).revision, "new");
  } finally { h.close(); }
});

test("a read started before a save cannot overwrite the successful command snapshot", async () => {
  const read = deferred<AgentResult>();
  const started = deferred<void>();
  const h = harness(async command => {
    if (command.action !== "config") return result("saved");
    started.resolve(); return read.promise;
  });
  try {
    const refresh = h.controller.refresh();
    const cancelled = assert.doesNotReject(refresh);
    await started.promise;
    await h.controller.execute(thinking);
    read.resolve(result("old"));
    await cancelled;
    assert.equal((h.current() as AppConfig).revision, "saved");
  } finally { h.close(); }
});

test("a configuration conflict refreshes once and preserves the failure without replaying the write", async () => {
  const calls: string[] = [];
  const conflict = new UserFacingError({ kind: "failed", outcome: "not_started",
    code: "config_changed", reason: "模型配置已更新，请重新选择思考强度。" });
  const h = harness(async command => {
    calls.push(command.action);
    if (command.action === "setThinking") throw conflict;
    return result("latest");
  });
  try {
    await assert.rejects(h.controller.execute(thinking), error => error === conflict);
    assert.deepEqual(calls, ["setThinking", "config"]);
    assert.equal((h.current() as AppConfig).revision, "latest");
  } finally { h.close(); }
});

test("failed refreshes retain the last configuration and unrelated errors do not retry", async () => {
  const calls: string[] = [];
  const h = harness(async command => {
    calls.push(command.action);
    throw new Error("offline");
  });
  try {
    h.client.setQueryData(h.controller.query.queryKey, config("previous"));
    await assert.rejects(h.controller.refresh(), /offline/);
    await assert.rejects(h.controller.execute(thinking), /offline/);
    assert.deepEqual(calls, ["config", "setThinking"]);
    assert.equal((h.current() as AppConfig).revision, "previous");
  } finally { h.close(); }
});

test("disposed and previous mount command replies never replace a new mount's snapshot", async () => {
  const oldReply = deferred<AgentResult>();
  const started = deferred<void>();
  const h = harness(async command => {
    if (command.action === "config") return result("remounted");
    started.resolve(); return oldReply.promise;
  });
  try {
    const command = h.controller.execute(thinking);
    await started.promise;
    h.controller.dispose();
    h.controller.activate();
    await h.controller.refresh();
    oldReply.resolve(result("previous-mount"));
    await command;
    assert.equal((h.current() as AppConfig).revision, "remounted");
  } finally { h.close(); }
});


test("a superseded event refresh settles quietly while the latest configuration wins", async () => {
  const oldRead = deferred<AgentResult>();
  const started = deferred<void>();
  let reads = 0;
  const h = harness(async () => {
    if (++reads > 1) return result("latest");
    started.resolve(); return oldRead.promise;
  });
  try {
    const refresh = h.controller.refresh();
    const settled = assert.doesNotReject(refresh);
    await started.promise;
    await h.controller.refresh();
    oldRead.resolve(result("superseded"));
    await settled;
    assert.equal((h.current() as AppConfig).revision, "latest");
  } finally { h.close(); }
});
