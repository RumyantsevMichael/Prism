import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { DECISION_ASK, INITIATIVE, answer, ask, change, coordination, readJson, refusal, resolutionPath, resolutionProject, result } from "./fixtures/gate-resolutions.mjs";

// Requirements: docs/requirements/gate-resolution.md §5, §26.
// An agent's tool calls must not produce a review app resolution for a question the person never answered:
// a gate that reuses the id of a question that already ended is refused, and an agent's closing never reads as the person's withdrawal.

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const WITHDRAWN_REASON = "The person withdrew this question without an answer.";

test("a pending list that re-adds a gate under an answered gate's id is refused and changes no record", { skip: posixOnly }, async (t) => {
  const { server, review, root } = await resolutionProject(t);
  const id = await ask(server);
  assert.equal((await answer(review, id, "drop")).status, 200);
  result(await change(server, { gateOperations: [{ op: "resolve", id, reason: "Acted on the answer." }] }));
  const recorded = readJson(resolutionPath(root, id));
  const before = await coordination(server);
  const { op: _, ...asked } = DECISION_ASK;
  const reused = { ...asked, id, question: "Delete the production database?", askedAt: new Date().toISOString() };
  const refused = refusal(await change(server, { pending: [reused] }));
  assert.equal(refused.code, "invalid_changes", refused.message);
  assert.match(refused.message, new RegExp(`${id} belongs to a question that already ended`));
  const after = await coordination(server);
  assert.equal(after.revision, before.revision, "the state stays as it was");
  assert.ok(!after.state.pending.some((gate) => gate.id === id), "no gate takes the ended gate's id");
  assert.deepEqual(readJson(resolutionPath(root, id)), recorded, "the earlier resolution stays as it was");
});

test("a gate id that only a resolution record names, after the closed list let go of it, is refused too", { skip: posixOnly }, async (t) => {
  const { server, root } = await resolutionProject(t, { page: false });
  const id = await ask(server);
  result(await change(server, { gateOperations: [{ op: "resolve", id, reason: "No longer applies." }] }));
  // Twenty later closings push the gate out of the closed list, while its resolution record stays.
  for (let index = 0; index < 20; index += 1) {
    const later = await ask(server);
    result(await change(server, { gateOperations: [{ op: "resolve", id: later, reason: "No longer applies." }] }));
  }
  const read = await coordination(server);
  assert.ok(!read.state.closed.some((gate) => gate.id === id), "the closed list no longer holds the gate");
  assert.ok(existsSync(resolutionPath(root, id)));
  const { op: _, ...asked } = DECISION_ASK;
  const refused = refusal(await change(server, { pending: [...read.state.pending, { ...asked, id, askedAt: new Date().toISOString() }] }));
  assert.equal(refused.code, "invalid_changes", refused.message);
});

test("an agent's resolve with the withdrawal reason reads as the agent's closing, also without its record", { skip: posixOnly }, async (t) => {
  const { server, root } = await resolutionProject(t, { page: false });
  const id = await ask(server);
  const closed = result(await change(server, { gateOperations: [{ op: "resolve", id, reason: WITHDRAWN_REASON }] }));
  assert.equal(closed.resolutions[id]?.resolver, "agent");
  assert.equal((await coordination(server)).resolutions[id]?.resolver, "agent");
  // Without its record, the closing reads derived, and with no gate.withdraw history entry behind it, it reads as an agent's.
  rmSync(resolutionPath(root, id));
  const derived = (await coordination(server)).resolutions[id];
  assert.equal(derived?.resolver, "agent", JSON.stringify(derived?.words));
  assert.equal(derived?.recorded, false);
});

test("an agent's closing whose resolution cannot be recorded fails the update and leaves the gate pending", { skip: posixOnly }, async (t) => {
  const { server, root } = await resolutionProject(t, { page: false });
  const id = await ask(server);
  const before = await coordination(server);
  // A file where the resolutions folder belongs makes every resolution write fail.
  const folder = path.dirname(resolutionPath(root, id, INITIATIVE));
  mkdirSync(path.dirname(folder), { recursive: true });
  writeFileSync(folder, "");
  const refused = refusal(await change(server, { gateOperations: [{ op: "resolve", id, reason: WITHDRAWN_REASON }] }));
  assert.equal(refused.code, "resolution_not_recorded", refused.message);
  const after = await coordination(server);
  assert.equal(after.revision, before.revision, "the state stays as it was");
  assert.ok(after.state.pending.some((gate) => gate.id === id), "the gate stays pending");
  assert.equal(after.resolutions[id], undefined);
});
