import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { answerGate, browserRequest, eventually, isolateGit } from "./fixtures/workspace-artifacts.mjs";
import { CLAUDE_CLIENT, CLAUDE_SESSION, CLOUD_SESSION } from "./fixtures/gate-askers.mjs";
import { answeredApproval } from "./fixtures/approval-askers.mjs";
import { ACCOUNT } from "./fixtures/answer-continues.mjs";

// Requirements: docs/requirements/late-gate-answers.md §24, §25, §26, §28.
// Contract: docs/plans/answer-continues-work/slice.md clauses 1, 2, 3, 6, 8, 9, and 11.
// Answering a requirement's approval continues its work as an initiative's gate does: the answer resumes the session that asked
// for it, such as the ideate agent, with the same press and no confirmation outside the page, which this computer could not show.

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const answer = (review, gate) => answerGate(review, { id: gate, choice: "request-changes", note: "Billing must cover refunds; continue the ideation." });
const cardOf = async (review, gate) => {
  const data = (await browserRequest(review, "/api/entity?ref=attention")).body.data;
  return [...data.needsYou, ...data.answered].find((item) => item.id === gate);
};

test("clauses 1, 2, 6, 8: answering an approval of a Claude Code session that is not open resumes it with the same press", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION }, answer: false });
  const answered = await answer(review, gate);
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  assert.deepEqual([answered.body.continuation.kind, answered.body.continuation.state], ["resume", "started"]);
  const launches = (await browserRequest(review, "/api/launches")).body.launches;
  assert.ok(launches.some((item) => item.id === answered.body.continuation.launch && item.host === "claude-code"), "the resumed asker is a launched session");
});

test("clauses 1, 6: an approval that names no initiative still resumes the session that asked for it", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION }, initiative: null, answer: false });
  const answered = await answer(review, gate);
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  assert.deepEqual([answered.body.continuation.kind, answered.body.continuation.state], ["resume", "started"]);
});

test("clauses 8, 11: a continued approval lists under Answered with what continued it", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION }, answer: false });
  assert.equal((await answer(review, gate)).status, 200);
  const shown = await eventually(async () => (await cardOf(review, gate))?.continuation, 30000, "the approval shows its continuation");
  assert.deepEqual([shown.kind, shown.state, shown.thisMachine], ["resume", "started", true]);
  const data = (await browserRequest(review, "/api/entity?ref=attention")).body.data;
  assert.ok(data.answered.some((item) => item.id === gate), "the continued approval lists under Answered");
});

test("clauses 3, 8: an approval asked from a cloud session, answered from a review app in a cloud session, waits for another computer", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION, CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_REMOTE_SESSION_ID: CLOUD_SESSION, CLAUDE_CODE_ACCOUNT_UUID: ACCOUNT }, answer: false });
  process.env.CLAUDE_CODE_REMOTE = "true";
  t.after(() => { delete process.env.CLAUDE_CODE_REMOTE; });
  const answered = await answer(review, gate);
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  assert.deepEqual([answered.body.continuation.kind, answered.body.continuation.state, answered.body.continuation.reason], [null, "pending", "Waiting for one of your computers to wake the cloud session that asked."]);
  const launches = (await browserRequest(review, "/api/launches")).body.launches;
  assert.deepEqual(launches, [], "no new session starts in place of the wake");
});
