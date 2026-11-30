import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { browserRequest, eventually, isolateGit } from "./fixtures/workspace-artifacts.mjs";
import { CLAUDE_CLIENT, CLAUDE_SESSION, CLOUD_SESSION } from "./fixtures/gate-askers.mjs";
import { answeredApproval } from "./fixtures/approval-askers.mjs";

// Requirements: docs/requirements/late-gate-answers.md §12, §13, §23, §24.
// Contract: docs/plans/late-gate-answers/slice.md clauses 13 and 19; docs/plans/answer-continues-work/slice.md clauses 1, 2, and 11.
// A person who asks for changes to a requirement resumes the session that asked for its approval, such as the ideate agent,
// on the machine where it ran, while that session is not running, with the answer's own press.

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

// The continuation of the approval's card on this machine's page, once it is recorded.
const continuationOf = (review, gate) => eventually(async () => {
  const data = (await browserRequest(review, "/api/entity?ref=attention")).body.data;
  return [...data.needsYou, ...data.answered].find((item) => item.id === gate)?.continuation;
}, 30000, "the approval shows its continuation");

test("clauses 13, 19: an answered approval gate of a Claude Code session that is not open resumes it", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const continuation = await continuationOf(review, gate);
  assert.deepEqual([continuation.kind, continuation.state], ["resume", "started"]);
});

test("clauses 13, 19: an approval gate that names no initiative still resumes its asker", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION }, initiative: null });
  const continuation = await continuationOf(review, gate);
  assert.deepEqual([continuation.kind, continuation.state], ["resume", "started"]);
});

test("clauses 13, 19: an approval gate that a cloud session asked is woken instead of resumed", { skip: posixOnly }, async (t) => {
  const { gate, review } = await answeredApproval(t, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION, CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_REMOTE_SESSION_ID: CLOUD_SESSION } });
  const continuation = await continuationOf(review, gate);
  assert.equal(continuation.kind, "wake");
});
