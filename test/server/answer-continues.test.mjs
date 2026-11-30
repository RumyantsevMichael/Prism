import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";
import { ACCOUNT, CLAUDE_SESSION, CLOUD_ENV, CLOUD_SESSION, CONTINUE_EFFECT, DEFER_OTHER_ACCOUNT, DEFER_WAKE, OTHER_ACCOUNT, INITIATIVE, IN_CLOUD, MACHINE, answerNow, askedGate, card, continueAction, continueNow, continuationRecord, deferResume, groupOf, pointer, posixOnly, target } from "./fixtures/answer-continues.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §24, §25, §26, §27, §28, §32, §33.
// Contract: docs/plans/answer-continues-work/slice.md clauses 1 to 14 and 22.
// One press answers a gate and continues its work on this computer, a wake before a resume before a new session, with no
// confirmation outside the page; the card then moves to Answered with what continued it, or stays with why and Try again.

const resumeText = (id) => `Prism: the person answered your question ${id} of the initiative ${INITIATIVE} in the review app. Read the answer from Prism's records and continue.`;

test("clauses 1, 2, 5, 8: answering a cloud session's gate wakes it with the pointer alone and starts no session", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  const { continuation } = answered.json;
  assert.deepEqual([continuation.kind, continuation.state, continuation.reason, continuation.machine, typeof continuation.at], ["wake", "delivered", null, MACHINE, "string"]);
  const [wake] = await settled(() => s.wakes(), (list) => list.length === 1);
  assert.deepEqual(wake.argv, ["-p", pointer(id), "--cloud", CLOUD_SESSION]);
  assert.equal(wake.cwd, s.root);
  assert.deepEqual(s.runs(), [], "a wake comes before a new session, so none starts");
});

test("clauses 1, 2, 6, 8: answering a gate of a Claude Code session of this computer that is not running resumes it under its id", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t);
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state], ["resume", "started"]);
  const [run] = await settled(() => s.runs("claude"), (runs) => runs.length === 1);
  assert.equal(run.cwd, s.root);
  assert.equal(run.argv[run.argv.indexOf("--resume") + 1], CLAUDE_SESSION);
  const message = await settled(() => s.inputs(run.pid).find((item) => item.type === "user"), Boolean);
  assert.equal(message.message.content, resumeText(id));
  const launches = (await (await fetch(`${review.base}/api/launches`)).json()).launches;
  assert.ok(launches.some((item) => item.id === answered.json.continuation.launch && item.initiative === INITIATIVE), "the resumed asker is a launched session of the initiative");
});

test("clauses 1, 2, 7, 8: answering a gate whose asker is unknown starts a new orchestration session that names the gate", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: null });
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state], ["new-session", "started"]);
  const [run] = await settled(() => s.runs("claude"), (runs) => runs.length === 1);
  const prompt = await settled(() => s.inputs(run.pid).find((message) => message.type === "user"), Boolean);
  assert.equal(prompt.message.content, `/prism:orchestrate ${INITIATIVE} answered-gate ${id}`);
  const launches = (await (await fetch(`${review.base}/api/launches`)).json()).launches;
  assert.deepEqual(launches.map((item) => [item.id, item.initiative]), [[answered.json.continuation.launch, INITIATIVE]]);
});

test("clause 4: no continuation of an answer asks outside the page, while Launch still does", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: null });
  // The session the answer starts holds its turn, so it still runs when the test lists Launch.
  await s.setPlans({ claude: [{ hold: "forever" }] });
  assert.equal((await answerNow(review, id)).status, 200);
  await settled(() => s.runs("claude"), (runs) => runs.length === 1);
  assert.deepEqual(s.dialogs(), [], "the declining dialog stub was never shown");
  const { actionOf, apply, listing } = await import("./fixtures/gate-askers.mjs");
  const launch = actionOf(await listing(review.base, `initiative:${INITIATIVE}`, review.headers), "launch.run");
  const refused = await apply(review.base, { action: "launch.run", target: `initiative:${INITIATIVE}`, input: {}, revision: launch.revision }, review.headers);
  assert.equal(launch.available, false, "the session the answer started holds the one-session rule");
  assert.notEqual(refused.status, 200);
});

test("clause 1: an answer that a waiting session receives, or that an open asker reads, continues nothing", { skip: posixOnly }, async (t) => {
  const { s, server, id, review } = await askedGate(t);
  const wait = server.start("wait_for_user_gate", { initiative: INITIATIVE, gateId: id, maxWaitMinutes: 5 });
  await settled(async () => (await card(review, id))?.asker?.state, "waiting");
  const held = await answerNow(review, id);
  assert.equal(held.status, 200, held.text);
  assert.equal(held.json.continuation, null);
  await wait.done;
  const second = await askedGate(t);
  await second.s.setAgentsOpen([CLAUDE_SESSION]);
  await settled(async () => (await card(second.review, second.id))?.asker?.state, "open");
  const open = await answerNow(second.review, second.id);
  assert.equal(open.json.continuation, null);
  await pause(500, "an answer that its asker reads must start nothing, which no event signals");
  assert.deepEqual([s.runs(), s.wakes(), second.s.runs(), second.s.wakes()], [[], [], [], []]);
  assert.equal(continuationRecord(second.s.root, second.id), null);
});

