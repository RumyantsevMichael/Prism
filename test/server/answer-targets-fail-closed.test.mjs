import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { ACCOUNT, CLOUD_ENV, INITIATIVE, answerNow, askedGate, card, continueAction, continueNow, continuationRecord, posixOnly } from "./fixtures/answer-continues.mjs";
import { TEAMMATE_ACCOUNT, TEAMMATE_NOTE, folderOf, machineId, waiting } from "./fixtures/answer-targets.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §29, §46.
// Contract: docs/plans/answer-continues-work/remote-answer-continues/slice.md clauses 3, 13, and 14.
// Where an answer goes fails closed: whose the gate is comes from the read that claims the answer, an answer for another computer or
// for the person whose session asked is recorded pending without reading the gate again, and Continue never wakes or resumes the
// session that asked a teammate's gate.

const actions = () => import("../../dist/server/workflow/actions.mjs");
const continuations = () => import("../../dist/server/workflow/gate-continuations.mjs");
const GATE = "gate-0a1b2c3d4e5f6a7b";
const HERE = { machineId: "machine-00000000000000aa", account: ACCOUNT };
const TEAMMATES = { known: true, cloud: false, machineId: "machine-00000000000000bb", account: TEAMMATE_ACCOUNT, state: "unknown", launched: false };
const OWN = { ...TEAMMATES, machineId: HERE.machineId, account: ACCOUNT };
const studio = { kind: "new-session", value: "new-session@machine-00000000000000cc", reason: null, machine: { id: "machine-00000000000000cc", host: "studio", thisMachine: false } };
const ownTargets = { owner: "own", options: [studio], preset: studio.value };

test("clause 14: an answer is a teammate's by the read that claims it, whatever targets the page listed", async () => {
  const { claimedGoal } = await actions();
  // The page's read saw a wait hold the gate, so it listed no targets, and the wait lapsed before the claim's read.
  assert.deepEqual(claimedGoal({ asker: TEAMMATES }, null, null, HERE), { mode: "teammate" });
  // The page's read counted the gate as the person's own, and the claim's read finds a teammate's asker record.
  assert.deepEqual(claimedGoal({ asker: TEAMMATES }, ownTargets, null, HERE), { mode: "teammate" });
  // An own gate for which the page listed no targets takes the preset of the read after the answer, never the first way that applies.
  assert.deepEqual(claimedGoal({ asker: OWN }, null, null, HERE), { mode: "deferred" });
  assert.deepEqual(claimedGoal({ asker: OWN }, ownTargets, null, HERE), { mode: "target", option: studio });
  // A gate that the claim's read leaves to its waiting asker claims nothing.
  assert.equal(claimedGoal({ asker: { ...TEAMMATES, state: "waiting" } }, null, null, HERE), null);
});

// A project without a store whose gate this computer claimed, and the claim, as an answer writes it before it continues.
async function claimed(t) {
  const root = await folderOf(t, "prism-fail-closed-");
  const app = await folderOf(t, "prism-fail-closed-app-");
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), "# Workflow config\n");
  const env = { ...process.env, PRISM_REVIEW_APP_DIR: app };
  const key = { initiative: INITIATIVE, gate: GATE };
  const { record } = await (await continuations()).claimContinuation(root, key, "entry-1", env);
  const { parseTarget } = await actions();
  return { root, env, record, parsed: parseTarget(`gate:${INITIATIVE}/${GATE}`) };
}
const unreadable = async () => { throw new Error("the state file is locked"); };
const fileOf = (root) => path.join(root, ".prism", "initiatives", INITIATIVE, "continuations", `${GATE}.json`);
const recordOf = (root) => (existsSync(fileOf(root)) ? JSON.parse(readFileSync(fileOf(root), "utf8")) : null);

test("clause 13: an answer sent to another computer is recorded pending with its target when the gate cannot be read again", async (t) => {
  const { root, env, record, parsed } = await claimed(t);
  const { continueAnswer } = await actions();
  const goal = { mode: "target", option: studio };
  const done = await continueAnswer({ projectRoot: root, parsed, read: {}, claimed: record, goal, env, readAgain: unreadable, by: { name: "Ada" }, via: "review-app" });
  assert.deepEqual([done.continuation.kind, done.continuation.state, done.continuation.reason, done.launch], ["new-session", "pending", waiting("studio", "new-session"), null]);
  const written = recordOf(root);
  assert.deepEqual([written.state, written.kind, written.target], ["pending", "new-session", { kind: "new-session", machine: { id: studio.machine.id, host: "studio" } }]);
});

