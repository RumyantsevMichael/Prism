import assert from "node:assert/strict";
import os from "node:os";
import { rm } from "node:fs/promises";
import test from "node:test";
import { browserRequest, checkout, git, isolateGit, ok, READ_ONLY, reviewBrowser, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";

// Contract clauses 7 and 29 to 32 of the notes on documents design: people write, reply to, edit, address, and reopen notes through the review app's actions.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";
const DOC = "# Billing\n\nInvoices go out late.\n\n- First item.\n- Second item.\n";
const HOST = os.hostname();

async function project(context, { named = true } = {}) {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  if (named) git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api);
  const review = await reviewBrowser(context, api);
  const written = await writeArtifact(prism, PLAN, DOC);
  return { place, api, prism, review, version: written.version };
}
const artifactTarget = (file = PLAN) => `artifact:workspace:${file}`;
const noteTarget = (id, file = PLAN) => `note:workspace:${file.replace(/^docs\//, "")}#${id}`;
const listing = async (review, target, headers = {}) => browserRequest(review, `/api/actions?target=${encodeURIComponent(target)}`, { headers });
const actionOf = async (review, target, id) => (await listing(review, target)).body.actions?.find((action) => action.id === id);
const apply = (review, action, target, input, revision, headers = {}) => browserRequest(review, "/api/actions/apply", { method: "POST", body: { action, target, input, revision }, headers });
const view = async (review, query = "") => (await browserRequest(review, `/api/artifact?path=${encodeURIComponent(PLAN)}${query}`)).body;

async function write(review, version, block, text, mentions = [], words = null) {
  return apply(review, "note.write", artifactTarget(), { block: String(block), words: words ? JSON.stringify(words) : "", text, mentions: JSON.stringify(mentions) }, version);
}

test("clauses 29 and 32: note.write stores a person's note at a block with the Git name and host, and /api/artifact returns notes and blocks", async (context) => {
  const { prism, review, version } = await project(context);
  const listed = await listing(review, artifactTarget());
  assert.equal(listed.status, 200);
  const ids = listed.body.actions.map((action) => action.id);
  assert.ok(ids.includes("note.write"));
  assert.ok(!ids.includes("artifact.comment"), "the former comment action is no longer listed");
  const written = await write(review, version, 1, "How late is late?");
  assert.equal(written.status, 200, JSON.stringify(written.body));
  const page = await view(review);
  assert.equal(page.artifact.totalNotes, 1);
  assert.equal(page.artifact.nextNoteOffset, null);
  assert.equal(page.artifact.blocks.length, 4);
  const [note] = page.artifact.notes;
  assert.deepEqual(note.author, { type: "person", name: "Ada Reviewer", host: HOST });
  assert.deepEqual(note.block, { index: 1, kind: "paragraph", text: "Invoices go out late.", shown: "Invoices go out late." });
  assert.equal(note.words, null, "an empty words input is a note on the whole block");
  assert.equal(note.text, "How late is late?");
  // The tools read the same note.
  assert.equal(ok(await prism.call("get_artifact", { path: PLAN })).notes[0].id, note.id);
});

test("clause 29: note.write is applied against the artifact's version, and a page that read an older version is refused as stale", async (context) => {
  const { prism, review, version } = await project(context);
  await writeArtifact(prism, PLAN, `${DOC}\nMore.\n`, { expectedVersion: version });
  const stale = await write(review, version, 1, "On the old version.");
  assert.equal(stale.status, 409);
  assert.equal((await view(review)).artifact.totalNotes, 0);
});

