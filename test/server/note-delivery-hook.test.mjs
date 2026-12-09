import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { deliverGateAnswers } from "../../dist/hooks/deliver-gate-answers.mjs";
import { browserRequest, checkout, git, isolateGit, ok, reviewBrowser, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { CLAUDE_CLIENT } from "./fixtures/gate-askers.mjs";

// A reply that a person sends to an agent's note reaches the agent's Claude Code session with the person's next prompt there, once, when no Prism result or wait took it first.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";
const LOCATION = "plans/billing/slice.md";
const SESSION = "8c1d7e2a-3333-4a8e-9d21-7f0c3b9e4a16";

const prompt = (cwd) => Readable.from([JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: SESSION, cwd, prompt: "go on" })]);

test("the prompt hook delivers a person's reply to the session's note once, and its next Prism result does not show it again", async (context) => {
  const place = await workspace(context);
  const api = await checkout(place, "api", { paths: ["- Plans: docs/plans"] });
  git(api, "config", "user.name", "Ada Reviewer");
  const agent = await server(context, place, api, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: SESSION } });
  const review = await reviewBrowser(context, api);
  const written = await writeArtifact(agent, PLAN, "# Billing\n\nInvoices go out late.\n");
  const id = ok(await agent.call("update_notes", { path: PLAN, operations: [{ op: "write", version: written.version, line: 3, text: "Late by how much?" }] })).results[0].note;
  const target = `note:workspace:${LOCATION}#${id}`;
  const listed = await browserRequest(review, `/api/actions?target=${encodeURIComponent(target)}`);
  const action = listed.body.actions.find((item) => item.id === "note.reply");
  const replied = await browserRequest(review, "/api/actions/apply", { method: "POST", body: { action: "note.reply", target, input: { text: "Two days.", mentions: "[]" }, revision: action.revision } });
  assert.equal(replied.status, 200);
  const app = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-note-hook-")));
  context.after(() => rm(app, { recursive: true, force: true }));
  const output = await deliverGateAnswers({ input: prompt(api), environment: { PRISM_REVIEW_APP_DIR: app } });
  assert.equal(output.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(output.hookSpecificOutput.additionalContext, /replies to your note: "Two days\."/);
  assert.equal(await deliverGateAnswers({ input: prompt(api), environment: { PRISM_REVIEW_APP_DIR: app } }), null, "the hook shows a delivery once");
  assert.equal(ok(await agent.call("get_roadmap", {})).deliveredNotes, undefined, "a delivery the hook showed is not shown again");
  const note = ok(await agent.call("get_artifact", { path: PLAN })).notes.find((item) => item.id === id);
  assert.deepEqual(note.replies[0].deliveries.map((entry) => [entry.state, entry.reason]), [["delivered", "with the person's next prompt"]]);
});
