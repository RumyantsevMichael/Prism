import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { CLAUDE_CLIENT, CLAUDE_SESSION, INITIATIVE, MACHINE, askGate, askerFixture, askerServer, answer, card, result } from "./fixtures/gate-askers.mjs";
import { ACCOUNT, CLOUD_ENV, IN_CLOUD, askedGate, continuationRecord, posixOnly, target } from "./fixtures/answer-continues.mjs";
import { computers, continuationFile, goesTo, machineOf, otherComputer } from "./fixtures/answer-targets.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §52, §53, §54.
// Contract: docs/plans/answer-continues-work/answer-taken/slice.md clauses 7, 10, and 11.
// Once a session took an answer, nothing continues the work for it again, its card tells the person no way to reach the session,
// and an agent's change made at the revision it read before the take still applies.

const TAKEN_REASON = "Prism closed this question when a session took its answer.";
const REACH = "Prism cannot reach this session, because no wait holds the question. Send any message in that Claude Code session, and it reads the answer.";
const stateFile = (root) => path.join(root, ".prism", "initiatives", INITIATIVE, "state.json");
const ASK = { op: "ask", kind: "decision", question: "Ship the new export layout?", context: "The scripts moved.", artifacts: [], options: [{ id: "yes", label: "Yes", consequence: "Ship it." }, { id: "no", label: "No", consequence: "Hold it." }], recommended: { option: "yes", reason: "The scripts moved." } };

// A take that a session on another machine recorded, as a store sync brings it here: the asker record holds the take and the gate is closed.
async function takeElsewhere(root, id) {
  const { takeGate } = await import("../../dist/server/workflow/gate-askers.mjs");
  const { closeTakenGate } = await import("../../dist/server/workflow/state.mjs");
  const { take } = await takeGate(root, { initiative: INITIATIVE, gate: id }, { harness: "Claude Code", machine: "studio", machineId: null, checkout: "prism/main", cloud: null, launched: false, via: "hook", continuation: null });
  assert.equal(await closeTakenGate(root, INITIATIVE, id, take.at), true);
}

test("clause 10: a targeted continuation of an answer that a session already took starts nothing and leaves its record as it is", { skip: posixOnly, timeout: 120000 }, async (t) => {
  // A cloud session asks, and the person's phone answers it to this computer, which then wakes the cloud session.
  const { s, id } = await askedGate(t, { env: CLOUD_ENV });
  const here = await settled(() => machineOf(s.app), Boolean);
  await settled(() => computers(s.root)[here], Boolean);
  const phone = await otherComputer(t, { env: { ...IN_CLOUD, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT } });
  await phone.answer(s.root, target(id), { choice: "drop", goesTo: goesTo("wake", here) });
  assert.equal(continuationRecord(s.root, id)?.state, "pending", "the answer waits for this computer");
  await takeElsewhere(s.root, id);
  const before = readFileSync(continuationFile(s.root, id), "utf8");

  const { continueTargeted } = await import("../../dist/server/workflow/actions.mjs");
  const continued = await continueTargeted({ projectRoot: s.root, reference: target(id), env: process.env });
  assert.equal(continued, null);
  await pause(500, "a taken answer must start nothing, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []], "no wake is sent and no session starts");
  assert.equal(readFileSync(continuationFile(s.root, id), "utf8"), before, "the continuation record stays as it was");
});

test("clause 11: a taken answer's card tells the person no way to reach the open session, while an untaken one still does", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const s = await askerFixture(t);
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const taken = await askGate(server);
  const untaken = await askGate(server, { question: "Drop the old import path?" });
  const review = await s.page();
  await settled(async () => (await card(review, taken))?.asker, Boolean);
  const waiting = server.start("wait_for_user_gate", { initiative: INITIATIVE, gateIds: [taken] });
  await settled(async () => (await card(review, taken))?.asker?.state, "waiting");
  assert.equal((await answer(review, taken, "keep")).status, 200);
  assert.equal((await waiting.done).result.structuredContent.status, "answered");
  assert.equal((await answer(review, untaken, "drop")).status, 200);
  // The session that asked both is still open, and no wait holds either question.
  await s.setAgentsOpen([CLAUDE_SESSION]);

  const took = await settled(async () => card(review, taken), (item) => item?.asker?.state === "open" && item?.taken?.known === true);
  assert.deepEqual([took.taken.harness, took.taken.machine, took.taken.via], ["Claude Code", MACHINE, "wait"]);
  assert.equal(took.asker.reach, null, "the session already has the answer, so the card asks the person to send it nothing");
  const open = await settled(async () => card(review, untaken), (item) => item?.asker?.state === "open");
  assert.equal(open.taken, null);
  assert.equal(open.asker.reach, REACH, "an untaken answer still tells the person how the open session reads it");
});

test("clause 7: a resolve of a taken gate made at the revision read before the take applies the change's other operations", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const s = await askerFixture(t);
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const first = await askGate(server);
  const second = await askGate(server, { question: "Drop the old import path?" });
  const stale = result(await server.call("get_coordination_state", { initiative: INITIATIVE })).revision;
  // Two takes close both gates, the later-asked one first, as two sessions might.
  await takeElsewhere(s.root, second);
  await takeElsewhere(s.root, first);
  assert.notEqual(result(await server.call("get_coordination_state", { initiative: INITIATIVE })).revision, stale, "the takes moved the revision");

  const changed = result(await server.call("update_coordination_state", { initiative: INITIATIVE, expectedRevision: stale, changes: { gateOperations: [{ op: "resolve", id: first, reason: "Acted on the answer." }, ASK] } }));
  assert.deepEqual(changed.alreadyClosed.map((gate) => gate.id), [first]);
  assert.equal(changed.openedGates.length, 1, "the other operation of the change applies");
  const state = JSON.parse(readFileSync(stateFile(s.root), "utf8"));
  assert.deepEqual(state.pending.map((gate) => gate.id), [changed.openedGates[0].id]);
  assert.deepEqual(state.closed.filter((gate) => gate.reason === TAKEN_REASON).map((gate) => gate.id), [second, first], "both takes' closings stay");
});

test("clause 7: a change made at a revision that another write than a take has since replaced still conflicts", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const s = await askerFixture(t);
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const id = await askGate(server);
  const stale = result(await server.call("get_coordination_state", { initiative: INITIATIVE })).revision;
  await takeElsewhere(s.root, id);
  // Another agent's write lands after the take.
  await askGate(server, { question: "Drop the old import path?" });
  const bytes = readFileSync(stateFile(s.root), "utf8");
  const refused = await server.call("update_coordination_state", { initiative: INITIATIVE, expectedRevision: stale, changes: { gateOperations: [{ op: "resolve", id, reason: "Acted on the answer." }, ASK] } });
  assert.throws(() => result(refused), /revision/i, "a change since that is not a take keeps the revision conflict");
  assert.equal(readFileSync(stateFile(s.root), "utf8"), bytes, "the state record is not written");
});
