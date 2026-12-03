import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { checkout, isolateGit, ok, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";

// Clause 17: words that moved a few characters later are kept at the start where they now sit, never at a start that does not hold them.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";

test("clause 17: words moved two characters later by an edit are kept where they now appear", async (context) => {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  const agent = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: "9a0c1f2e-1111-4a8e-9d21-7f0c3b9e4a16" }, client: { name: "claude-code", version: "2.1.330" } });
  const { version } = await writeArtifact(agent, PLAN, "# Billing\n\nHello brave new world\n");
  const id = ok(await agent.call("update_notes", { path: PLAN, operations: [{ op: "write", version, line: 3, text: "On the world.", words: "new world" }] })).results[0].note;
  await writeArtifact(agent, PLAN, "# Billing\n\nHello, brave new world\n", { expectedVersion: version });
  const read = ok(await agent.call("get_artifact", { path: PLAN }));
  const note = read.notes.find((each) => each.id === id);
  const shown = read.blocks[1].shown;
  assert.equal(shown.slice(note.placement.words.start, note.placement.words.start + "new world".length), "new world", `kept at ${note.placement.words.start}, where the shown text reads "${shown.slice(note.placement.words.start)}"`);
  assert.deepEqual(note.placement.words, { status: "kept", start: shown.indexOf("new world") });
});