test("clauses 7, 29, and 30: a person replies, edits only their own note, addresses and reopens it, each against the note's newest file", async (context) => {
  const { prism, review, version } = await project(context);
  const agentNote = ok(await prism.call("update_notes", { path: PLAN, operations: [{ op: "write", version, line: 5, text: "Order these items." }] })).results[0].note;
  const target = noteTarget(agentNote);
  const reply = await actionOf(review, target, "note.reply");
  assert.ok(reply, "a note lists note.reply");
  assert.equal(await actionOf(review, target, "note.edit").then((action) => action?.available ?? false), false, "only the author may edit");
  assert.equal((await apply(review, "note.reply", target, { text: "Alphabetically.", mentions: "[]" }, reply.revision)).status, 200);
  // The reply changed the newest file, so the old revision is stale.
  assert.equal((await apply(review, "note.reply", target, { text: "Again.", mentions: "[]" }, reply.revision)).status, 409);
  const address = await actionOf(review, target, "note.address");
  assert.equal((await apply(review, "note.address", target, {}, address.revision)).status, 200);
  assert.equal((await actionOf(review, target, "note.address"))?.available ?? false, false, "an addressed note offers no Mark addressed");
  const reopen = await actionOf(review, target, "note.reopen");
  assert.equal((await apply(review, "note.reopen", target, {}, reopen.revision)).status, 200);
  const note = (await view(review)).artifact.notes[0];
  assert.equal(note.state, "open");
  assert.deepEqual(note.stateHistory.map((entry) => [entry.state, entry.by.name]), [["addressed", "Ada Reviewer"], ["open", "Ada Reviewer"]]);
  assert.equal(note.replies[0].author.name, "Ada Reviewer");
  assert.equal(note.replies[0].text, "Alphabetically.");

  const own = (await view(review)).artifact.notes.length;
  assert.equal(own, 1);
  assert.equal((await write(review, version, 2, "Mine.")).status, 200);
  const mine = (await view(review)).artifact.notes.find((item) => item.text === "Mine.");
  const edit = await actionOf(review, noteTarget(mine.id), "note.edit");
  assert.equal(edit.available, true);
  assert.equal((await apply(review, "note.edit", noteTarget(mine.id), { text: "Mine, corrected.", mentions: "[]" }, edit.revision)).status, 200);
  const edited = (await view(review)).artifact.notes.find((item) => item.id === mine.id);
  assert.equal(edited.text, "Mine, corrected.");
  assert.equal(edited.edited, true);
  assert.deepEqual(edited.earlierTexts.map((entry) => entry.text), ["Mine."]);
});

test("clause 31: a checkout whose Git names no user is refused with author_unknown, and a tab without a write session changes nothing", async (context) => {
  const { review, version } = await project(context, { named: false });
  const refused = await write(review, version, 1, "Who am I?");
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "author_unknown");
  const readOnly = await apply(review, "note.write", artifactTarget(), { block: "1", text: "No session.", mentions: "[]" }, version, READ_ONLY);
  assert.equal(readOnly.status, 403);
  assert.equal((await view(review)).artifact.totalNotes, 0);
});

test("clause 31: a person's note takes work item and session mentions, and an unknown block or a text past 4000 characters is refused", async (context) => {
  const { prism, review, version } = await project(context);
  const roadmap = ok(await prism.call("get_roadmap", {}));
  ok(await prism.call("update_roadmap", { expectedRevision: roadmap.revision ?? null, operations: [{ op: "add_initiative", id: "billing", title: "Billing", intent: "Send invoices on time.", band: "Next" }] }));
  const mentions = [{ kind: "item", id: "billing" }, { kind: "session", id: "session-0123456789abcdef" }];
  assert.equal((await write(review, version, 1, "Look here.", mentions)).status, 200);
  assert.deepEqual((await view(review)).artifact.notes[0].mentions, mentions);
  assert.equal((await write(review, version, 9, "No such block.")).status, 400);
  assert.equal((await write(review, version, 1, "x".repeat(4001))).status, 400);
  assert.equal((await write(review, version, 1, "Unknown item.", [{ kind: "item", id: "nope" }])).status, 400);
});

test("clauses 29 and 31: note.write takes the words a person selected with their start in the block's shown text, and refuses words that are not there", async (context) => {
  const { prism, review, version } = await project(context);
  const written = await write(review, version, 1, "Late by how much?", [], { text: "go out late", start: 9 });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  const [note] = (await view(review)).artifact.notes;
  assert.deepEqual(note.words, { text: "go out late", start: 9 });
  assert.deepEqual(note.placement.words, { status: "kept", start: 9 });
  assert.deepEqual(ok(await prism.call("get_artifact", { path: PLAN })).notes[0].words, note.words);
  for (const words of [{ text: "go out late", start: 3 }, { text: "arrive early", start: 9 }, { text: "Second item.", start: 0 }]) {
    const refused = await write(review, version, 1, "Wrong words.", [], words);
    assert.equal(refused.status, 400, JSON.stringify(words));
    assert.equal(refused.body.code, "words_not_found");
  }
  assert.equal((await view(review)).artifact.totalNotes, 1, "a refused note stores nothing");
});
