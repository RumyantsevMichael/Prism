import assert from "node:assert/strict";
import test from "node:test";
import { CLAUDE_CLIENT, CLAUDE_SESSION, INITIATIVE, actionOf, apply, askGate, askerFixture, askerServer, answer, card, listing } from "./fixtures/gate-askers.mjs";
import { settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §4, §10, §24, §25, §28.
// Contract: docs/plans/late-gate-answers/slice.md clauses 14 to 17; docs/plans/answer-continues-work/slice.md clauses 1, 7, and 13.
// Once an answer cannot reach its asker, answering it continues the work, by a new orchestration session where no other way applies,
// which starts as a launch that names the answered gate; Continue then says why it is unavailable or continues it again.

const posixOnly = process.platform === "win32" ? "the stub hosts and dialogs are POSIX scripts" : false;
const target = (id, initiative = INITIATIVE) => `gate:${initiative}/${id}`;
const continueAction = async (review, id, initiative) => actionOf(await listing(review.base, target(id, initiative), review.headers), "gate.continue");
const pick = async (review, id, initiative) => apply(review.base, { action: "gate.continue", target: target(id, initiative), input: {}, revision: (await continueAction(review, id, initiative)).revision }, review.headers);

async function answered(t, options = {}) {
  const s = await askerFixture(t, { dialog: { code: 0 }, ...options });
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const id = await askGate(server);
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  const response = await answer(review, id);
  assert.equal(response.status, 200);
  return { s, server, id, review, response };
}

// A gate that no session asked, so its asker is unknown and a new orchestration session is the way its answer continues.
async function askedByNoSession(s, initiative = INITIATIVE) {
  const { readCoordinationState, updateCoordinationState } = await import("../../dist/server/workflow/state.mjs");
  const read = await readCoordinationState({ projectRoot: s.root, initiative });
  const changed = await updateCoordinationState({ projectRoot: s.root, initiative, expectedRevision: read.exists ? read.revision : null, changes: { gateOperations: [
    { op: "ask", kind: "decision", question: "Keep the old export layout?", context: "Two scripts still read the old layout.", artifacts: [], options: [{ id: "keep", label: "Keep", consequence: "Exports write both layouts." }, { id: "drop", label: "Drop", consequence: "Exports write only the new layout." }], recommended: { option: "keep", reason: "Both scripts still read it." } }
  ] } });
  return changed.openedGates[0].id;
}

test("clause 14: an answered gate whose asker is not running lists Continue, which says the work already continued", { skip: posixOnly }, async (t) => {
  const { id, review } = await answered(t);
  const action = await continueAction(review, id);
  assert.deepEqual([action.label, action.group, action.effect], ["Continue", "Question", "Continues the work with the answer on this computer: Prism wakes the cloud session that asked, resumes the session that asked, or starts a new orchestration session, whichever applies first."]);
  assert.deepEqual(action.fields, []);
  assert.equal(action.recommended, null);
  assert.equal(action.available, false);
  assert.match(action.reason, /^The work already continued on /);
});

test("clause 15: Continue is unavailable before an answer, and while the asker is open", { skip: posixOnly }, async (t) => {
  const s = await askerFixture(t, { dialog: { code: 0 } });
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const id = await askGate(server);
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  assert.deepEqual([(await continueAction(review, id)).available, (await continueAction(review, id)).reason], [false, "Answer the question first."]);
  const wait = server.start("wait_for_user_gate", { initiative: INITIATIVE, gateId: id, maxWaitMinutes: 5 });
  await settled(async () => (await card(review, id))?.asker?.state, "waiting");
  assert.equal((await continueAction(review, id)).reason, "Answer the question first.");
  wait.cancel();
  await s.setAgentsOpen([CLAUDE_SESSION]);
  await settled(async () => (await card(review, id))?.asker?.state, "open");
  assert.equal((await answer(review, id)).status, 200);
  assert.equal((await continueAction(review, id)).reason, "The session that asked is open, so it reads your answer when it gets a message.");
});

test("clauses 14, 16: a gate of an initiative that the roadmap does not list starts no new session", { skip: posixOnly }, async (t) => {
  const s = await askerFixture(t, { dialog: { code: 0 } });
  const id = await askedByNoSession(s, "drafts");
  const review = await s.page();
  const response = await answer(review, id, "keep", "drafts");
  assert.equal(response.status, 200);
  assert.equal(response.json.continuation.reason, "The roadmap does not list this initiative, so a new session has nothing to resume from.");
  const action = await continueAction(review, id, "drafts");
  assert.equal(action.reason, "Nothing continues the work from this computer: The roadmap does not list this initiative, so a new session has nothing to resume from.");
  assert.equal(action.recommended, null);
});

test("clauses 16, 17: a new session starts as a launch that names the answered gate", { skip: posixOnly }, async (t) => {
  const s = await askerFixture(t, { dialog: { code: 0 } });
  const id = await askedByNoSession(s);
  const review = await s.page();
  const started = await answer(review, id);
  assert.equal(started.status, 200, started.text);
  const [run] = await settled(() => s.runs("claude"), (runs) => runs.length === 1);
  const prompt = await settled(() => s.inputs(run.pid).find((message) => message.type === "user"), Boolean);
  assert.equal(prompt.message.content, `/prism:orchestrate ${INITIATIVE} answered-gate ${id}`);
  const launches = (await (await fetch(`${review.base}/api/launches`)).json()).launches;
  assert.deepEqual(launches.map((item) => [item.id, item.initiative]), [[started.json.continuation.launch, INITIATIVE]], "the new session is a launched session of the initiative");
});

test("clause 17: a Codex new session names the answered gate in its turn", { skip: posixOnly }, async (t) => {
  const s = await askerFixture(t, { dialog: { code: 0 } });
  const id = await askedByNoSession(s);
  const { updateCoordinationState, readCoordinationState } = await import("../../dist/server/workflow/state.mjs");
  const read = await readCoordinationState({ projectRoot: s.root, initiative: INITIATIVE });
  await updateCoordinationState({ projectRoot: s.root, initiative: INITIATIVE, expectedRevision: read.revision, changes: { settings: { host: "codex" } } });
  const review = await s.page();
  assert.equal((await answer(review, id)).status, 200);
  const [run] = await settled(() => s.runs("codex"), (runs) => runs.length === 1);
  const turn = await settled(() => s.inputs(run.pid).find((message) => message.method === "turn/start"), Boolean);
  assert.deepEqual(turn.params.input, [{ type: "text", text: `$prism:orchestrate ${INITIATIVE} answered-gate ${id}` }]);
});

// The roadmap records a ship or a supersession as a decision on the initiative's entry, written here as Prism writes it.
async function decide(root, decision) {
  const { readRecord, writeRecord } = await import("../../dist/server/workflow/record-store.mjs");
  const roadmap = JSON.parse((await readRecord(root, { kind: "roadmap" })).bytes.toString("utf8"));
  for (const entry of roadmap.initiatives) if (entry.id === INITIATIVE) entry.decision = decision;
  await writeRecord(root, { kind: "roadmap" }, `${JSON.stringify(roadmap, null, 2)}\n`);
}

test("clause 16: a superseded initiative starts no new session", { skip: posixOnly }, async (t) => {
  const s = await askerFixture(t, { dialog: { code: 0 } });
  const id = await askedByNoSession(s);
  const review = await s.page();
  await decide(s.root, { kind: "superseded", at: new Date().toISOString(), by: "search", reason: "Search covers it." });
  const response = await answer(review, id);
  assert.equal(response.status, 200, response.text);
  assert.deepEqual([response.json.continuation.state, response.json.continuation.reason], ["none", "The initiative was superseded, so it is history."]);
  const action = await continueAction(review, id);
  assert.equal(action.reason, "Nothing continues the work from this computer: The initiative was superseded, so it is history.");
  assert.equal(action.recommended, null);
  assert.deepEqual(s.runs(), []);
});

test("clauses 15, 16: a shipped initiative makes Continue unavailable with the shipped reason", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await answered(t);
  const at = new Date().toISOString();
  await decide(s.root, { kind: "shipped", at });
  const action = await settled(() => continueAction(review, id), (value) => value?.reason?.startsWith("The initiative shipped"));
  assert.deepEqual([action.available, action.reason], [false, `The initiative shipped on ${at.slice(0, 10)}, so its state is history.`]);
  const runs = s.runs().length;
  const refused = await pick(review, id);
  assert.equal(refused.status, 409);
  assert.equal(s.runs().length, runs);
});
