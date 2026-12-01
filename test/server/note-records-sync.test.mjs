import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { checkout, eventually, isolateGit, ok, server, syncedWorkspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";

// Contract clauses 4 and 15 of the notes on documents design: each change to a note is its own file, so state changes that two machines make before a sync both survive.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";

test("clause 15: two machines that change one note's state before either syncs keep both changes, and both show the later one", async (context) => {
  const machines = await syncedWorkspace(context);
  const onA = await server(context, machines.a, await checkout(machines.a, "api"), { env: { CLAUDE_CODE_SESSION_ID: "aaaaaaaa-1111-4a8e-9d21-7f0c3b9e4a16" } });
  const written = await writeArtifact(onA, PLAN, "# Billing\n\nInvoices go out late.\n");
  const id = ok(await onA.call("update_notes", { path: PLAN, operations: [{ op: "write", version: written.version, line: 3, text: "How late?" }] })).results[0].note;
  const onB = await server(context, machines.b, await checkout(machines.b, "web"), { env: { CLAUDE_CODE_SESSION_ID: "bbbbbbbb-2222-4a8e-9d21-7f0c3b9e4a16" } });
  await eventually(async () => {
    const read = await onB.call("get_artifact", { path: PLAN });
    return !read.error && read.result.structuredContent?.notes?.some((note) => note.id === id);
  }, 45000, "machine b reading the note");
  ok(await onA.call("update_notes", { path: PLAN, operations: [{ op: "set_state", note: id, state: "addressed" }] }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  ok(await onB.call("update_notes", { path: PLAN, operations: [{ op: "set_state", note: id, state: "open" }] }));
  for (const prism of [onA, onB]) {
    const note = await eventually(async () => {
      const read = ok(await prism.call("get_artifact", { path: PLAN }));
      const found = read.notes.find((item) => item.id === id);
      return found?.stateHistory.length === 2 ? found : null;
    }, 60000, "both state changes reaching each machine");
    assert.deepEqual(note.stateHistory.map((entry) => entry.state), ["addressed", "open"]);
    assert.equal(note.state, "open", "the later change is the note's state");
  }
});
