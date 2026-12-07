import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { browserRequest, checkout, git, isolateGit, ok, requirementFile, reviewBrowser, server, shapedEntry, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";

// Contract clauses 69 and 70 of the notes on documents design: work item reads return the open notes that mention the item, and an emerging item's comments hold people's notes and replies on its drafts.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const FILE = "docs/requirements/billing.md";
const LOCATION = "requirements/billing.md";

async function project(context) {
  const place = await workspace(context);
  const api = await checkout(place, "api", { paths: ["- Requirements: docs/requirements", "- Plans: docs/plans"] });
  git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api);
  const review = await reviewBrowser(context, api);
  const written = await writeArtifact(prism, FILE, requirementFile("Billing"));
  return { place, prism, review, version: written.version };
}
const personNote = (review, version, block, text, mentions = []) => browserRequest(review, "/api/actions/apply", { method: "POST", body: { action: "note.write", target: `artifact:workspace:${FILE}`, input: { block: String(block), text, mentions: JSON.stringify(mentions) }, revision: version } });
async function personReply(review, id, text) {
  const target = `note:workspace:${LOCATION}#${id}`;
  const action = (await browserRequest(review, `/api/actions?target=${encodeURIComponent(target)}`)).body.actions.find((item) => item.id === "note.reply");
  return browserRequest(review, "/api/actions/apply", { method: "POST", body: { action: "note.reply", target, input: { text, mentions: "[]" }, revision: action.revision } });
}

test("clause 69: get_work_item returns every open note that mentions the item, with its artifact, and leaves out addressed ones", async (context) => {
  const { prism, review, version } = await project(context);
  const roadmap = ok(await prism.call("get_roadmap", {}));
  ok(await prism.call("update_roadmap", { expectedRevision: roadmap.revision ?? null, operations: [{ op: "add_initiative", id: "billing", title: "Billing", intent: "Send invoices on time.", band: "Next" }] }));
  assert.equal((await personNote(review, version, 3, "Billing should read this.", [{ kind: "item", id: "billing" }])).status, 200);
  assert.equal((await personNote(review, version, 5, "Not for billing.")).status, 200);
  const agentNote = ok(await prism.call("update_notes", { path: FILE, operations: [{ op: "write", version, line: 9, text: "Also for billing.", mentions: [{ kind: "item", id: "billing" }] }] })).results[0].note;
  ok(await prism.call("update_notes", { path: FILE, operations: [{ op: "set_state", note: agentNote, state: "addressed" }] }));
  const item = ok(await prism.call("get_work_item", { item: "billing" }));
  assert.equal(item.notes.length, 1);
  assert.deepEqual(item.notes[0].artifact, { path: FILE, scope: item.notes[0].artifact.scope });
  assert.equal(item.notes[0].note.text, "Billing should read this.");
  assert.equal(typeof item.notes[0].note.placement.index, "number");
});

test("clause 70: an emerging item's comments hold each note and reply a person wrote on its cited drafts after the record changed, and no agent's", async (context) => {
  const { prism, review, version } = await project(context);
  await shapedEntry(prism, review, { id: "billing", title: "Billing", intent: "Send invoices on time.", band: "Next", requirements: [`${FILE}#1`] });
  const before = ok(await prism.call("get_work_item", { item: "billing" }));
  assert.equal(before.stage, "emerging");
  assert.equal((await personNote(review, version, 3, "Is late the problem, or wrong?")).status, 200);
  const id = ok(await prism.call("get_artifact", { path: FILE })).notes.find((note) => note.text === "Is late the problem, or wrong?").id;
  assert.equal((await personReply(review, id, "Both, actually.")).status, 200);
  ok(await prism.call("update_notes", { path: FILE, operations: [{ op: "reply", note: id, text: "An agent's reply." }] }));
  const item = ok(await prism.call("get_work_item", { item: "billing" }));
  const texts = item.comments.map((comment) => comment.text);
  assert.ok(texts.includes("Is late the problem, or wrong?"));
  assert.ok(texts.includes("Both, actually."));
  assert.ok(!texts.includes("An agent's reply."), "only what people wrote is the person's input");
  const fromNote = item.comments.find((comment) => comment.text === "Is late the problem, or wrong?");
  assert.equal(fromNote.note, id);
  assert.equal(fromNote.reply ?? null, null);
  assert.equal(fromNote.line, 9);
  assert.equal(fromNote.artifact.path, FILE);
  const fromReply = item.comments.find((comment) => comment.text === "Both, actually.");
  assert.equal(fromReply.note, id);
  assert.match(fromReply.reply, /^r-[0-9a-f]{16}$/);
});
