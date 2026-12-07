import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { CLAUDE_CLIENT, CLAUDE_SESSION, INITIATIVE, MACHINE, askGate, askerFixture, askerServer, answer, card, filesBelow, get, result } from "./fixtures/gate-askers.mjs";
import { actionOf, apply, askedGate, answerNow, continuationRecord, listing, target } from "./fixtures/answer-continues.mjs";
import { settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §51, §52, §53, §54.
// Contract: docs/plans/answer-continues-work/answer-taken/slice.md clauses 1 to 3, 6 to 10, and 13.
// Prism closes an initiative's gate once its answer reaches an agent, records which session took it beside the gate, accepts an agent's
// later closing without a change, and lists an answer that no session took within 7 days apart from Answered.

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const TAKEN_REASON = "Prism closed this question when a session took its answer.";
const TAKEN_NOTE = "Prism closed each answered gate as it gave you the answer, so none needs a resolve operation.";
const WITHDRAWN_REASON = "The person withdrew this question without an answer.";
const CHECKOUT = (root) => `${path.basename(root)}/main`;
const OLD_GATE_KEYS = new Set(["id", "kind", "slice", "question", "context", "artifacts", "options", "recommended", "askedAt", "standing", "answer", "closedAt", "reason"]);
const DAY_MS = 24 * 60 * 60 * 1000;

const stateFile = (root) => path.join(root, ".prism", "initiatives", INITIATIVE, "state.json");
const askerFile = (root, id) => path.join(root, ".prism", "initiatives", INITIATIVE, "askers", `${id}.json`);
const askerRecord = (root, id) => existsSync(askerFile(root, id)) ? JSON.parse(readFileSync(askerFile(root, id), "utf8")) : null;
const attention = async (review) => (await get(review.base, "api/entity?ref=attention", review.headers)).json.data;
const listedIn = (data, id) => ["needsYou", "answered", "notTaken", "earlier"].filter((group) => (data[group] ?? []).some((item) => item.id === id));
const toolText = (response) => response.result.content.map((part) => part.text ?? "").join("\n");

// A Claude Code session on this machine asks a gate whose answer it then waits for, so no continuation runs for it.
async function waitedGate(t) {
  const s = await askerFixture(t);
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const id = await askGate(server);
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker, Boolean);
  return { s, server, id, review };
}

// Moves the time of a gate's answer back by days in the checkout's coordination state, as if the person answered then.
function answeredDaysAgo(root, id, days) {
  const state = JSON.parse(readFileSync(stateFile(root), "utf8"));
  const gate = [...state.pending, ...(state.closed ?? [])].find((item) => item.id === id);
  gate.answer.answeredAt = new Date(Date.now() - days * DAY_MS).toISOString();
  writeFileSync(stateFile(root), `${JSON.stringify(state, null, 2)}\n`);
  return gate.answer.answeredAt;
}