test("clauses 3, 8: answering a cloud session's gate from a review app in a cloud session leaves the wake to another computer", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV, pageEnv: IN_CLOUD });
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], [null, "pending", DEFER_WAKE]);
  await pause(500, "a deferred answer must start nothing here, which no event signals");
  assert.deepEqual([s.runs(), s.wakes()], [[], []], "no new session starts in place of the wake");
});

// The shared asker record of an initiative's gate in a project without a store, which every computer that shares the records reads.
const askerRecord = (root, id) => JSON.parse(readFileSync(path.join(root, ".prism", "initiatives", INITIATIVE, "askers", `${id}.json`), "utf8"));

test("clauses 2, 3, 22: an asker record of another Claude account spawns no claude --cloud, also when the person presses Continue", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: { ...CLOUD_ENV, CLAUDE_CODE_ACCOUNT_UUID: OTHER_ACCOUNT } });
  assert.deepEqual(askerRecord(s.root, id).cloud, { kind: "claude-code-web", id: CLOUD_SESSION, account: OTHER_ACCOUNT });
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], [null, "pending", DEFER_OTHER_ACCOUNT]);
  const shown = (await card(review, id)).continuation;
  assert.deepEqual([shown.state, shown.reason], ["pending", DEFER_OTHER_ACCOUNT]);
  await pause(500, "an answer whose wake this computer must not send must start nothing here, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []], "no wake of another account's cloud session, and no new session in its place");
  // Continue runs without the deferral, so it may start a new session here, but it never wakes the other account's session.
  const pressed = await continueNow(review, id);
  assert.equal(pressed.status, 200, pressed.text);
  assert.notEqual(pressed.json.continuation.kind, "wake");
  await pause(500, "a wake that must not be sent leaves no event to wait for");
  assert.deepEqual(s.wakes(), []);
});

test("clauses 2, 9, 22: a cloud asker record that names no Claude account is woken from no computer, so a new session continues it", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: { ...CLOUD_ENV, CLAUDE_CODE_ACCOUNT_UUID: "" } });
  assert.deepEqual(askerRecord(s.root, id).cloud, { kind: "claude-code-web", id: CLOUD_SESSION, account: null });
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state], ["new-session", "started"]);
  await settled(() => s.runs("claude"), (runs) => runs.length === 1);
  assert.deepEqual(s.wakes(), []);
});

test("clauses 2, 3: a computer whose Claude Code is signed in to no account sends no wake and leaves it to another computer", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV, account: null });
  assert.equal(askerRecord(s.root, id).cloud.account, ACCOUNT);
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], [null, "pending", DEFER_WAKE]);
  await pause(500, "a deferred answer must start nothing here, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
});

test("clause 3: answering a gate of a session that ran on another computer leaves its resume to that computer", { skip: posixOnly }, async (t) => {
  const elsewhere = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-other-machine-")));
  const { askerFixture, askerServer, askGate, CLAUDE_CLIENT } = await import("./fixtures/answer-continues.mjs");
  const s = await askerFixture(t, { dialog: { code: 1 } });
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION }, app: elsewhere });
  const id = await askGate(server);
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker, Boolean);
  const answered = await answerNow(review, id);
  assert.deepEqual([answered.json.continuation.state, answered.json.continuation.reason], ["pending", deferResume(MACHINE)]);
  await pause(500, "a deferred answer must start nothing here, which no event signals");
  assert.deepEqual(s.runs(), []);
});

test("clauses 8, 9: an answer that nothing can continue is recorded and says why", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: null, initiative: "drafts" });
  const answered = await answerNow(review, id, "drop", "drafts");
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], [null, "none", "The roadmap does not list this initiative, so a new session has nothing to resume from."]);
  assert.equal((await card(review, id)).answer.choice, "drop", "the answer is recorded");
  const shown = (await card(review, id)).continuation;
  assert.deepEqual([shown.state, shown.reason], ["none", "The roadmap does not list this initiative, so a new session has nothing to resume from."]);
  assert.deepEqual([s.runs(), s.wakes()], [[], []]);
});

test("clauses 8, 11: a wake that is not delivered keeps the card in Needs you with the harness's reason", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  await s.setWake({ code: 1, stderr: "Error: session belongs to another account" });
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, "the answer stands although its wake failed");
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], ["wake", "failed", "Error: session belongs to another account"]);
  assert.equal(await groupOf(review, id), "needsYou");
  const shown = (await card(review, id)).continuation;
  assert.deepEqual([shown.kind, shown.state, shown.reason, shown.machine, shown.thisMachine], ["wake", "failed", "Error: session belongs to another account", MACHINE, true]);
});

