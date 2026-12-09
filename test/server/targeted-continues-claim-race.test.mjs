import assert from "node:assert/strict";
import fs, { mkdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { ACCOUNT, CLOUD_ENV, IN_CLOUD, actionOf, apply, askedGate, continuationRecord, listing, posixOnly, target } from "./fixtures/answer-continues.mjs";
import { computers, continuationFile, goesTo, machineOf, otherComputer, writeComputer } from "./fixtures/answer-targets.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §40, §41, §43.
// Contract: docs/plans/answer-continues-work/remote-answer-continues/slice.md clauses 16, 19.
// A claim is written only while the continuation record is still the one that the decision to claim read, so a switch to another
// computer or another computer's claim that a store sync brings here between the read and the claim is never overwritten and starts nothing.

const STUDIO = { id: "machine-0123456789abcdef", host: "studio" };
const NONCE = "fedcba9876543210fedcba9876543210";

// The first look at this computer's Claude Code config after arming falls between the read of the continuation record and the claim,
// since the ways to continue and whose the answer is read it there; the hook rewrites the record at that moment, as a sync would.
// The account is read again only when the config changed, so the look is the config's stat, or its read when no stat came first.
let rewrite = null;
const originals = { readFile: fs.promises.readFile, stat: fs.promises.stat };
for (const name of Object.keys(originals)) {
  fs.promises[name] = async function (file, ...rest) {
    if (rewrite && typeof file === "string" && path.basename(file) === ".claude.json") {
      const run = rewrite;
      rewrite = null;
      run();
    }
    return originals[name].call(this, file, ...rest);
  };
}
syncBuiltinESMExports();
test.after(() => {
  Object.assign(fs.promises, originals);
  syncBuiltinESMExports();
});

// Arms the hook to write the record as another computer's write would arrive, over what the gate's record holds then.
function rewriteOnce(root, id, change) {
  rewrite = () => {
    const file = continuationFile(root, id);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ ...continuationRecord(root, id), nonce: NONCE, at: new Date().toISOString(), ...change }, null, 2)}\n`);
  };
}

// A gate that a cloud session asked, answered from the person's phone to the computer that goesTo names, here unless a test says otherwise.
async function answered(t, to = (here) => goesTo("wake", here)) {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const here = await settled(() => machineOf(s.app), Boolean);
  await settled(() => computers(s.root)[here], Boolean);
  await writeComputer(s.root, { id: STUDIO.id, host: STUDIO.host });
  const phone = await otherComputer(t, { env: { ...IN_CLOUD, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT } });
  await phone.answer(s.root, target(id), { choice: "drop", goesTo: to(here) });
  return { s, id, review, here };
}

const SWITCHED = { state: "pending", kind: "new-session", target: { kind: "new-session", machine: STUDIO }, sentBy: { account: ACCOUNT, machine: STUDIO }, reason: "Waiting for studio to start a new orchestration session.", machine: STUDIO };
const STUDIO_CLAIM = { state: "claimed", kind: null, reason: null, machine: STUDIO };

for (const [name, change] of [["a switch to another computer", SWITCHED], ["another computer's live claim", STUDIO_CLAIM]]) {
  test(`clauses 16, 19: ${name} that lands between the read and the claim starts nothing here`, { skip: posixOnly }, async (t) => {
    const { s, id } = await answered(t);
    const { continueTargeted } = await import("../../dist/server/workflow/actions.mjs");
    rewriteOnce(s.root, id, change);
    const continued = await continueTargeted({ projectRoot: s.root, reference: target(id), env: process.env });
    assert.equal(rewrite, null, "the record was rewritten during the look");
    assert.equal(continued, null);
    await pause(500, "a rewritten record must start nothing here, which no event signals");
    assert.deepEqual([s.wakes(), s.runs()], [[], []]);
    const record = continuationRecord(s.root, id);
    assert.deepEqual([record.state, record.machine.id, record.nonce], [change.state, STUDIO.id, NONCE], "the rewritten record stays as written");
  });
}

test("clauses 16, 18, 19: Send to this computer refuses when another computer's claim lands between the read and the claim", { skip: posixOnly }, async (t) => {
  // The answer waits for studio, so this computer's own look leaves it alone until the person sends it here.
  const { s, id, review, here } = await answered(t, () => goesTo("new-session", STUDIO.id));
  const action = actionOf(await listing(review.base, target(id), review.headers), "gate.continue");
  assert.equal(action.label, "Send");
  rewriteOnce(s.root, id, STUDIO_CLAIM);
  const response = await apply(review.base, { action: "gate.continue", target: target(id), input: { goesTo: goesTo("wake", here) }, revision: action.revision }, review.headers);
  assert.equal(rewrite, null, "the record was rewritten during Send");
  assert.equal(response.status, 409);
  assert.deepEqual([response.json.code, response.json.reason], ["action_unavailable", "studio is continuing the work."]);
  await pause(500, "a refused Send must start nothing here, which no event signals");
  assert.deepEqual([s.wakes(), s.runs()], [[], []]);
  const record = continuationRecord(s.root, id);
  assert.deepEqual([record.state, record.machine.id, record.nonce], ["claimed", STUDIO.id, NONCE], "another computer's claim stays as written");
});
