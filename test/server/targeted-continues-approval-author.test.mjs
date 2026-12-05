import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { answerGate, browserRequest, eventually, isolateGit } from "./fixtures/workspace-artifacts.mjs";
import { CLAUDE_CLIENT, CLAUDE_SESSION } from "./fixtures/gate-askers.mjs";
import { answeredApproval } from "./fixtures/approval-askers.mjs";

// Requirements: docs/requirements/late-gate-answers.md §42.
// Contract: docs/plans/answer-continues-work/remote-answer-continues/slice.md clause 17.
// Attention names who answered an approval gate on its continuation, as it does for an initiative's gate.

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

test("clause 17: a continued approval names the person who answered it", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION }, answer: false });
  const answered = await answerGate(review, { id: gate, choice: "request-changes", note: "Billing must cover refunds; continue the ideation." });
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  const name = answered.body.applied.by.name;
  assert.equal(typeof name, "string");
  const shown = await eventually(async () => {
    const data = (await browserRequest(review, "/api/entity?ref=attention")).body.data;
    return [...data.needsYou, ...data.answered].find((item) => item.id === gate)?.continuation;
  }, 30000, "the approval shows its continuation");
  assert.deepEqual(shown.by, { name });
});
