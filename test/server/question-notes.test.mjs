import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { answerGate, browserRequest, checkout, eventually, git, isolateGit, ok, refused, requirementFile, reviewBrowser, server, workspace, writeArtifact } from "./fixtures/workspace-artifacts.mjs";
import { CLAUDE_CLIENT, CLAUDE_SESSION } from "./fixtures/gate-askers.mjs";

// Contract clauses 55 to 59 of the notes on documents design: an agent's question about a block is a decision gate kept with the artifact's notes.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const GLOSSARY = "docs/Glossary.md";
const TEXT = "# Glossary\n\nTerms of the billing team.\n\n<a id=\"invoice\"></a>\n## Invoice\n\nA request for payment.\n\nSource: n/a\n";
const QUESTION = { question: "Does an invoice include credit notes?", context: "Support counts credit notes as invoices, finance does not.", options: [{ id: "yes", label: "Yes", consequence: "Credit notes are invoices." }, { id: "no", label: "No", consequence: "Credit notes are their own term." }], recommended: { option: "no", reason: "Finance owns the term." } };

async function project(context) {
  const place = await workspace(context);
  const api = await checkout(place, "api", { paths: ["- Requirements: docs/requirements", "- Plans: docs/plans", "- Glossary: docs/Glossary.md"] });
  git(api, "config", "user.name", "Ada Reviewer");
  const prism = await server(context, place, api, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const written = await writeArtifact(prism, "docs/plans/billing/terms.md", TEXT);
  const saved = process.env.PRISM_REVIEW_APP_DIR;
  process.env.PRISM_REVIEW_APP_DIR = place.app;
  context.after(() => { if (saved === undefined) delete process.env.PRISM_REVIEW_APP_DIR; else process.env.PRISM_REVIEW_APP_DIR = saved; });
  const review = await reviewBrowser(context, api);
  return { place, prism, review, file: "docs/plans/billing/terms.md", location: "plans/billing/terms.md", version: written.version };
}
const ask = (prism, file, version, extra = {}, operation = {}) => prism.call("update_notes", { path: file, operations: [{ op: "ask", version, line: 8, ...QUESTION, ...operation }], ...extra });

test("clause 55: ask records a decision gate that names the artifact, its version, and the block's text, keeps it with the notes, and returns its id", async (context) => {
  const { prism, file, version } = await project(context);
  const result = ok(await ask(prism, file, version));
  const { note, gate } = result.results[0];
  assert.match(gate, /\S/);
  const read = ok(await prism.call("get_artifact", { path: file }));
  const found = read.notes.find((item) => item.id === note);
  assert.equal(found.type, "question");
  assert.equal(found.text, QUESTION.question);
  assert.equal(found.gate.id, gate);
  assert.equal(found.gate.kind, "decision");
  assert.equal(found.gate.status, "pending");
  assert.equal(found.gate.answer, null);
  assert.deepEqual(found.block, { index: 3, kind: "paragraph", text: "A request for payment.", shown: "A request for payment." });
  assert.equal(found.words, null);
  assert.equal(found.version, version);
});

test("clauses 23 and 55: a question may be about words within its block, which it keeps with their place", async (context) => {
  const { prism, file, version } = await project(context);
  const { note } = ok(await ask(prism, file, version, {}, { words: "payment" })).results[0];
  const found = ok(await prism.call("get_artifact", { path: file })).notes.find((item) => item.id === note);
  assert.deepEqual(found.words, { text: "payment", start: 14 });
  assert.deepEqual(found.placement.words, { status: "kept", start: 14 });
  refused(await ask(prism, file, version, {}, { line: 10, words: "refund" }), "words_not_found");
});

test("clause 55: a question on an artifact that belongs to no initiative, such as the glossary, is still asked", async (context) => {
  const { prism, review } = await project(context);
  await writeArtifact(prism, "docs/requirements/billing.md", requirementFile("Billing"));
  const asked = ok(await prism.call("update_artifact", { operations: [{ op: "ask_approval", path: "docs/requirements/billing.md", context: "Billing." }] }));
  assert.equal((await answerGate(review, { id: asked.artifacts[0].gate, choice: "approve" })).status, 200);
  const written = await writeArtifact(prism, GLOSSARY, "# Glossary\n\nTerms of the billing team.\n\n<a id=\"invoice\"></a>\n## Invoice\n\nA request for payment.\n\nSource: [billing.md§1](requirements/billing.md#1)\n");
  const result = ok(await ask(prism, GLOSSARY, written.version));
  assert.ok(result.results[0].gate);
});

test("clause 56: Attention lists the question among the gates that need the person, with the block's text and its asker", async (context) => {
  const { prism, review, file, version } = await project(context);
  const { gate } = ok(await ask(prism, file, version)).results[0];
  const item = await eventually(async () => (await browserRequest(review, "/api/entity?ref=attention")).body.data.needsYou.find((entry) => entry.id === gate), 30000, "the question on Attention");
  assert.equal(item.kind, "decision");
  assert.match(JSON.stringify(item), /A request for payment\./);
  assert.equal(item.asker.known, true);
});

test("clauses 57 and 58: the person answers through gate.answer on the note-gate target, a waiting session gets the answer, and the note becomes addressed by that person", async (context) => {
  const { prism, review, file, location, version } = await project(context);
  const { note, gate } = ok(await ask(prism, file, version)).results[0];
  const waiting = prism.call("wait_for_user_gate", { artifact: file, gateIds: [gate], maxWaitMinutes: 1 });
  const target = `note-gate:workspace:${location}#${gate}`;
  const listed = await eventually(async () => (await browserRequest(review, `/api/actions?target=${encodeURIComponent(target)}`)).body.actions?.find((action) => action.id === "gate.answer"), 20000, "the gate.answer action of the question");
  const answered = await browserRequest(review, "/api/actions/apply", { method: "POST", body: { action: "gate.answer", target, input: { choice: "no" }, revision: listed.revision } });
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  const waited = ok(await waiting);
  assert.equal(waited.status, "answered");
  assert.match(JSON.stringify(waited), /"no"/);
  const found = ok(await prism.call("get_artifact", { path: file })).notes.find((item) => item.id === note);
  assert.equal(found.state, "addressed");
  assert.equal(found.stateHistory.at(-1).by.name, "Ada Reviewer");
  assert.equal(found.gate.answer.choice, "no");
});

test("clause 59: a question that names an initiative offers a new orchestration session as a continuation, and one that names none offers no new session", async (context) => {
  const { prism, review, file, location, version } = await project(context);
  const roadmap = ok(await prism.call("get_roadmap", {}));
  ok(await prism.call("update_roadmap", { expectedRevision: roadmap.revision ?? null, operations: [{ op: "add_initiative", id: "billing", title: "Billing", intent: "Send invoices on time.", band: "Next" }] }));
  const named = ok(await ask(prism, file, version, { initiative: "billing" })).results[0].gate;
  const other = await writeArtifact(prism, "docs/plans/billing/other.md", TEXT);
  const unnamed = ok(await ask(prism, "docs/plans/billing/other.md", other.version)).results[0].gate;
  const continuations = async (gateLocation, gate) => {
    const item = await eventually(async () => (await browserRequest(review, "/api/entity?ref=attention")).body.data.needsYou.find((entry) => entry.id === gate), 30000, "the question on Attention");
    return JSON.stringify(item.continuations ?? item.continuation ?? item);
  };
  assert.match(await continuations(location, named), /orchestrat|new session/i);
  assert.doesNotMatch(await continuations("plans/billing/other.md", unnamed), /orchestrat|new session/i);
});
