import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CredentialStore, CredentialStoreError } from "../src/main/credential-store.js";
import { LocalSecretStore } from "../src/main/local-secret-store.js";

test("stores each credential encrypted and lists from metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "bosagent-vault-"));
  try {
    const directory = join(root, "host", "secrets-v1"), store = new CredentialStore(new LocalSecretStore(directory));
    await store.set("openai", "secret-key-value");
    const files = await readdir(directory), record = await readFile(join(directory, files.find(name => name.endsWith(".json"))!), "utf8");
    assert.equal(record.includes("secret-key-value"), false);
    assert.equal(record.includes("ciphertext"), true);
    assert.equal(await store.get("openai"), "secret-key-value");
    assert.deepEqual(await store.listProviders(), ["openai"]);
    await store.delete("openai");
    assert.equal(await store.get("openai"), undefined);
    assert.deepEqual(await store.listProviders(), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("fails closed when the root key is missing beside existing records", async () => {
  const root = await mkdtemp(join(tmpdir(), "bosagent-vault-root-key-"));
  try {
    const directory = join(root, "secrets-v1"), store = new CredentialStore(new LocalSecretStore(directory));
    await store.set("openai", "secret");
    const key = join(directory, ".machine-key");
    await rm(key);
    const restarted = new CredentialStore(new LocalSecretStore(directory));
    await assert.rejects(restarted.get("openai"), error => error instanceof CredentialStoreError);
    await assert.rejects(restarted.set("openai", "replacement"), error => error instanceof CredentialStoreError);
    await assert.rejects(readFile(key));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("tampered ciphertext is rejected and the committed bytes remain unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "bosagent-vault-tamper-"));
  try {
    const directory = join(root, "secrets-v1"), store = new CredentialStore(new LocalSecretStore(directory));
    await store.set("openai", "secret");
    const name = (await readdir(directory)).find(entry => entry.endsWith(".json"))!;
    const path = join(directory, name), record = JSON.parse(await readFile(path, "utf8"));
    record.tag = Buffer.alloc(16).toString("base64");
    await writeFile(path, JSON.stringify(record), { mode: 0o600 });
    const tampered = await readFile(path);
    await assert.rejects(store.get("openai"), error => error instanceof CredentialStoreError);
    assert.deepEqual(await readFile(path), tampered);
  } finally { await rm(root, { recursive: true, force: true }); }
});
