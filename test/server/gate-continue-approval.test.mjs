import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { browserRequest, isolateGit } from "./fixtures/workspace-artifacts.mjs";
import { CLAUDE_CLIENT, CLAUDE_SESSION } from "./fixtures/gate-askers.mjs";
import { answeredApproval, approvalContinue } from "./fixtures/approval-askers.mjs";

// Requirements: docs/requirements/late-gate-answers.md §10, §24, §25, §28.
// Contract: docs/plans/late-gate-answers/slice.md clauses 13 to 16; docs/plans/answer-continues-work/slice.md clauses 1, 2, and 13.
// A requirement's approval gate whose asker is known keeps its card after the answer, which continued the work with the answer,
// so Continue names where it continued, takes no fields, and stays unavailable until the gate is answered.

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const ASKER = { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } };

test("clause 13: an answered approval gate with a known asker stays in Answered with its asker and its answer", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, ASKER);
  const data = (await browserRequest(review, "/api/entity?ref=attention")).body.data;
  const item = data.answered.find((entry) => entry.id === gate);
  assert.ok(item, "the answered approval lists in Answered");
  assert.deepEqual([item.kind, item.answer.choice, item.asker.harness], ["approval", "request-changes", "Claude Code"]);
  assert.equal(data.needsYou.some((entry) => entry.id === gate), false, "it no longer waits in Needs you");
});

test("clauses 13, 14, 16: an answered approval gate of a listed initiative lists Continue as already continued", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, ASKER);
  const action = await approvalContinue(review, gate);
  assert.deepEqual([action.label, action.group, action.fields], ["Continue", "Question", []]);
  assert.equal(action.available, false);
  assert.match(action.reason, /^The work already continued on /);
  assert.equal(action.recommended, null);
});

test("clause 16: an approval gate that names no initiative continues by resuming its asker", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { ...ASKER, initiative: null });
  const action = await approvalContinue(review, gate);
  assert.match(action.reason, /^The work already continued on /);
  assert.equal(action.recommended, null);
  const item = (await browserRequest(review, "/api/entity?ref=attention")).body.data.answered.find((entry) => entry.id === gate);
  assert.deepEqual([item.continuation.kind, item.continuation.state], ["resume", "started"]);
});

test("clause 15: an unanswered approval gate lists Continue as unavailable until it is answered", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { ...ASKER, answer: false });
  const action = await approvalContinue(review, gate);
  assert.deepEqual([action.available, action.reason], [false, "Answer the question first."]);
});