test("clauses 11, 13: Try again continues a failed wake with one press and moves the card to Answered", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  await s.setWake({ code: 1, stderr: "Error: not signed in" });
  assert.equal((await answerNow(review, id)).status, 200);
  const action = await continueAction(review, id);
  assert.deepEqual([action.available, action.label, action.group, action.effect, action.fields], [true, "Try again", "Question", CONTINUE_EFFECT, []]);
  await s.setWake({ code: 0 });
  const retried = await continueNow(review, id);
  assert.equal(retried.status, 200, retried.text);
  assert.deepEqual([retried.json.continuation.kind, retried.json.continuation.state], ["wake", "delivered"]);
  assert.equal((await settled(() => s.wakes(), (list) => list.length === 2)).length, 2);
  assert.deepEqual(s.dialogs(), []);
  assert.equal(await settled(() => groupOf(review, id), "answered"), "answered");
});

test("clauses 11, 13: a continued gate lists under Answered with what continued it, and Continue says it already continued", { skip: posixOnly }, async (t) => {
  const { id, review } = await askedGate(t, { env: CLOUD_ENV });
  assert.equal((await answerNow(review, id)).status, 200);
  assert.equal(await groupOf(review, id), "answered");
  const shown = (await card(review, id)).continuation;
  assert.deepEqual([shown.kind, shown.state, shown.reason, shown.machine, typeof shown.at], ["wake", "delivered", null, MACHINE, "string"]);
  const action = await continueAction(review, id);
  assert.deepEqual([action.available, action.label, action.reason], [false, "Continue", `The work already continued on ${MACHINE}.`]);
});

test("clause 13: Continue is unavailable before an answer, and names why nothing continues from this computer", { skip: posixOnly }, async (t) => {
  const { id, review } = await askedGate(t, { env: null, initiative: "drafts" });
  assert.equal((await continueAction(review, id, "drafts")).reason, "Answer the question first.");
  assert.equal((await answerNow(review, id, "drop", "drafts")).status, 200);
  const action = await continueAction(review, id, "drafts");
  assert.deepEqual([action.available, action.reason], [false, "Nothing continues the work from this computer: The roadmap does not list this initiative, so a new session has nothing to resume from."]);
});

test("clause 13: Continue here starts the continuation that the answer left to another computer", { skip: posixOnly }, async (t) => {
  const elsewhere = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-other-machine-")));
  const { askerFixture, askerServer, askGate, CLAUDE_CLIENT } = await import("./fixtures/answer-continues.mjs");
  const s = await askerFixture(t, { dialog: { code: 1 } });
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION }, app: elsewhere });
  const id = await askGate(server);
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker, Boolean);
  assert.equal((await answerNow(review, id)).json.continuation.state, "pending");
  const action = await continueAction(review, id);
  assert.deepEqual([action.available, action.label], [true, "Continue"]);
  const started = await continueNow(review, id);
  assert.deepEqual([started.json.continuation.kind, started.json.continuation.state], ["new-session", "started"]);
  await settled(() => s.runs("claude"), (runs) => runs.length === 1);
});

test("clause 10: the shared continuation record names the machine and state and no session id, answer, or launch", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t);
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  const answered = await answerNow(review, id);
  const record = continuationRecord(s.root, id);
  assert.deepEqual([record.schemaVersion, record.gate, record.state, record.kind, record.reason, record.machine.host], [1, target(id), "started", "resume", null, MACHINE]);
  assert.match(record.machine.id, /^machine-[0-9a-f]{16}$/);
  assert.equal(record.answer, answered.json.applied.id, "the record names the answer's history entry");
  const text = JSON.stringify(record);
  for (const leaked of [CLAUDE_SESSION, answered.json.continuation.launch, "drop"]) assert.ok(!text.includes(leaked), `the record holds no ${leaked}`);
});

test("clause 14: each continuation of an initiative's gate adds a gate.continue history entry with no session id", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  assert.equal((await answerNow(review, id)).status, 200);
  const { readCoordinationState } = await import("../../dist/server/workflow/state.mjs");
  const history = (await readCoordinationState({ projectRoot: s.root, initiative: INITIATIVE })).state.history;
  const entry = history.find((item) => item.action === "gate.continue" && item.target === target(id));
  assert.ok(entry, "the continuation is in the initiative's history");
  assert.deepEqual([entry.after.continuation, entry.after.state], ["wake", "delivered"]);
  assert.ok(!JSON.stringify(entry).includes(CLAUDE_SESSION) && !JSON.stringify(entry).includes(CLOUD_SESSION));
});