test("clauses 1, 2, 3, 8, 9, 10: a wait that returns the answer takes it, closes the gate with its answer, and the card names the session", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const { s, server, id, review } = await waitedGate(t);
  const waiting = server.start("wait_for_user_gate", { initiative: INITIATIVE, gateIds: [id] });
  await settled(async () => (await card(review, id))?.asker?.state, "waiting");
  assert.equal((await answer(review, id, "keep")).status, 200);
  const returned = await waiting.done;
  assert.equal(returned.result.structuredContent.status, "answered");
  assert.ok(toolText(returned).includes(TAKEN_NOTE), "the wait's text says Prism closed the gate");
  assert.doesNotMatch(toolText(returned), /resolve operation for its id|remove each answered gate/, "the wait no longer asks the agent to resolve the gate");

  const state = result(await server.call("get_coordination_state", { initiative: INITIATIVE })).state;
  assert.equal(state.pending.some((gate) => gate.id === id), false, "the gate left pending");
  const closed = state.closed.find((gate) => gate.id === id);
  assert.equal(closed.reason, TAKEN_REASON);
  assert.equal(closed.answer.choice, "keep", "the closed gate keeps the person's answer");
  assert.deepEqual(Object.keys(closed).filter((key) => !OLD_GATE_KEYS.has(key)), [], "the closed gate holds only fields that earlier releases know");

  const taken = askerRecord(s.root, id).taken;
  assert.match(taken.machineId, /^machine-[0-9a-f]{16}$/);
  assert.ok(!Number.isNaN(Date.parse(taken.at)), "the take names its time");
  assert.equal(closed.closedAt, taken.at, "the gate closed at the take's time");
  assert.deepEqual({ ...taken, machineId: undefined, at: undefined }, { harness: "Claude Code", machine: MACHINE, machineId: undefined, checkout: CHECKOUT(s.root), cloud: null, launched: false, via: "wait", continuation: null, at: undefined });
  assert.equal(askerRecord(s.root, id).harness, "Claude Code", "the asker fields stay beside the take");
  assert.deepEqual(filesBelow(s.root).filter((entry) => entry.text.includes(CLAUDE_SESSION)).map((entry) => entry.file), [], "no shared record holds the session id");

  const item = await settled(async () => (await attention(review)).answered.find((entry) => entry.id === id), (entry) => entry?.taken?.known === true);
  assert.deepEqual(item.taken, { known: true, harness: "Claude Code", machine: MACHINE, checkout: CHECKOUT(s.root), cloud: false, session: null, via: "wait", continuation: null, at: taken.at });
  assert.deepEqual(item.answer.choice, "keep");
  assert.deepEqual(listedIn(await attention(review), id), ["answered"], "the taken gate lists once, under Answered");

  const before = readFileSync(askerFile(s.root, id), "utf8");
  const again = await server.call("wait_for_user_gate", { initiative: INITIATIVE, gateIds: [id] });
  assert.equal(again.result.structuredContent.status, "answered", "a wait on a taken gate returns its answer");
  assert.deepEqual(again.result.structuredContent.answered.map((gate) => [gate.id, gate.answer.choice]), [[id, "keep"]]);
  assert.equal(readFileSync(askerFile(s.root, id), "utf8"), before, "a later wait keeps the first take");
});

test("clause 7: an agent's resolve of a gate that Prism closed reports it as already closed and changes no record", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const { s, server, id, review } = await waitedGate(t);
  const stale = result(await server.call("get_coordination_state", { initiative: INITIATIVE })).revision;
  const waiting = server.start("wait_for_user_gate", { initiative: INITIATIVE, gateIds: [id] });
  await settled(async () => (await card(review, id))?.asker?.state, "waiting");
  await answer(review, id, "drop");
  await waiting.done;
  const bytes = readFileSync(stateFile(s.root), "utf8");
  const revision = result(await server.call("get_coordination_state", { initiative: INITIATIVE })).revision;
  const taken = askerRecord(s.root, id).taken;
  const resolved = result(await server.call("update_coordination_state", { initiative: INITIATIVE, expectedRevision: stale, changes: { gateOperations: [{ op: "resolve", id, reason: "Acted on the answer." }] } }));
  const answeredAt = JSON.parse(bytes).closed.find((gate) => gate.id === id).answer.answeredAt;
  assert.deepEqual(resolved.alreadyClosed, [{ id, answer: { choice: "drop", note: null, answeredAt }, taken: { known: true, harness: "Claude Code", machine: MACHINE, checkout: CHECKOUT(s.root), cloud: false, session: null, via: "wait", continuation: null, at: taken.at } }]);
  assert.equal(readFileSync(stateFile(s.root), "utf8"), bytes, "the state record is not written");
  assert.equal(result(await server.call("get_coordination_state", { initiative: INITIATIVE })).revision, revision);
  assert.deepEqual(askerRecord(s.root, id).taken, taken, "the record of who took the answer stays");
  const unknown = await server.call("update_coordination_state", { initiative: INITIATIVE, expectedRevision: revision, changes: { gateOperations: [{ op: "resolve", id: "gate-0123456789ab", reason: "Gone." }] } });
  assert.throws(() => result(unknown), /No pending user gate has the id gate-0123456789ab/, "a gate that was never closed by a take is still unknown");
});

