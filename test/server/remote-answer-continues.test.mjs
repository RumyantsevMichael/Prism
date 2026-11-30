import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CLAUDE_SESSION, CLOUD_ENV, CLOUD_SESSION, INITIATIVE, IN_CLOUD, MACHINE, askedGate, card, continueAction, continueNow, continuationRecord, groupOf, pointer, posixOnly, target } from "./fixtures/answer-continues.mjs";
import { otherComputer } from "./fixtures/other-computer.mjs";
import { controlledPath } from "./fixtures/launched-sessions.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §25, §29, §30, §31.
// Contract: docs/plans/answer-continues-work/slice.md clauses 16 to 21.
// The person's own answer from a computer that could not continue the work is continued by exactly one other computer of theirs,
// the next time its review app looks at the records; a teammate's answer starts nothing by itself, and on the asker's computer
// the person continues it with one press.

const TEAMMATE = "grace@example.invalid";
// A computer with no host of its own: this PATH without the stub hosts, keeping Git.
const noHosts = () => ({ PATH: controlledPath(path.join(os.tmpdir(), "prism-no-hosts"), process.env.PATH) });
// Reading Attention is one of the times this computer's review app looks for answers to continue.
const attention = (review) => card(review, "any-gate");

test("clauses 16, 17, 18: the person's own answer from a cloud review app is continued by a wake from this computer", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const phone = await otherComputer(t, { env: IN_CLOUD });
  const answered = await phone.answer(s.root, target(id), { choice: "drop" });
  assert.equal(answered.continuation.state, "pending");
  const [wake] = await settled(async () => { await attention(review); return s.wakes(); }, (list) => list.length === 1);
  assert.deepEqual(wake.argv, ["-p", pointer(id), "--cloud", CLOUD_SESSION]);
  const record = await settled(() => continuationRecord(s.root, id), (value) => value?.state === "delivered");
  assert.deepEqual([record.kind, record.machine.host], ["wake", MACHINE]);
  const phoneMachine = JSON.parse(readFileSync(path.join(phone.app, "machine.json"), "utf8")).id;
  assert.match(phoneMachine, /^machine-[0-9a-f]{16}$/);
  assert.notEqual(record.machine.id, phoneMachine, "this computer continued it, not the phone");
  await attention(review);
  await pause(500, "a continued answer must not be continued again, which no event signals");
  assert.equal(s.wakes().length, 1, "exactly one wake was sent");
  assert.equal(await groupOf(review, id), "answered");
});

test("clauses 17, 18: the person's own answer from another computer resumes the asker on the computer where it ran", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t);
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  const laptop = await otherComputer(t);
  const answered = await laptop.answer(s.root, target(id), { choice: "drop" });
  assert.deepEqual([answered.continuation.state, answered.continuation.reason], ["pending", `Waiting for ${MACHINE} to resume the session that asked.`]);
  const [run] = await settled(async () => { await attention(review); return s.runs("claude"); }, (runs) => runs.length === 1);
  assert.equal(run.argv[run.argv.indexOf("--resume") + 1], CLAUDE_SESSION);
  assert.deepEqual(s.dialogs(), []);
});

test("clauses 17, 18: the person's own answer that the answering computer could not continue starts a new session here", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: null });
  const bare = await otherComputer(t, { env: noHosts() });
  const answered = await bare.answer(s.root, target(id), { choice: "drop" });
  assert.equal(answered.continuation.state, "none");
  const [run] = await settled(async () => { await attention(review); return s.runs("claude"); }, (runs) => runs.length === 1);
  const prompt = await settled(() => s.inputs(run.pid).find((message) => message.type === "user"), Boolean);
  assert.equal(prompt.message.content, `/prism:orchestrate ${INITIATIVE} answered-gate ${id}`);
  assert.equal((await settled(() => continuationRecord(s.root, id), (value) => value?.state === "started")).kind, "new-session");
});

test("clause 17: an answer that another computer already continued starts nothing more here", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const laptop = await otherComputer(t);
  const answered = await laptop.answer(s.root, target(id), { choice: "drop" });
  assert.equal(answered.continuation.state, "delivered", "the other computer woke the cloud session itself");
  assert.equal(s.wakes().length, 1);
  await attention(review);
  await pause(800, "an answer already continued must start nothing here, which no event signals");
  assert.equal(s.wakes().length, 1);
  assert.deepEqual(s.runs(), []);
});

