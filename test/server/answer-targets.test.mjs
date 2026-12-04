import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { ACCOUNT, CLAUDE_CLIENT, CLAUDE_SESSION, CLOUD_ENV, CLOUD_SESSION, IN_CLOUD, LOCAL_ENV, MACHINE, OTHER_ACCOUNT, actionOf, answerNow, apply, askGate, askedGate, askerFixture, askerServer, card, claudeConfig, continuationRecord, listing, posixOnly, target } from "./fixtures/answer-continues.mjs";
import { NO_WAKER, TEAMMATE_ACCOUNT, TEAMMATE_NOTE, askerRecord, computers, folderOf, goesTo, goesToField, machineOf, offline, waiting, writeComputer } from "./fixtures/answer-targets.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §29, §34 to §37, §39, §44, §46, §47.
// Contract: docs/plans/answer-continues-work/remote-answer-continues/slice.md clauses 1 to 14.
// The answer goes where its Goes to target names: preset to the first continuation that applies on any of the person's computers,
// continued here when the target names this computer, only recorded with its target when it names another, and only recorded for the
// person whose session asked when the gate is a teammate's.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fieldOf = async (review, id, action = "gate.answer") => goesToField(actionOf(await listing(review.base, target(id), review.headers), action));
const values = (field) => field.options.map((option) => option.value);
const optionOf = (field, value) => field.options.find((option) => option.value === value);
const answerTo = async (review, id, to, choice = "drop") => {
  const action = actionOf(await listing(review.base, target(id), review.headers), "gate.answer");
  return apply(review.base, { action: "gate.answer", target: target(id), input: to === undefined ? { choice } : { choice, goesTo: to }, revision: action.revision }, review.headers);
};
// A gate asked on another computer: a Prism server with its own review app folder, so its own machine id, signed in to account.
async function askedElsewhere(t, { account = ACCOUNT, env = LOCAL_ENV, pageEnv = {} } = {}) {
  const elsewhere = await folderOf(t, "prism-asking-computer-");
  const s = await askerFixture(t, { dialog: { code: 1 } });
  Object.assign(s.env, { CLAUDE_CONFIG_DIR: await claudeConfig(path.dirname(s.app), ACCOUNT) }, pageEnv);
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env: { ...env, CLAUDE_CONFIG_DIR: await claudeConfig(elsewhere, account) }, app: elsewhere });
  const id = await askGate(server);
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker, Boolean);
  return { s, id, review, elsewhere };
}

test("clause 5: this computer's review app says in the shared records that it can run sessions, with no path or session in it", { skip: posixOnly }, async (t) => {
  const { s } = await askedGate(t);
  const here = await settled(() => machineOf(s.app), Boolean);
  const record = await settled(() => computers(s.root)[here], Boolean);
  assert.deepEqual(Object.keys(record).sort(), ["account", "can", "machine", "schemaVersion", "seenAt"]);
  assert.deepEqual([record.schemaVersion, record.machine, record.account, record.can], [1, { id: here, host: MACHINE }, ACCOUNT, { wake: true, newSession: true }]);
  assert.ok(Date.now() - Date.parse(record.seenAt) < 2 * 60 * 1000, "said just now");
  const text = JSON.stringify(record);
  for (const leaked of [s.root, s.app, CLAUDE_SESSION]) assert.ok(!text.includes(leaked), `the record holds no ${leaked}`);
});

test("clause 5: a review app in a cloud session says nothing about running sessions", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { pageEnv: { ...IN_CLOUD, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT } });
  assert.ok(await fieldOf(review, id), "the cloud review app still lists where the answer goes");
  await pause(800, "a cloud review app must write no record, which no event signals");
  const here = machineOf(s.app);
  assert.equal(here === null ? undefined : computers(s.root)[here], undefined);
});

test("clause 2: the asker record names the asking computer's machine id and the asking session's Claude account", { skip: posixOnly }, async (t) => {
  const { s, id } = await askedElsewhere(t, { account: OTHER_ACCOUNT });
  const record = askerRecord(s.root, id);
  assert.match(record.machineId, /^machine-[0-9a-f]{16}$/);
  assert.notEqual(record.machineId, machineOf(s.app), "asked on the other computer");
  assert.equal(record.account, OTHER_ACCOUNT);
  const cloud = await askedGate(t, { env: CLOUD_ENV });
  const asked = askerRecord(cloud.s.root, cloud.id);
  assert.deepEqual([asked.account, asked.cloud.account], [ACCOUNT, ACCOUNT]);
  assert.match(asked.machineId, /^machine-[0-9a-f]{16}$/);
});

