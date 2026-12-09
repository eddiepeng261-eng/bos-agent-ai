import assert from "node:assert/strict";
import test from "node:test";
import type { TurnPart } from "../src/shared/agent";
import type { HistoryEntry } from "../src/shared/workspace";
import { assembleChatSources } from "../src/renderer/chat/tool-groups";

function entry(id: string, kind: "user" | "assistant", text: string): HistoryEntry {
  return { id, kind, text, label: text, timestamp: "", depth: 0, parentId: null };
}

test("Work shows one local reply per turn while history catches up", () => {
  const first = entry("u1", "user", "First question");
  const saved = entry("a1", "assistant", "Done");
  const second = entry("u2", "user", "Second question");
  const part: TurnPart = { type: "text", text: "Done", thinking: "" };
  const transcript = (messages: HistoryEntry[]) =>
    assembleChatSources({
      messages, turnParts: [part], turnGroups: [[part]], retainRuntime: true,
      runtimeGeneration: 2, streamActive: false,
    }).flatMap(source => source.type === "entry" ? [source.entry.text] : []);

  assert.deepEqual(transcript([first]), ["First question", "Done"]);
  assert.deepEqual(transcript([first, saved]), ["First question", "Done"]);
  const expected = ["First question", "Done", "Second question", "Done"];
  assert.deepEqual(transcript([first, saved, second]), expected);
  assert.deepEqual(transcript([first, saved, second, { ...saved, id: "a2" }]), expected);
});