test("clause 19: a live claim of another computer keeps this computer from continuing, and a lapsed one does not", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const phone = await otherComputer(t, { env: IN_CLOUD });
  const answered = await phone.answer(s.root, target(id), { choice: "drop" });
  const pending = continuationRecord(s.root, id);
  const file = path.join(s.root, ".prism", "initiatives", INITIATIVE, "continuations", `${id}.json`);
  const claim = (at) => writeFile(file, `${JSON.stringify({ ...pending, state: "claimed", kind: "wake", reason: null, at, machine: { id: "machine-0123456789abcdef", host: "studio" }, nonce: "0123456789abcdef0123456789abcdef" }, null, 2)}\n`);
  await mkdir(path.dirname(file), { recursive: true });
  await claim(new Date().toISOString());
  await attention(review);
  await pause(800, "a claimed answer must start nothing here, which no event signals");
  assert.deepEqual(s.wakes(), []);
  const action = await continueAction(review, id);
  assert.deepEqual([action.available, action.reason], [false, "studio is continuing the work."]);
  await claim(new Date(Date.now() - 11 * 60 * 1000).toISOString());
  await settled(async () => { await attention(review); return s.wakes(); }, (list) => list.length === 1);
  assert.equal(answered.applied.action, "gate.answer");
});

test("clause 20: an answer that an earlier release recorded without a continuation record is never continued by itself", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const { answerUserGate } = await import("../../dist/server/workflow/state.mjs");
  await answerUserGate({ projectRoot: s.root, initiative: INITIATIVE, id, choice: "drop" });
  await settled(async () => (await card(review, id))?.answer?.choice, "drop");
  await pause(800, "an answer without a record must start nothing, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
  assert.equal((await continueAction(review, id)).available, true, "the person can still continue it with one press");
});

test("clauses 16, 21: a teammate's answer starts nothing here, and on the asker's computer the person continues it with one press", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t);
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  const teammate = await otherComputer(t, { email: TEAMMATE });
  const answered = await teammate.answer(s.root, target(id), { choice: "drop" });
  assert.equal(answered.continuation.state, "pending");
  await attention(review);
  await pause(800, "a teammate's answer must start nothing, which no event signals");
  assert.deepEqual([s.runs(), s.wakes()], [[], []]);
  assert.equal(await groupOf(review, id), "needsYou");
  const shown = (await card(review, id)).continuation;
  assert.deepEqual([shown.state, shown.by.name, shown.teammate], ["pending", "Ada Reviewer", true]);
  const action = await continueAction(review, id);
  assert.deepEqual([action.available, action.label], [true, "Continue"]);
  const resumed = await continueNow(review, id);
  assert.deepEqual([resumed.json.continuation.kind, resumed.json.continuation.state], ["resume", "started"]);
});

test("clauses 16, 21: a teammate's answer to a cloud session's gate offers its wake here, and starts nothing by itself", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const teammate = await otherComputer(t, { email: TEAMMATE, env: IN_CLOUD });
  assert.equal((await teammate.answer(s.root, target(id), { choice: "drop" })).continuation.state, "pending");
  await attention(review);
  await pause(800, "a teammate's answer must start nothing, which no event signals");
  assert.deepEqual(s.wakes(), []);
  assert.equal(await groupOf(review, id), "needsYou");
  assert.equal((await continueNow(review, id)).json.continuation.kind, "wake");
  assert.equal(s.wakes().length, 1);
});

test("clause 21: a teammate's answer to a gate whose asker is unknown lists no action that continues it by itself", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: null });
  const teammate = await otherComputer(t, { email: TEAMMATE, env: noHosts() });
  assert.equal((await teammate.answer(s.root, target(id), { choice: "drop" })).continuation.state, "none");
  await attention(review);
  await pause(800, "a teammate's answer must start nothing, which no event signals");
  assert.deepEqual(s.runs(), []);
  assert.equal(await groupOf(review, id), "answered");
});