test("clauses 7, 8, 9: a cloud asker's answer lists where it can go, preset to a wake from this computer", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const studio = await writeComputer(s.root, { host: "studio", minutesAgo: 2 });
  const mini = await writeComputer(s.root, { host: "mini", minutesAgo: 30 });
  await writeComputer(s.root, { host: "grace-laptop", account: TEAMMATE_ACCOUNT });
  await writeComputer(s.root, { host: "api-key-box", account: null });
  const here = machineOf(s.app);
  const field = await fieldOf(review, id);
  assert.deepEqual([field.kind, field.label, field.required], ["choice", "Goes to", false]);
  assert.deepEqual(values(field), [goesTo("wake", here), goesTo("new-session", here), goesTo("new-session", studio), goesTo("new-session", mini)], "a teammate's computer and one without an account are not the person's");
  assert.equal(field.preset, goesTo("wake", here));
  const wake = optionOf(field, goesTo("wake", here));
  assert.deepEqual([wake.group, wake.kind, wake.reason, wake.display, wake.detail, wake.online], ["asker", "wake", null, "Claude Code · cloud", "Cloud session · wakes it now", true]);
  assert.match(wake.label, /^Claude Code( in .+)?$/);
  assert.deepEqual(wake.machine, { id: here, host: MACHINE, thisMachine: true });
  const local = optionOf(field, goesTo("new-session", here));
  assert.deepEqual([local.group, local.label, local.display, local.detail, local.reason], ["new-session", `On this computer · ${MACHINE}`, "New session · this computer", "Starts Claude Code with the initiative's models", null]);
  const online = optionOf(field, goesTo("new-session", studio));
  assert.deepEqual([online.label, online.display, online.detail, online.online, online.reason, online.machine.thisMachine], ["On studio", "New session · studio", "Online", true, null, false]);
  assert.equal(typeof online.seenAt, "string");
  const away = optionOf(field, goesTo("new-session", mini));
  assert.deepEqual([away.detail, away.online, away.reason], ["Offline", false, offline("mini")]);
});

test("clauses 7, 9, 13, 47: a cloud review app sends the wake through another computer of the person, or shows why it cannot", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV, pageEnv: { ...IN_CLOUD, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT } });
  const alone = await fieldOf(review, id);
  const none = alone.options.find((option) => option.kind === "wake");
  assert.deepEqual([none.reason, none.machine], [NO_WAKER, null]);
  assert.notEqual(alone.preset, none.value);
  const studio = await writeComputer(s.root, { host: "studio" });
  const field = await fieldOf(review, id);
  const wake = field.options.find((option) => option.kind === "wake");
  assert.deepEqual([wake.value, wake.reason, wake.detail, field.preset], [goesTo("wake", studio), null, "Cloud session · studio wakes it", goesTo("wake", studio)]);
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  const { kind, state, reason, machine, launch } = answered.json.continuation;
  assert.deepEqual([kind, state, reason, machine, launch], ["wake", "pending", waiting("studio", "wake"), MACHINE, null]);
  await pause(500, "an answer sent to another computer must start nothing here, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
  const record = continuationRecord(s.root, id);
  assert.deepEqual(record.target, { kind: "wake", machine: { id: studio, host: "studio" } });
  assert.deepEqual([record.answeredBy.account, record.sentBy.account, record.sentBy.machine.id], [ACCOUNT, ACCOUNT, machineOf(s.app)]);
});

test("clauses 10, 11, 12: an answer sent to this computer continues with exactly the target it names", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const here = machineOf(s.app);
  const answered = await answerTo(review, id, goesTo("new-session", here));
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state], ["new-session", "started"]);
  await settled(() => s.runs("claude"), (runs) => runs.length === 1);
  assert.deepEqual(s.wakes(), [], "the wake that the preset named is not sent beside it");
  const record = continuationRecord(s.root, id);
  assert.deepEqual(record.target, { kind: "new-session", machine: { id: here, host: MACHINE } });
  assert.deepEqual(record.answeredBy, { account: ACCOUNT, machine: { id: here, host: MACHINE } });
  assert.deepEqual(record.sentBy, record.answeredBy);
});

test("clauses 9, 11: without a target the answer goes to the preset, a wake from this computer", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  await writeComputer(s.root, { host: "studio" });
  const answered = await answerNow(review, id);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state], ["wake", "delivered"]);
  assert.equal(s.wakes().length, 1);
  assert.deepEqual(s.wakes()[0].argv.slice(-2), ["--cloud", CLOUD_SESSION]);
  assert.deepEqual(continuationRecord(s.root, id).target, { kind: "wake", machine: { id: machineOf(s.app), host: MACHINE } });
});

test("clause 10: a target that no option holds, or one that is unavailable, is refused before the answer is recorded", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const mini = await writeComputer(s.root, { host: "mini", minutesAgo: 11 });
  const unknown = await answerTo(review, id, "new-session@machine-0000000000000000");
  assert.deepEqual([unknown.status, unknown.json?.code], [400, "invalid_input"]);
  const away = await answerTo(review, id, goesTo("new-session", mini));
  assert.deepEqual([away.status, away.json?.code, away.json?.message], [409, "choice_not_offered", `Goes to: ${offline("mini")}`]);
  assert.equal((await card(review, id)).answer ?? null, null, "no answer was recorded");
  assert.equal(continuationRecord(s.root, id), null);
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
});

