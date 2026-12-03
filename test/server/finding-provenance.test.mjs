import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

// Requirement: docs/requirements/review-finding-provenance.md §1.
// Feature: docs/Features/F-finding-provenance.feature.
// The ledger already keeps the raising wave as each finding's first history entry, so this test verifies existing behavior.
// Review operations go through the MCP tool dispatch; only the verified slice they review is prepared directly.

import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";

const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-finding-provenance-")));
process.env.PLUGIN_DATA = path.join(home, "data");
delete process.env.CLAUDE_PLUGIN_DATA;
delete process.env.CLAUDE_CODE_REMOTE;
const { updateInitiative } = await import("../../dist/server/workflow/initiative.mjs");
const { verifySlice } = await import("../../dist/server/workflow/verification.mjs");
const { answerUserGate } = await import("../../dist/server/workflow/state.mjs");
const { callConservationTool } = await import("../../dist/server/conservation/conservation-tools.mjs");
test.after(() => rm(home, { recursive: true, force: true }));

const KEY = { initiative: "plan", slice: "plan" };
const coordinator = { id: "coord", role: "coordinator" }, reviewer = { id: "r1", role: "reviewer" }, delivery = { id: "dev", role: "delivery" };

// Every wave reviews the same passing run, so a later wave can carry an earlier lane.
async function verifiedSlice() {
  const root = await mkdtemp(path.join(home, "project-"));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await mkdir(path.join(root, "test"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), `## Paths\n- Plans: docs/plans\n\n## Stack\n- Test command: ${process.execPath} check.mjs\n`);
  await writeFile(path.join(root, "check.mjs"), "process.exit(0);\n");
  await writeFile(path.join(root, "test", "acceptance.test.mjs"), "// frozen acceptance test\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  const created = await updateInitiative({ projectRoot: root, initiative: KEY.initiative, expectedRevision: null, operations: [{ op: "create", slug: KEY.slice, title: "Plan", requirements: ["req.md#R1"] }] });
  await updateInitiative({ projectRoot: root, initiative: KEY.initiative, expectedRevision: created.revision, operations: [{ op: "set_status", slug: KEY.slice, status: "in-progress" }, { op: "accept_design", slug: KEY.slice, frozenTests: ["test/acceptance.test.mjs"], review: "required" }] });
  const slice = { projectRoot: root, ...KEY };
  const asked = await verifySlice(slice);
  await answerUserGate({ projectRoot: root, initiative: KEY.initiative, id: asked.gateId, choice: "allow" });
  assert.equal((await verifySlice({ ...slice, approvalGate: asked.gateId })).status, "passed");
  let revision = null;
  const act = async (actor, operations) => {
    const result = await callConservationTool("update_review", { ...slice, delivery: delivery.id, expectedRevision: revision, actor, operations });
    revision = result.revision;
    return result;
  };
  const startWave = (id, afterGate) => ({ op: "start_wave", id, mode: "implementation-review", lanes: [{ id: "main", reviewer: reviewer.id, coverage: ["src"] }], ...(afterGate ? { afterGate } : {}) });
  // From the third wave on, the review loop asks its decision gate, and the person chooses to continue the review.
  const start = async (id, more = []) => {
    try {
      return await act(coordinator, [startWave(id), ...more]);
    } catch (error) {
      const gate = error.problems?.find((problem) => problem.code === "review_loop_limit")?.gate;
      if (!gate) throw error;
      await answerUserGate({ projectRoot: root, initiative: KEY.initiative, id: gate, choice: "continue-review" });
      return act(coordinator, [startWave(id, gate), ...more]);
    }
  };
  const findings = async () => Object.fromEntries((await callConservationTool("get_review", { ...slice, section: "findings" })).entries.map((finding) => [finding.localId, finding]));
  return { act, start, findings };
}

const raise = (localId) => ({ op: "open_finding", lane: "main", localId, title: `Finding ${localId}`, severity: "high", affectedPath: "src", evidence: "Observed gap", conditionToClose: "Close the gap" });
const status = (localId, value) => ({ op: "set_finding_status", id: `implementation-review/main/${localId}`, status: value, evidence: `${value} evidence` });

test("a finding keeps the wave that raised it through later status changes, reopening, and carried lanes", async () => {
  const slice = await verifiedSlice();
  const raisingWaves = async () => Object.fromEntries(Object.entries(await slice.findings()).map(([localId, finding]) => [localId, finding.history[0]]));
  const expectRaised = async (expected) => {
    const first = await raisingWaves();
    assert.deepEqual(Object.fromEntries(Object.entries(first).map(([localId, entry]) => [localId, [entry.wave, entry.status]])), expected);
  };

  await slice.start("wave-a");
  await slice.act(reviewer, [raise("F-1")]);
  await expectRaised({ "F-1": ["wave-a", "OPEN"] });
  const raisedEntry = (await raisingWaves())["F-1"];

  await slice.start("wave-b");
  await slice.act(delivery, [status("F-1", "IN PROGRESS"), status("F-1", "FIXED")]);
  await slice.act(reviewer, [status("F-1", "VERIFIED"), raise("F-2")]);
  await expectRaised({ "F-1": ["wave-a", "OPEN"], "F-2": ["wave-b", "OPEN"] });

  await slice.start("wave-c");
  await slice.act(reviewer, [status("F-1", "REOPENED")]);
  await slice.act(delivery, [status("F-1", "FIXED"), status("F-2", "IN PROGRESS"), status("F-2", "FIXED")]);
  await slice.act(reviewer, [status("F-1", "VERIFIED"), status("F-2", "VERIFIED"), { op: "submit_lane", lane: "main", status: "CLEAN" }]);
  await slice.act(coordinator, [{ op: "accept_wave" }]);
  await expectRaised({ "F-1": ["wave-a", "OPEN"], "F-2": ["wave-b", "OPEN"] });

  const beforeCarry = await slice.findings();
  await slice.start("wave-d", [{ op: "carry_lane", lane: "main", fromWave: "wave-c" }]);
  await slice.act(coordinator, [{ op: "accept_wave" }]);
  // Carrying a lane into a later wave leaves every finding record, including its raising wave, unchanged.
  assert.deepEqual(await slice.findings(), beforeCarry);

  const final = await slice.findings();
  assert.deepEqual(final["F-1"].history[0], raisedEntry);
  assert.deepEqual(final["F-1"].history.map((entry) => [entry.wave, entry.status]), [
    ["wave-a", "OPEN"], ["wave-b", "IN PROGRESS"], ["wave-b", "FIXED"], ["wave-b", "VERIFIED"], ["wave-c", "REOPENED"], ["wave-c", "FIXED"], ["wave-c", "VERIFIED"]
  ]);
  assert.equal(final["F-1"].status, "VERIFIED");
});
