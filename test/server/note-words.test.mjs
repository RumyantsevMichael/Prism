import assert from "node:assert/strict";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { checkout, isolateGit, ok, refused, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";

// Contract clauses 2, 6, 13, 17, 23, 25, and 26 of the notes on documents design: a note on words within one block keeps those words and their place, and shows whether they are still there on a later version.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const PLAN = "docs/plans/billing/slice.md";
const PLAN_LOCATION = "plans/billing/slice.md";
const DOC = [
  "# Billing", "",
  "Requirement: The system shall produce a report **signed with the service key** within one minute, and a report within one day.", "",
  "| Field | Rule |", "| - | - |", "| total | signed |", ""
].join("\n");
const SHOWN = "Requirement: The system shall produce a report signed with the service key within one minute, and a report within one day.";
const CLIENT = { name: "claude-code", version: "2.1.330" };

async function project(context, session = "9a0c1f2e-1111-4a8e-9d21-7f0c3b9e4a16") {
  const place = await workspace(context);
  const api = await checkout(place, "api");
  const agent = await server(context, place, api, { env: { CLAUDE_CODE_SESSION_ID: session }, client: CLIENT });
  const written = await writeArtifact(agent, PLAN, DOC);
  return { place, api, agent, version: written.version };
}
const update = (prism, operations) => prism.call("update_notes", { path: PLAN, operations });
const notes = async (prism) => ok(await prism.call("get_artifact", { path: PLAN })).notes;

test("clause 2: a block's shown text is what a reader sees, without Markdown marks, and a table's cells read as words", async (context) => {
  const { agent } = await project(context);
  const { blocks } = ok(await agent.call("get_artifact", { path: PLAN }));
  assert.equal(blocks[1].shown, SHOWN);
  assert.equal(blocks[2].shown, "Field Rule total signed");
});

test("clauses 6, 13, and 23: write with words stores the words and their start in the block's shown text, and occurrence picks which appearance", async (context) => {
  const { place, agent, version } = await project(context);
  const first = ok(await update(agent, [{ op: "write", version, line: 3, text: "Which key?", words: "signed with the service key" }])).results[0].note;
  const [note] = await notes(agent);
  assert.equal(note.id, first);
  assert.deepEqual(note.words, { text: "signed with the service key", start: SHOWN.indexOf("signed with") });
  assert.deepEqual(note.placement, { status: "same", index: 1, line: 3, words: { status: "kept", start: SHOWN.indexOf("signed with") } });
  const folder = path.join(place.store, "artifact-notes", ...PLAN_LOCATION.split("/"), first);
  const stored = JSON.parse(await readFile(path.join(folder, (await readdir(folder))[0]), "utf8"));
  assert.deepEqual(stored.words, note.words, "the note's first file holds its words");
  assert.equal(stored.block.shown, SHOWN);

  const other = await project(context, "9a0c1f2e-2222-4a8e-9d21-7f0c3b9e4a16");
  const second = ok(await update(other.agent, [{ op: "write", version: other.version, line: 3, text: "The second one.", words: "a report", occurrence: 2 }])).results[0].note;
  const found = (await notes(other.agent)).find((item) => item.id === second);
  assert.deepEqual(found.words, { text: "a report", start: SHOWN.lastIndexOf("a report") });
});

test("clauses 13 and 25: words the block's shown text does not hold, Markdown marks, too few occurrences, and words on a diagram are refused with words_not_found", async (context) => {
  const { agent, version } = await project(context);
  for (const operation of [
    { words: "the payer's key" },
    { words: "**signed with the service key**" },
    { words: "a report", occurrence: 3 },
    { words: "total", line: 3 }
  ]) {
    const error = refused(await update(agent, [{ op: "write", version, line: 3, text: "On words.", ...operation }]), "words_not_found");
    assert.match(error.message, /shown/);
  }
  refused(await update(agent, [{ op: "write", version, line: 3, text: "Blank words.", words: "   " }]), "text_invalid");
  refused(await update(agent, [{ op: "write", version, line: 3, text: "Too long.", words: "x".repeat(1001) }]), "text_invalid");
  const diagram = await writeArtifact(agent, "docs/plans/billing/model.puml", "@startuml\nclass Invoice\n@enduml\n");
  refused(await agent.call("update_notes", { path: "docs/plans/billing/model.puml", operations: [{ op: "write", version: diagram.version, line: 2, text: "On a class.", words: "Invoice" }] }), "words_not_found");
  assert.deepEqual(await notes(agent), [], "a refused call stores nothing");
});

test("clause 17: on a later version the words are kept at the occurrence nearest their written start, or gone while the note stays at its block", async (context) => {
  const { agent, version } = await project(context);
  const kept = ok(await update(agent, [{ op: "write", version, line: 3, text: "The later report.", words: "a report", occurrence: 2 }])).results[0].note;
  const gone = ok(await update(agent, [{ op: "write", version, line: 5, text: "On the rule.", words: "signed" }])).results[0].note;
  const next = DOC.replace("Requirement: The system", "Requirement: Each time, the system").replace("| total | signed |", "| total | sealed |");
  await writeArtifact(agent, PLAN, next, { expectedVersion: version });
  const read = ok(await agent.call("get_artifact", { path: PLAN }));
  const shown = read.blocks[1].shown;
  const byId = Object.fromEntries(read.notes.map((note) => [note.id, note]));
  assert.equal(byId[kept].placement.status, "changed");
  assert.deepEqual(byId[kept].placement.words, { status: "kept", start: shown.lastIndexOf("a report") }, "the second appearance, nearest the written start");
  assert.deepEqual(byId[kept].words, { text: "a report", start: SHOWN.lastIndexOf("a report") }, "the written words stay as they were");
  assert.equal(byId[gone].placement.status, "changed");
  assert.equal(byId[gone].placement.index, 2);
  assert.deepEqual(byId[gone].placement.words, { status: "gone", start: null });
});

test("clause 26: a session's open note on words counts as its open note on that block", async (context) => {
  const { agent, version } = await project(context);
  const id = ok(await update(agent, [{ op: "write", version, line: 3, text: "On words.", words: "within one minute" }])).results[0].note;
  const error = refused(await update(agent, [{ op: "write", version, line: 3, text: "On other words.", words: "within one day" }]), "note_open_on_block");
  assert.equal(error.data.note, id);
  refused(await update(agent, [{ op: "write", version, line: 3, text: "On the whole block." }]), "note_open_on_block");
});
