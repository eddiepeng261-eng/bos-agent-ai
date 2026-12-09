import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { OmpSessionIndexStore } from "../src/main/omp/session-index.js";

test("persists only fresh OMP session metadata in host storage", async () => {
  const root = await mkdtemp(join(tmpdir(), "bosagent-omp-index-"));
  try {
    const store = new OmpSessionIndexStore(join(root, "host", "sessions.json"));
    const record = await store.create({ sessionId: "7fdc02c0-c454-44e7-bb5e-304e9a6a8a11", cwd: "/work/repo", title: "repo", permissionProfile: "default" });
    assert.equal(record.engine, "omp");
    assert.deepEqual((await store.list()).map(item => item.sessionId), [record.sessionId]);
    await store.rename(record.sessionId, "renamed");
    await store.archive(record.sessionId, true);
    const reloaded = new OmpSessionIndexStore(join(root, "host", "sessions.json"));
    assert.equal((await reloaded.get(record.sessionId))?.title, "renamed");
    assert.ok((await reloaded.get(record.sessionId))?.archivedAt);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects invalid metadata and duplicate session ids", async () => {
  const root = await mkdtemp(join(tmpdir(), "bosagent-omp-index-invalid-"));
  try {
    const store = new OmpSessionIndexStore(join(root, "sessions.json"));
    await assert.rejects(store.create({ sessionId: "legacy-id", cwd: "/work/repo", title: "repo", permissionProfile: "default" }), /sessionId|uuid/i);
    const record = { sessionId: "7fdc02c0-c454-44e7-bb5e-304e9a6a8a11", cwd: "/work/repo", title: "repo", permissionProfile: "default" as const };
    await store.create(record);
    await assert.rejects(store.create(record), /already exists|duplicate/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("persists a pending prompt under its session without duplicating the session id", async () => {
  const root = await mkdtemp(join(tmpdir(), "bosagent-omp-index-pending-"));
  try {
    const store = new OmpSessionIndexStore(join(root, "sessions.json"));
    const sessionId = "7fdc02c0-c454-44e7-bb5e-304e9a6a8a11";
    const pendingPrompt = {
      requestId: "235636d5-dd0c-44f5-a8d9-9ed1507f1b2c",
      text: "resume this request",
      attachments: [],
      folders: [],
      mode: "agent" as const,
      strategy: "single" as const,
    };
    await store.create({
      sessionId,
      cwd: root,
      title: "repo",
      permissionProfile: "default",
    });

    const saved = await store.savePendingPrompt(sessionId, pendingPrompt);
    assert.deepEqual(saved.pendingPrompt, {
      requestId: pendingPrompt.requestId,
      text: pendingPrompt.text,
      attachments: [],
      folders: [],
      mode: pendingPrompt.mode,
      strategy: pendingPrompt.strategy,
    });

    const reloaded = new OmpSessionIndexStore(join(root, "sessions.json"));
    assert.deepEqual((await reloaded.get(sessionId))?.pendingPrompt, saved.pendingPrompt);
    await reloaded.clearPendingPrompt(sessionId, "fdd8ece4-466d-463a-9aa3-888bfb511289");
    assert.deepEqual((await reloaded.get(sessionId))?.pendingPrompt, saved.pendingPrompt);
    await reloaded.clearPendingPrompt(sessionId, pendingPrompt.requestId);
    assert.equal((await reloaded.get(sessionId))?.pendingPrompt, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("persists an attachment-only pending prompt with an empty user text", async () => {
  const root = await mkdtemp(join(tmpdir(), "bosagent-omp-index-attachment-pending-"));
  try {
    const store = new OmpSessionIndexStore(join(root, "sessions.json"));
    const sessionId = "7fdc02c0-c454-44e7-bb5e-304e9a6a8a11";
    await store.create({
      sessionId,
      cwd: root,
      title: "repo",
      permissionProfile: "default",
    });
    const pendingPrompt = {
      requestId: "235636d5-dd0c-44f5-a8d9-9ed1507f1b2c",
      text: "",
      attachments: [{
        id: "aa6a60cc-2a6c-46a9-9a14-22269ed68583",
        name: "image.png",
        size: 1,
      }],
      folders: [],
      mode: "ask" as const,
      strategy: "single" as const,
    };
    const saved = await store.savePendingPrompt(sessionId, pendingPrompt);
    assert.equal(saved.pendingPrompt?.text, "");
    assert.equal(saved.pendingPrompt?.attachments[0]?.name, "image.png");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("separate desktop and runtime index owners cannot overwrite each other's concurrent updates", async () => {
  const root = await mkdtemp(join(tmpdir(), "bosagent-index-concurrent-"));
  try {
    const first = new OmpSessionIndexStore(join(root, "sessions.json"));
    const second = new OmpSessionIndexStore(join(root, "sessions.json"));
    const id1 = "7fdc02c0-c454-44e7-bb5e-304e9a6a8a11";
    const id2 = "235636d5-dd0c-44f5-a8d9-9ed1507f1b2c";
    await Promise.all([
      first.create({ sessionId: id1, cwd: root, title: "First", permissionProfile: "default" }),
      second.create({ sessionId: id2, cwd: root, title: "Second", permissionProfile: "default" }),
    ]);
    assert.deepEqual(new Set((await first.list()).map(item => item.sessionId)), new Set([id1, id2]));
    await Promise.all([
      first.rename(id1, "Renamed"),
      second.selectModel(id1, { provider: "openai", modelId: "test" }),
    ]);
    const saved = (await first.get(id1))!;
    assert.equal(saved.title, "Renamed");
    assert.equal(saved.modelSelection?.modelId, "test");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the first admitted prompt derives one durable title and a user rename outranks it", async () => {
  const root = await mkdtemp(join(tmpdir(), "bosagent-omp-index-title-"));
  try {
    const store = new OmpSessionIndexStore(join(root, "sessions.json"));
    const sessionId = "7fdc02c0-c454-44e7-bb5e-304e9a6a8a11";
    const created = await store.create({
      sessionId,
      cwd: "/work/6. Skill",
      title: "6. Skill",
      permissionProfile: "default",
    });
    const derived = await store.deriveTitle(sessionId, "  帮我创作一首中文流行歌曲，\n 主题是遗憾与重逢  ");
    assert.equal(derived?.title, "帮我创作一首中文流行歌曲， 主题是遗憾与重逢");
    assert.equal(derived?.titleSource, "derived");
    // Deriving a title is not session activity: it must not reorder the list.
    assert.equal(derived?.updatedAt, created.updatedAt);

    const later = await store.deriveTitle(sessionId, "继续");
    assert.equal(later?.title, "帮我创作一首中文流行歌曲， 主题是遗憾与重逢");
    assert.equal(later?.titleSource, "derived");

    const renamed = await store.rename(sessionId, "自定义标题");
    assert.equal(renamed.titleSource, "user");
    const ignored = await store.deriveTitle(sessionId, "再一条消息");
    assert.equal(ignored?.title, "自定义标题");

    const reloaded = new OmpSessionIndexStore(join(root, "sessions.json"));
    assert.equal((await reloaded.get(sessionId))?.titleSource, "user");
    assert.equal(await reloaded.deriveTitle(sessionId, ""), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