test("clauses 12, 13: an answer sent to another computer is recorded with its target and nothing of the answer, and starts nothing here", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t);
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  const studio = await writeComputer(s.root, { host: "studio" });
  assert.equal((await fieldOf(review, id)).preset, goesTo("resume", machineOf(s.app)), "the asker's own resume comes first");
  const answered = await answerTo(review, id, goesTo("new-session", studio));
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], ["new-session", "pending", waiting("studio", "new-session")]);
  await pause(500, "an answer sent to another computer must start nothing here, which no event signals");
  assert.deepEqual(s.runs(), []);
  const record = continuationRecord(s.root, id);
  assert.deepEqual([record.state, record.kind, record.target], ["pending", "new-session", { kind: "new-session", machine: { id: studio, host: "studio" } }]);
  const text = JSON.stringify(record);
  for (const leaked of [CLAUDE_SESSION, "drop", s.root]) assert.ok(!text.includes(leaked), `the record holds no ${leaked}`);
});

test("clauses 7, 37: the asker's resume on another computer is offered while that computer is online, and not once it is offline", { skip: posixOnly }, async (t) => {
  const { s, id, review, elsewhere } = await askedElsewhere(t);
  const laptop = askerRecord(s.root, id).machineId;
  assert.equal(laptop, machineOf(elsewhere));
  await writeComputer(s.root, { id: laptop, host: "laptop" });
  const field = await fieldOf(review, id);
  const resume = optionOf(field, goesTo("resume", laptop));
  assert.deepEqual([resume.group, resume.reason, resume.display, resume.detail, field.preset], ["asker", null, "Claude Code · laptop", "Resumes it on laptop", goesTo("resume", laptop)]);
  await writeComputer(s.root, { id: laptop, host: "laptop", minutesAgo: 11 });
  const later = await fieldOf(review, id);
  assert.equal(optionOf(later, goesTo("resume", laptop)).reason, offline("laptop"));
  assert.equal(later.preset, goesTo("new-session", machineOf(s.app)), "a new session here comes next");
});

test("clauses 13, 37: the asker's resume waits for its computer once the answer is sent there", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedElsewhere(t);
  const laptop = askerRecord(s.root, id).machineId;
  await writeComputer(s.root, { id: laptop, host: "laptop" });
  const answered = await answerNow(review, id);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], ["resume", "pending", waiting("laptop", "resume")]);
  await pause(500, "an answer sent to another computer must start nothing here, which no event signals");
  assert.deepEqual(s.runs(), []);
});

test("clauses 3, 14, 46: a teammate's gate offers no target, and its answer is only recorded for the person whose session asked", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedElsewhere(t, { account: TEAMMATE_ACCOUNT });
  const listed = actionOf(await listing(review.base, target(id), review.headers), "gate.answer");
  assert.equal(goesToField(listed), undefined);
  assert.deepEqual((await card(review, id)).deliver, { own: false, note: TEAMMATE_NOTE });
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], [null, "pending", TEAMMATE_NOTE]);
  await pause(500, "a teammate's gate must start nothing here, which no event signals");
  assert.deepEqual([s.runs(), s.wakes()], [[], []]);
  assert.equal(continuationRecord(s.root, id).target, null);
});

test("clauses 3, 14: a cloud session of another Claude account asked a teammate's gate, so nothing wakes it from here", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedElsewhere(t, { account: OTHER_ACCOUNT, env: { ...CLOUD_ENV, CLAUDE_CODE_ACCOUNT_UUID: OTHER_ACCOUNT } });
  assert.equal(goesToField(actionOf(await listing(review.base, target(id), review.headers), "gate.answer")), undefined);
  const answered = await answerNow(review, id);
  assert.deepEqual([answered.json.continuation.state, answered.json.continuation.reason], ["pending", TEAMMATE_NOTE]);
  await pause(500, "a wake that must not be sent leaves no event to wait for");
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
});

test("clauses 1, 3: the person's own gate stays theirs whatever Git email the checkout records", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t);
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  execFileSync("git", ["config", "user.email", "grace@example.invalid"], { cwd: s.root });
  assert.deepEqual((await card(review, id)).deliver, { own: true, note: null });
  const field = await fieldOf(review, id);
  assert.equal(field.preset, goesTo("resume", machineOf(s.app)));
  const answered = await answerNow(review, id);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state], ["resume", "started"]);
});

test("clauses 1, 3: a gate whose asker is unknown counts as the person's own, preset to a new session here", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: null });
  const field = await fieldOf(review, id);
  assert.equal(field.preset, goesTo("new-session", machineOf(s.app)));
  assert.equal(field.options.some((option) => option.group === "asker"), false, "an unknown asker has nothing to wake or resume");
  assert.deepEqual((await card(review, id)).deliver, { own: true, note: null });
});

test("clause 1: a cloud review app takes its Claude account from its session", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV, pageEnv: { ...IN_CLOUD, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT.toUpperCase() } });
  await writeComputer(s.root, { host: "studio" });
  assert.equal((await fieldOf(review, id)).preset.startsWith("wake@machine-"), true, "the cloud review app counts the gate as its person's own");
  const answered = await answerNow(review, id);
  assert.match(continuationRecord(s.root, id).answeredBy.account, UUID);
  assert.equal(continuationRecord(s.root, id).answeredBy.account, ACCOUNT);
  assert.equal(answered.json.continuation.state, "pending");
});
