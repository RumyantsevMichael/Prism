import assert from "node:assert/strict";
import test from "node:test";
import { ACCOUNT, CLOUD_ENV, CLOUD_SESSION, IN_CLOUD, LOCAL_ENV, NO_LOCAL_ACCOUNT, actionOf, answerNow, askedGate, card, groupOf, listing, posixOnly, target } from "./fixtures/answer-continues.mjs";
import { askerRecord, goesTo, goesToField, machineOf, waiting, writeComputer } from "./fixtures/answer-targets.mjs";
import { settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/late-gate-answers.md §48, §49, §50.
// Contract: docs/plans/answer-continues-work/asker-session-details/slice.md clauses 1, 7, 8, 9.
// The Attention item of a gate carries what the asker's popover shows, and a cloud asker whose record names no Claude account is
// woken like one of the person's own, so that Claude Code itself refuses a wake into another account's session and the card says so.

// A cloud session whose Prism recorded no Claude account, as a release before the account was recorded asked.
const NO_ACCOUNT_CLOUD = { ...CLOUD_ENV, CLAUDE_CODE_ACCOUNT_UUID: "" };
const SESSION = { url: `https://claude.ai/code/session_${CLOUD_SESSION.slice("cse_".length)}`, label: "Claude Code on the web" };
const OLD_REASON = /does not know which Claude account/;
const answerField = async (review, id) => goesToField(actionOf(await listing(review.base, target(id), review.headers), "gate.answer"));

test("clause 1: a cloud asker's item carries when it asked, the link to its cloud session, and that its account is known", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: CLOUD_ENV });
  const asker = (await card(review, id)).asker;
  const record = askerRecord(s.root, id);
  assert.equal(asker.askedAt, record.askedAt);
  assert.ok(Number.isFinite(Date.parse(asker.askedAt)));
  assert.deepEqual(asker.session, SESSION);
  assert.equal(asker.accountKnown, true);
  assert.deepEqual(Object.keys(record.cloud).sort(), ["account", "id", "kind"], "the shared record keeps the session's kind and id, never its address");
  assert.doesNotMatch(JSON.stringify(record), /claude\.ai|https?:/);
});

test("clause 1: a cloud asker whose record names no Claude account reads as such, with its link", { skip: posixOnly }, async (t) => {
  const { id, review } = await askedGate(t, { env: NO_ACCOUNT_CLOUD });
  const asker = (await card(review, id)).asker;
  assert.deepEqual([asker.cloud, asker.accountKnown, asker.session], [true, false, SESSION]);
});

test("clause 1: a local asker has no session link and no account flag, and an unknown asker has no time either", { skip: posixOnly }, async (t) => {
  const local = await askedGate(t, { env: LOCAL_ENV });
  const asker = (await card(local.review, local.id)).asker;
  assert.deepEqual([asker.session, asker.accountKnown], [null, null]);
  assert.equal(asker.askedAt, askerRecord(local.s.root, local.id).askedAt);
  const unknown = await askedGate(t, { env: null });
  const none = (await card(unknown.review, unknown.id)).asker;
  assert.deepEqual([none.known, none.askedAt, none.session, none.accountKnown], [false, null, null, null]);
});

test("clause 7: an answer to a cloud asker whose record names no account wakes it from this computer", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: NO_ACCOUNT_CLOUD });
  const field = await answerField(review, id);
  const wake = field.options.find((option) => option.kind === "wake");
  assert.deepEqual([wake.value, wake.reason, field.preset], [goesTo("wake", machineOf(s.app)), null, goesTo("wake", machineOf(s.app))]);
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state], ["wake", "delivered"]);
  assert.equal(s.wakes().length, 1);
  assert.deepEqual(s.wakes()[0].argv.slice(-2), ["--cloud", CLOUD_SESSION]);
  assert.deepEqual(s.runs("claude"), [], "no new session starts beside the wake");
});

test("clause 9: Claude Code's refusal of such a wake keeps the card in Needs you with the harness's reason", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: NO_ACCOUNT_CLOUD });
  await s.setWake({ code: 1, stderr: "Error: this session belongs to another account" });
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, "the answer stands although its wake failed");
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], ["wake", "failed", "Error: this session belongs to another account"]);
  assert.equal(await groupOf(review, id), "needsYou");
  const shown = (await card(review, id)).continuation;
  assert.deepEqual([shown.kind, shown.state, shown.reason], ["wake", "failed", "Error: this session belongs to another account"]);
});

test("clause 7: a computer whose Claude Code names no account still does not wake it, and no reason names the asker's unknown account", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: NO_ACCOUNT_CLOUD, account: null });
  const field = await answerField(review, id);
  const wake = field.options.find((option) => option.kind === "wake");
  assert.equal(wake.reason, NO_LOCAL_ACCOUNT);
  assert.notEqual(field.preset, wake.value);
  assert.doesNotMatch(JSON.stringify(await listing(review.base, target(id), review.headers)), OLD_REASON);
  await answerNow(review, id);
  assert.deepEqual(s.wakes(), []);
});

test("clause 8: a cloud review app sends the wake of such an asker through another online computer of the person", { skip: posixOnly }, async (t) => {
  const { s, id, review } = await askedGate(t, { env: NO_ACCOUNT_CLOUD, pageEnv: { ...IN_CLOUD, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT } });
  const studio = await writeComputer(s.root, { host: "studio" });
  const field = await settled(() => answerField(review, id), (value) => value?.preset === goesTo("wake", studio));
  const wake = field.options.find((option) => option.kind === "wake");
  assert.deepEqual([wake.value, wake.reason, wake.detail, field.preset], [goesTo("wake", studio), null, "Cloud session · studio wakes it", goesTo("wake", studio)]);
  const answered = await answerNow(review, id);
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual([answered.json.continuation.kind, answered.json.continuation.state, answered.json.continuation.reason], ["wake", "pending", waiting("studio", "wake")]);
  assert.deepEqual(s.wakes(), [], "the cloud review app sends no wake itself");
});