test("clause 14: a teammate's answer is recorded pending for the person whose session asked when the gate cannot be read again", async (t) => {
  const { root, env, record, parsed } = await claimed(t);
  const { continueAnswer } = await actions();
  const done = await continueAnswer({ projectRoot: root, parsed, read: {}, claimed: record, goal: { mode: "teammate" }, env, readAgain: unreadable, by: { name: "Ada" }, via: "review-app" });
  assert.deepEqual([done.continuation.kind, done.continuation.state, done.continuation.reason], [null, "pending", TEAMMATE_NOTE]);
  assert.deepEqual([recordOf(root).state, recordOf(root).target], ["pending", null]);
});

test("clause 14: an answer that the page listed no targets for goes by the read after it, never by the first way that applies", async (t) => {
  const { root, env, record, parsed } = await claimed(t);
  const { continueAnswer } = await actions();
  // The read after the answer finds a teammate's gate, while its continuation would let a wake apply here.
  const teammates = async () => ({ kind: "gate", initiative: INITIATIVE, gate: GATE, asker: TEAMMATES, targeting: { owner: "teammate", options: null, preset: null }, continuation: { initiative: null, remote: false, hosts: [{ host: "claude-code", available: true }], account: ACCOUNT } });
  const done = await continueAnswer({ projectRoot: root, parsed, read: {}, claimed: record, goal: { mode: "deferred" }, env, readAgain: teammates, by: { name: "Ada" }, via: "review-app" });
  assert.deepEqual([done.continuation.state, done.continuation.reason], ["pending", TEAMMATE_NOTE]);
  assert.equal(done.wake, null);
});

// Rewrites the shared asker record of a gate so that it names a teammate's Claude account on a teammate's computer.
function askedByTeammate(root, id) {
  const file = path.join(root, ".prism", "initiatives", INITIATIVE, "askers", `${id}.json`);
  const record = JSON.parse(readFileSync(file, "utf8"));
  return writeFile(file, `${JSON.stringify({ ...record, machineId: machineId(), account: TEAMMATE_ACCOUNT }, null, 2)}\n`);
}

test("clause 3: Continue never resumes a session of this computer whose asker record names another Claude account", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t);
  await settled(async () => (await card(review, id))?.asker?.state, "not-running");
  await askedByTeammate(s.root, id);
  await settled(async () => (await card(review, id))?.deliver?.own, false);
  const answered = await answerNow(review, id);
  assert.deepEqual([answered.json.continuation.state, answered.json.continuation.reason], ["pending", TEAMMATE_NOTE], answered.text);
  const action = await continueAction(review, id);
  if (action.available) {
    const continued = await continueNow(review, id);
    assert.notEqual(continued.json?.continuation?.kind, "resume", continued.text);
  }
  await pause(500, "a resume that must not start leaves no event to wait for");
  assert.equal(s.runs().some((run) => run.argv.includes("--resume")), false, "no session was resumed");
  assert.deepEqual(s.wakes(), []);
  assert.notEqual(continuationRecord(s.root, id)?.kind, "resume");
});

test("clause 3: Continue never wakes a cloud session whose asker record names another Claude account", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  // The record keeps the cloud session's own account, which this computer is signed in to, and names a teammate as the asker.
  await askedByTeammate(s.root, id);
  await settled(async () => (await card(review, id))?.deliver?.own, false);
  const answered = await answerNow(review, id);
  assert.deepEqual([answered.json.continuation.state, answered.json.continuation.reason], ["pending", TEAMMATE_NOTE], answered.text);
  const action = await continueAction(review, id);
  if (action.available) {
    const continued = await continueNow(review, id);
    assert.notEqual(continued.json?.continuation?.kind, "wake", continued.text);
  }
  await pause(500, "a wake that must not be sent leaves no event to wait for");
  assert.deepEqual(s.wakes(), []);
  assert.notEqual(continuationRecord(s.root, id)?.kind, "wake");
});
