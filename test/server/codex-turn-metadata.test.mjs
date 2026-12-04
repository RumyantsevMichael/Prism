import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { codexTurnMetadata } from "../../dist/server/workflow/codex-turn-metadata.mjs";
import { callAgent, callAgentRole, threadAgent } from "../../dist/server/workflow/call-agent.mjs";
import { callSessionId } from "../../dist/server/workflow/slice-claims.mjs";

// Codex sends a tool call's turn metadata as an object, and its own MCP servers also accept it as JSON text,
// so every Prism reader of the metadata gives the same answer for both forms.
const root = { session_id: "019a-root", thread_id: "019a-root", thread_source: "user" };
const child = { session_id: "019a-root", thread_id: "019a-child", parent_thread_id: "019a-root", thread_source: "subagent" };
const asObject = (turn) => ({ "x-codex-turn-metadata": turn });
const asText = (turn) => ({ "x-codex-turn-metadata": JSON.stringify(turn) });
const options = { session: "session-test", directory: path.join(os.tmpdir(), "prism-no-call-agents"), now: Date.now() };

test("the turn metadata reads the same as an object and as JSON text", () => {
  for (const form of [asObject, asText]) {
    assert.deepEqual(codexTurnMetadata(form(root)), root, form.name);
    assert.deepEqual(codexTurnMetadata(form(child)), child, form.name);
  }
});

test("turn metadata that is missing, not JSON, or not an object reads as none", () => {
  for (const value of [undefined, null, "", "{not json", "[]", "\"text\"", "42", "null", [], 42, true]) {
    assert.equal(codexTurnMetadata({ "x-codex-turn-metadata": value }), null, JSON.stringify(value));
  }
  assert.equal(codexTurnMetadata(undefined), null);
  assert.equal(codexTurnMetadata(null), null);
});

test("a claim's session comes from the turn metadata in either form", () => {
  for (const form of [asObject, asText]) {
    assert.equal(callSessionId(form(root)), "019a-root", form.name);
    assert.equal(callSessionId(form(child)), "019a-root", `${form.name}: a sub-agent shares its root session`);
    assert.equal(callSessionId({ sessionId: "019a-new", ...form({ session_id: "019a-old" }) }), "019a-new", `${form.name}: sessionId wins`);
    assert.equal(callSessionId(form({ thread_id: "019a-thread" })), null, `${form.name}: a thread id names no session`);
  }
  assert.equal(callSessionId(asText({ session_id: "  " })), null);
});

test("a call's agent and role come from the turn metadata in either form", async () => {
  for (const form of [asObject, asText]) {
    assert.equal(await callAgent(form(root), options), "main", form.name);
    assert.equal(await callAgent(form(child), options), threadAgent("019a-child"), form.name);
    assert.equal(await callAgentRole(form(root), options), "main", form.name);
    assert.equal(await callAgentRole(form(child), options), "subagent", form.name);
  }
});
