import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { ACCOUNT, CLOUD_ENV, INITIATIVE, answerNow, askedGate, card, continueAction, continueNow, continuationRecord, posixOnly } from "./fixtures/answer-continues.mjs";
import { TEAMMATE_ACCOUNT, TEAMMATE_NOTE, machineId } from "./fixtures/answer-targets.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §29, §46.
// Contract: docs/plans/answer-continues-work/remote-answer-continues/slice.md clauses 3 and 14.
// Where an answer goes fails closed: whose the gate is comes from the read that claims the answer, and Continue never wakes or resumes
// the session that asked a teammate's gate.

const actions = () => import("../../dist/server/workflow/actions.mjs");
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
