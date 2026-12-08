import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { browserRequest, eventually, isolateGit, ok, server } from "./fixtures/workspace-artifacts.mjs";
import { CLAUDE_CLIENT, CLAUDE_SESSION, MACHINE } from "./fixtures/gate-askers.mjs";
import { FILE, INITIATIVE, answeredApproval } from "./fixtures/approval-askers.mjs";

// Requirements: docs/requirements/late-gate-answers.md §52, §53, §55.
// Contract: docs/plans/answer-continues-work/answer-taken/slice.md clauses 1, 2, 6, 9, and 11.
// An approval answer that resumes the session that asked is taken by that session once it reads the answer, the approval's own record stays as the answer left it,
// and a later wait that returns the same answer keeps the first take.

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

const answeredItem = async (review, gate) => (await browserRequest(review, "/api/entity?ref=attention")).body.data.answered.find((entry) => entry.id === gate);
const answeredOf = (review, gate) => eventually(async () => {
  const item = await answeredItem(review, gate);
  return item?.taken?.known ? item : undefined;
}, 30000, "the approval lists under Answered with who took its answer");

test("clauses 1, 2, 6, 9: an approval answer that resumes its asker is taken only when the resumed session reads it, and a later wait keeps that take", { skip: posixOnly, timeout: 120000 }, async (t) => {
  const { gate, review, place, api, prism } = await answeredApproval(t, { client: CLAUDE_CLIENT, env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
  const started = await eventually(async () => {
    const item = await answeredItem(review, gate);
    return item?.continuation?.state === "started" ? item : undefined;
  }, 30000, "the answer resumes the session that asked");
  assert.equal(started.continuation.kind, "resume");
  assert.equal(started.taken, null, "a resume that started takes nothing by itself");
  // The asking server is no session that the continuation resumed, so its read takes nothing either.
  ok(await prism.call("get_artifact", { path: FILE }));
  assert.equal((await answeredItem(review, gate)).taken, null);

  const launch = (await browserRequest(review, "/api/launches")).body.launches.find((item) => item.initiative === INITIATIVE)?.id;
  assert.ok(launch, "the resume is a launched session of the initiative");
  const resumed = await server(t, place, api, { client: CLAUDE_CLIENT, env: { PATH: process.env.PATH, CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION, PRISM_LAUNCH: launch } });
  const read = ok(await resumed.call("get_artifact", { path: FILE }));
  assert.deepEqual([read.latestAnswer.gate, read.latestAnswer.choice], [gate, "request-changes"], "the approval's record keeps the answer as it was given");
  const item = await answeredOf(review, gate);
  const { at, ...taken } = item.taken;
  assert.ok(!Number.isNaN(Date.parse(at)), "the take names its time");
  assert.deepEqual(taken, { known: true, harness: "Claude Code", machine: MACHINE, checkout: "api/main", cloud: false, session: null, via: "read", continuation: "resume" });
  const waited = ok(await prism.call("wait_for_user_gate", { artifact: FILE, gateIds: [gate] }));
  assert.equal(waited.status, "answered");
  const again = await answeredItem(review, gate);
  assert.deepEqual(again.taken, item.taken, "the first take stays");
});
