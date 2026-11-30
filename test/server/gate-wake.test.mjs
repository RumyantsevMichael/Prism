import assert from "node:assert/strict";
import test from "node:test";
import { CLAUDE_CLIENT, CLAUDE_SESSION, CLOUD_ASKER_ENV, CLOUD_SESSION, INITIATIVE, actionOf, apply, askGate, askerFixture, askerServer, answer, card, listing } from "./fixtures/gate-askers.mjs";
import { settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §9, §14, §16, §17, §18, §24, §26.
// Contract: docs/plans/late-gate-answers/slice.md clauses 22 to 24; docs/plans/answer-continues-work/slice.md clauses 2, 3, 5, and 13.
// Answering a gate of a cloud session wakes that session, from the person's own computer, with a pointer to the answer and no
// confirmation outside the page; the card shows whether the harness delivered it, and a review app in a cloud session leaves the wake.

const posixOnly = process.platform === "win32" ? "the stub hosts and dialogs are POSIX scripts" : false;
const target = (id) => `gate:${INITIATIVE}/${id}`;
const continueAction = async (review, id) => actionOf(await listing(review.base, target(id), review.headers), "gate.continue");
const retry = async (review, id) => apply(review.base, { action: "gate.continue", target: target(id), input: {}, revision: (await continueAction(review, id)).revision }, review.headers);
const pointer = (id) => `Prism: question ${id} of the initiative ${INITIATIVE} has an answer in the review app. Read it from Prism's records before you continue.`;
// A cloud session of the Claude account that this machine's Claude Code is signed in to, so its wake applies here.
const CLOUD_ENV = CLOUD_ASKER_ENV;

async function answered(t, { env = CLOUD_ENV, dialog = { code: 0 }, hosts, pageEnv = {}, wake = { code: 0 } } = {}) {
  const s = await askerFixture(t, { dialog, ...(hosts ? { hosts } : {}) });
  Object.assign(s.env, pageEnv);
  const server = await askerServer(t, s, { client: CLAUDE_CLIENT, env });
  const id = await askGate(server, { question: "Keep the old export layout? Choose keep to approve." });
  const review = await s.page();
  await settled(async () => (await card(review, id))?.asker, Boolean);
  await s.setWake(wake);
  const response = await answer(review, id, "drop");
  assert.equal(response.status, 200, response.text);
  return { s, id, review, continuation: response.json.continuation };
}

test("clause 22: a cloud asker is woken from a computer that is not a cloud session", { skip: posixOnly }, async (t) => {
  const { continuation } = await answered(t);
  assert.deepEqual([continuation.kind, continuation.state, continuation.reason], ["wake", "delivered", null]);
});

test("clause 22: a wake does not apply to a session outside the cloud, from a cloud session, or without claude", { skip: posixOnly }, async (t) => {
  const local = await answered(t, { env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  assert.notEqual(local.continuation.kind, "wake");
  const inCloud = await answered(t, { pageEnv: { CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_REMOTE_SESSION_ID: "cse_01TheReviewAppsOwnCloud" } });
  assert.deepEqual([inCloud.continuation.state, inCloud.continuation.reason], ["pending", "Waiting for one of your computers to wake the cloud session that asked."]);
  const noClaude = await answered(t, { hosts: ["codex"] });
  assert.deepEqual([noClaude.continuation.state, noClaude.continuation.reason], ["pending", "Waiting for one of your computers to wake the cloud session that asked."]);
  assert.deepEqual([inCloud.s.wakes(), noClaude.s.wakes()], [[], []]);
});

test("clauses 23, 25: a wake sends only the pointer to the cloud session from this checkout", { skip: posixOnly }, async (t) => {
  const { s, id } = await answered(t);
  assert.deepEqual(s.dialogs(), [], "nothing asked outside the page");
  const [entry] = await settled(() => s.wakes(), (list) => list.length === 1);
  assert.deepEqual(entry.argv, ["-p", pointer(id), "--cloud", CLOUD_SESSION]);
  assert.equal(entry.cwd, s.root);
  assert.deepEqual(entry.env, { CLAUDE_CODE_SESSION_ID: null, CLAUDE_CODE_REMOTE_SESSION_ID: null, PRISM_LAUNCH: null });
  const text = entry.argv[1];
  for (const leaked of ["drop", "Drop", "keep", "approve", "Choose"]) assert.ok(!text.includes(leaked), `the pointer carries no answer, choice, or approval: ${leaked}`);
});

test("clause 24: the card shows that the wake was delivered", { skip: posixOnly }, async (t) => {
  const { id, review, continuation } = await answered(t);
  assert.deepEqual([continuation.state, continuation.reason], ["delivered", null]);
  const shown = await settled(async () => (await card(review, id))?.asker?.wake, Boolean);
  assert.deepEqual([shown.delivered, shown.reason, typeof shown.at], [true, null, "string"]);
});

test("clause 24: a wake the harness refuses shows as not delivered with the harness's reason", { skip: posixOnly }, async (t) => {
  const { s, id, review, continuation } = await answered(t, { wake: { code: 1, stderr: "Error: session cse_01LateGateCloudSession7 belongs to another account" } });
  assert.deepEqual([continuation.state, continuation.reason], ["failed", "Error: session cse_01LateGateCloudSession7 belongs to another account"]);
  const shown = await settled(async () => (await card(review, id))?.asker?.wake, Boolean);
  assert.equal(shown.delivered, false);
  await s.setWake({ code: 7 });
  const again = await retry(review, id);
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.wake.reason, "The wake exited with code 7.");
  assert.equal(again.json.continuation.reason, "The wake exited with code 7.");
});