test("clause 6: a continuation that started takes the answer for the session it continued and closes the gate", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const { s, id, review } = await askedGate(t);
  assert.equal((await answerNow(review, id)).status, 200);
  const item = await settled(async () => (await attention(review)).answered.find((entry) => entry.id === id), (entry) => entry?.taken?.known === true);
  const record = continuationRecord(s.root, id);
  assert.ok(["started", "delivered"].includes(record.state), `the continuation ran: ${JSON.stringify(record)}`);
  assert.deepEqual([item.taken.via, item.taken.continuation, item.taken.harness, item.taken.machine], ["continuation", record.kind, "Claude Code", MACHINE]);
  const state = JSON.parse(readFileSync(stateFile(s.root), "utf8"));
  assert.equal(state.pending.some((gate) => gate.id === id), false);
  assert.equal(state.closed.find((gate) => gate.id === id).reason, TAKEN_REASON);
  assert.equal(askerRecord(s.root, id).taken.via, "continuation");
});

test("clauses 9, 10, 13: an answer no session took for 7 days lists apart, and withdrawing it keeps the answer and tells a returning wait", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const { s, server, id, review } = await waitedGate(t);
  // The asking session is open, so the answer starts no continuation, and nothing takes it.
  await s.setAgentsOpen([CLAUDE_SESSION]);
  await settled(async () => (await card(review, id))?.asker?.state, "open");
  await answer(review, id, "keep");
  const fresh = await settled(async () => (await attention(review)).answered.find((entry) => entry.id === id), Boolean);
  assert.equal(fresh.taken, null, "an answer no session took has no take");
  assert.deepEqual(listedIn(await attention(review), id), ["answered"]);
  assert.equal(actionOf(await listing(review.base, target(id), review.headers), "gate.withdraw").unavailable, "The question already has an answer.", "a week-young answer cannot be withdrawn");

  const answeredAt = answeredDaysAgo(s.root, id, 8);
  const old = await settled(async () => (await attention(review)).notTaken?.find((entry) => entry.id === id), Boolean);
  assert.deepEqual([old.answer.choice, old.answer.answeredAt, old.taken], ["keep", answeredAt, null]);
  assert.deepEqual(listedIn(await attention(review), id), ["notTaken"], "an old answer no session took lists apart from Answered");
  assert.equal(actionOf(await listing(review.base, target(id), review.headers), "gate.withdraw").unavailable, "The session that asked is open, so withdraw the question only after that session ends.", "Withdraw follows the rule of an unanswered question");

  await s.setAgents({ stdout: "[]\n" });
  const action = await settled(async () => actionOf(await listing(review.base, target(id), review.headers), "gate.withdraw"), (found) => found && !found.unavailable);
  assert.equal((await apply(review.base, { action: "gate.withdraw", target: target(id), input: {}, revision: action.revision }, review.headers)).status, 200);
  const state = JSON.parse(readFileSync(stateFile(s.root), "utf8"));
  const closed = state.closed.find((gate) => gate.id === id);
  assert.equal(closed.reason, WITHDRAWN_REASON);
  assert.deepEqual([closed.answer.choice, closed.answer.answeredAt], ["keep", answeredAt], "the withdrawn gate keeps its answer");
  assert.ok(!askerRecord(s.root, id)?.taken, "a withdrawal takes nothing");
  const returning = await server.call("wait_for_user_gate", { initiative: INITIATIVE, gateIds: [id] });
  assert.equal(returning.result.structuredContent.status, "withdrawn", "a returning wait learns that the question was withdrawn");
  assert.deepEqual(listedIn(await settled(() => attention(review), (data) => !data.notTaken?.some((entry) => entry.id === id)), id), ["earlier"]);
});

test("clause 10: a taken gate answered more than 7 days ago lists under Earlier questions, and a fresh answer lists under Answered", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const { s, server, id, review } = await waitedGate(t);
  const second = await askGate(server, { question: "Sign the exports?" });
  const waiting = server.start("wait_for_user_gate", { initiative: INITIATIVE, gateIds: [id] });
  await settled(async () => (await card(review, id))?.asker?.state, "waiting");
  await answer(review, id, "keep");
  await waiting.done;
  answeredDaysAgo(s.root, id, 9);
  await settled(async () => listedIn(await attention(review), id), (groups) => groups.length === 1 && groups[0] === "earlier");
  assert.deepEqual(listedIn(await attention(review), id), ["earlier"], "a taken gate never lists apart as not taken");
  assert.deepEqual(listedIn(await attention(review), second), ["needsYou"]);
});
