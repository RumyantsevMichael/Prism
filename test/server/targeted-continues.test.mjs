import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ACCOUNT, CLAUDE_CLIENT, CLOUD_ENV, INITIATIVE, IN_CLOUD, LOCAL_ENV, MACHINE, NO_LOCAL_ACCOUNT, actionOf, apply, askGate, askedGate, askerFixture, askerServer, card, claudeConfig, continuationRecord, groupOf, listing, pointer, posixOnly, target } from "./fixtures/answer-continues.mjs";
import { TEAMMATE_ACCOUNT, TEAMMATE_CONTINUE, TEAMMATE_NOTE, computers, continuationFile, folderOf, goesTo, goesToField, machineOf, otherComputer, waiting, writeComputer } from "./fixtures/answer-targets.mjs";
import { controlledPath } from "./fixtures/launched-sessions.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §29, §40 to §45.
// Contract: docs/plans/answer-continues-work/remote-answer-continues/slice.md clauses 15 to 21.
// The computer that an answer's target names continues it the next time its review app looks at the records, exactly once and
// with that target alone; the person can switch the target of an answer that waits, and continues a teammate's answer with one press.

// Reading Attention is one of the times this computer's review app looks for answers to continue.
const attention = (review) => card(review, "any-gate");
// This computer's machine id, once its review app said in the shared records that it can run sessions, so other computers list it.
const listedHere = async (s) => {
  const here = await settled(() => machineOf(s.app), Boolean);
  await settled(() => computers(s.root)[here], Boolean);
  return here;
};
// The person's phone: a cloud review app signed in to the person's Claude account, which sends no wake itself.
const phoneOf = (t) => otherComputer(t, { env: { ...IN_CLOUD, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT } });
// A second teammate's Claude account, so that a gate the first teammate asked is not this computer's own either.
const OTHER_TEAMMATE_ACCOUNT = "5f0a9c3e-1b7d-4e2a-8c6f-3d4b5a6e7f80";
const noHosts = () => ({ PATH: controlledPath(path.join(os.tmpdir(), "prism-no-hosts"), process.env.PATH) });
const continueAction = async (review, id) => actionOf(await listing(review.base, target(id), review.headers), "gate.continue");
const continueTo = async (review, id, to) => {
  const action = await continueAction(review, id);
  return apply(review.base, { action: "gate.continue", target: target(id), input: to === undefined ? {} : { goesTo: to }, revision: action.revision }, review.headers);
};
// Writes a continuation record as another computer would, over what the gate's record holds.
async function writeRecord(root, id, change) {
  const file = continuationFile(root, id);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify({ ...continuationRecord(root, id), ...change }, null, 2)}\n`);
}

test("clauses 15, 16: the person's own answer from a phone wakes the cloud session from the computer it was sent to, once", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const here = await listedHere(s);
  const phone = await phoneOf(t);
  assert.equal(goesToField(await phone.action(s.root, target(id), "gate.answer")).preset, goesTo("wake", here), "the phone presets the wake to this computer");
  const answered = await phone.answer(s.root, target(id), { choice: "drop" });
  assert.deepEqual([answered.continuation.state, answered.continuation.reason], ["pending", waiting(MACHINE, "wake")]);
  const [wake] = await settled(async () => { await attention(review); return s.wakes(); }, (list) => list.length === 1);
  assert.deepEqual(wake.argv, ["-p", pointer(id), "--cloud", CLOUD_ENV.CLAUDE_CODE_REMOTE_SESSION_ID]);
  const record = await settled(() => continuationRecord(s.root, id), (value) => value?.state === "delivered");
  assert.deepEqual([record.kind, record.machine.id, record.target.machine.id, record.answeredBy.machine.id], ["wake", here, here, phone.machine()]);
  await attention(review);
  await pause(500, "a continued answer must not be continued again, which no event signals");
  assert.equal(s.wakes().length, 1, "exactly one wake was sent");
  assert.equal(await groupOf(review, id), "answered");
});

test("clause 15: the person's own answer sent to this computer's new session starts it here", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: null });
  const here = await listedHere(s);
  const laptop = await otherComputer(t, { env: noHosts() });
  const answered = await laptop.answer(s.root, target(id), { choice: "drop", goesTo: goesTo("new-session", here) });
  assert.equal(answered.continuation.state, "pending");
  const [run] = await settled(async () => { await attention(review); return s.runs("claude"); }, (runs) => runs.length === 1);
  const prompt = await settled(() => s.inputs(run.pid).find((message) => message.type === "user"), Boolean);
  assert.equal(prompt.message.content, `/prism:orchestrate ${INITIATIVE} answered-gate ${id}`);
  assert.deepEqual((await settled(() => continuationRecord(s.root, id), (value) => value?.state === "started")).kind, "new-session");
});

test("clauses 15, 16: an answer whose target names another computer is never continued here", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const studio = await writeComputer(s.root, { host: "studio" });
  const phone = await phoneOf(t);
  await phone.answer(s.root, target(id), { choice: "drop", goesTo: goesTo("new-session", studio) });
  await attention(review);
  await pause(800, "an answer sent to another computer must start nothing here, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
  const shown = (await card(review, id)).continuation;
  assert.deepEqual([shown.state, shown.reason, shown.target], ["pending", waiting("studio", "new-session"), { kind: "new-session", machine: "studio", thisMachine: false }]);
  assert.equal(await groupOf(review, id), "answered", "an answer that waits for another computer does not need the person");
});

test("clause 15: a target that no longer applies here fails with its reason, and no other way starts in its place", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const here = await listedHere(s);
  const phone = await phoneOf(t);
  await phone.answer(s.root, target(id), { choice: "drop", goesTo: goesTo("wake", here) });
  // This computer's Claude Code signs out before it looks at the records, so the wake no longer applies here.
  await claudeConfig(path.dirname(s.app), null);
  const record = await settled(async () => { await attention(review); return continuationRecord(s.root, id); }, (value) => value?.state === "failed");
  assert.deepEqual([record.kind, record.reason], ["wake", NO_LOCAL_ACCOUNT]);
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
  assert.equal(await groupOf(review, id), "needsYou");
});

test("clause 16: a live claim of another computer keeps this computer from continuing, and a lapsed one does not", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const here = await listedHere(s);
  const phone = await phoneOf(t);
  await phone.answer(s.root, target(id), { choice: "drop", goesTo: goesTo("wake", here) });
  const claim = (at) => writeRecord(s.root, id, { state: "claimed", at, machine: { id: "machine-0123456789abcdef", host: "studio" }, nonce: "0123456789abcdef0123456789abcdef" });
  await claim(new Date().toISOString());
  await attention(review);
  await pause(800, "a claimed answer must start nothing here, which no event signals");
  assert.deepEqual(s.wakes(), []);
  assert.equal((await continueAction(review, id)).reason, "studio is continuing the work.");
  await claim(new Date(Date.now() - 11 * 60 * 1000).toISOString());
  await settled(async () => { await attention(review); return s.wakes(); }, (list) => list.length === 1);
});

test("clauses 4, 15: a record that a teammate's computer sent here starts nothing", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const here = await listedHere(s);
  const teammate = await otherComputer(t, { account: TEAMMATE_ACCOUNT });
  const answered = await teammate.answer(s.root, target(id), { choice: "drop" });
  assert.deepEqual([answered.continuation.state, answered.continuation.reason], ["pending", TEAMMATE_NOTE], "the gate is not the teammate's, so the teammate's computer only records the answer");
  // A record forged to name this computer as its target still names the teammate as the one who sent it.
  const by = { account: TEAMMATE_ACCOUNT, machine: { id: teammate.machine(), host: "grace-laptop" } };
  await writeRecord(s.root, id, { kind: "wake", target: { kind: "wake", machine: { id: here, host: MACHINE } }, answeredBy: by, sentBy: by });
  await attention(review);
  await pause(800, "a teammate's answer must start nothing, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
  assert.deepEqual([continuationRecord(s.root, id).state, continuationRecord(s.root, id).target.machine.id], ["pending", here], "a record that another computer sent, whose way applies here, stays as it is");
});

test("clauses 4, 15: a record that a teammate's computer sent here fails with its reason when its target's way does not apply here, and starts nothing", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const here = await listedHere(s);
  const teammate = await otherComputer(t, { account: TEAMMATE_ACCOUNT });
  await teammate.answer(s.root, target(id), { choice: "drop" });
  const by = { account: TEAMMATE_ACCOUNT, machine: { id: teammate.machine(), host: "grace-laptop" } };
  // This computer's Claude Code signs out, so the wake that the record names no longer applies here.
  await claudeConfig(path.dirname(s.app), null);
  await writeRecord(s.root, id, { kind: "wake", target: { kind: "wake", machine: { id: here, host: MACHINE } }, answeredBy: by, sentBy: by });
  const record = await settled(async () => { await attention(review); return continuationRecord(s.root, id); }, (value) => value?.state === "failed");
  assert.deepEqual([record.kind, record.reason, record.target.machine.id], ["wake", NO_LOCAL_ACCOUNT, here]);
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
});

test("clauses 17, 18, 19: the person switches a waiting answer to this computer, and only this computer continues it", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const here = await listedHere(s);
  const studio = await writeComputer(s.root, { host: "studio" });
  const phone = await phoneOf(t);
  await phone.answer(s.root, target(id), { choice: "drop", goesTo: goesTo("new-session", studio) });
  const waits = await continueAction(review, id);
  assert.deepEqual([waits.available, waits.label, goesToField(waits).preset], [true, "Send", goesTo("new-session", studio)]);
  const switched = await phone.apply(s.root, target(id), "gate.continue", { goesTo: goesTo("wake", here) });
  assert.deepEqual([switched.continuation.state, switched.continuation.reason], ["pending", waiting(MACHINE, "wake")]);
  assert.deepEqual(continuationRecord(s.root, id).target, { kind: "wake", machine: { id: here, host: MACHINE } });
  await settled(async () => { await attention(review); return s.wakes(); }, (list) => list.length === 1);
  await attention(review);
  await pause(500, "a continued answer must not be continued again, which no event signals");
  assert.deepEqual([s.wakes().length, s.runs()], [1, []]);
});

test("clause 18: gate.continue here sends a failed answer to another computer, or continues it here with the kind it names", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const here = machineOf(s.app);
  const studio = await writeComputer(s.root, { host: "studio" });
  await s.setWake({ code: 1, stderr: "Error: not signed in" });
  const action = actionOf(await listing(review.base, target(id), review.headers), "gate.answer");
  await apply(review.base, { action: "gate.answer", target: target(id), input: { choice: "drop" }, revision: action.revision }, review.headers);
  const failed = await continueAction(review, id);
  assert.deepEqual([failed.label, goesToField(failed).preset], ["Try again", goesTo("wake", here)]);
  const sent = await continueTo(review, id, goesTo("new-session", studio));
  assert.equal(sent.status, 200, sent.text);
  assert.deepEqual([sent.json.continuation.state, sent.json.continuation.reason], ["pending", waiting("studio", "new-session")]);
  const record = continuationRecord(s.root, id);
  assert.deepEqual([record.target.machine.id, record.sentBy.machine.id], [studio, here]);
  assert.deepEqual(s.runs(), []);
  const started = await continueTo(review, id, goesTo("new-session", here));
  assert.deepEqual([started.json.continuation.kind, started.json.continuation.state], ["new-session", "started"]);
  await settled(() => s.runs("claude"), (runs) => runs.length === 1);
});

test("clause 20: a teammate's answer to the person's gate waits in Needs you for one Continue, and starts nothing by itself", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: LOCAL_ENV });
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  const teammate = await otherComputer(t, { account: TEAMMATE_ACCOUNT });
  await teammate.answer(s.root, target(id), { choice: "drop" });
  await attention(review);
  await pause(800, "a teammate's answer must start nothing, which no event signals");
  assert.deepEqual([s.runs(), s.wakes()], [[], []]);
  assert.equal(await groupOf(review, id), "needsYou");
  const shown = (await card(review, id)).continuation;
  assert.deepEqual([shown.teammate, typeof shown.by.name], [true, "string"]);
  const action = await continueAction(review, id);
  assert.deepEqual([action.available, action.label, goesToField(action).preset], [true, "Continue", goesTo("resume", machineOf(s.app))]);
  const resumed = await continueTo(review, id);
  assert.deepEqual([resumed.json.continuation.kind, resumed.json.continuation.state], ["resume", "started"]);
});

test("clause 20: a teammate's answer to a teammate's gate lists in Answered and offers no Continue here", { skip: posixOnly }, async (t) => {
  const elsewhere = await folderOf(t, "prism-asking-computer-");
  const s = await askerFixture(t, { dialog: { code: 1 } });
  Object.assign(s.env, { CLAUDE_CONFIG_DIR: await claudeConfig(path.dirname(s.app), ACCOUNT) });
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { ...LOCAL_ENV, CLAUDE_CONFIG_DIR: await claudeConfig(elsewhere, TEAMMATE_ACCOUNT) }, app: elsewhere });
  const id = await askGate(server);
  const review = await s.page();
  // The answering computer is signed in to neither the person's nor the asking teammate's account, so the gate is not its own and its answer is a teammate's everywhere.
  const teammate = await otherComputer(t, { account: OTHER_TEAMMATE_ACCOUNT });
  assert.equal(goesToField(await teammate.action(s.root, target(id), "gate.answer")), undefined);
  await teammate.answer(s.root, target(id), { choice: "drop" });
  await attention(review);
  await pause(500, "a teammate's answer must start nothing, which no event signals");
  assert.deepEqual(s.runs(), []);
  assert.equal(await groupOf(review, id), "answered");
  const action = await continueAction(review, id);
  assert.deepEqual([action.available, action.reason], [false, TEAMMATE_CONTINUE]);
});

test("clause 21: an answer recorded without a target is never continued by itself, and Continue still continues it", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const { answerUserGate } = await import("../../dist/server/workflow/state.mjs");
  await answerUserGate({ projectRoot: s.root, initiative: INITIATIVE, id, choice: "drop" });
  await settled(async () => (await card(review, id))?.answer?.choice, "drop");
  await pause(500, "an answer without a record must start nothing, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
  assert.equal(goesToField(await continueAction(review, id)).preset, goesTo("wake", machineOf(s.app)));
  const pressed = await continueTo(review, id);
  assert.deepEqual([pressed.json.continuation.kind, pressed.json.continuation.state], ["wake", "delivered"]);
});

test("clause 21: a record that an earlier release left pending on another computer names no target and is never continued here", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const { answerUserGate } = await import("../../dist/server/workflow/state.mjs");
  await answerUserGate({ projectRoot: s.root, initiative: INITIATIVE, id, choice: "drop" });
  const file = continuationFile(s.root, id);
  await mkdir(path.dirname(file), { recursive: true });
  const earlier = { schemaVersion: 1, gate: target(id), answer: "0123456789abcdef0123456789abcdef", state: "pending", kind: null, reason: "Waiting for one of your computers to wake the cloud session that asked.", at: new Date().toISOString(), machine: { id: "machine-fedcba9876543210", host: "phone" }, nonce: "fedcba9876543210fedcba9876543210" };
  await writeFile(file, `${JSON.stringify(earlier, null, 2)}\n`);
  await attention(review);
  await pause(500, "an earlier release's record must start nothing, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
  assert.equal((await card(review, id)).continuation.target, null);
});
