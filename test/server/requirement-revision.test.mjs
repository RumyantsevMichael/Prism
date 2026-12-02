import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
const { getInitiative, updateInitiative } = await import("../../dist/server/workflow/initiative.mjs");
const { writeOverview } = await import("./fixtures/overview.mjs");

// Newly approved requirements join an initiative that is already planned: a design proposal reassigns them among unstarted slices and adds parts,
// and each split slice above its scope follows the requirements its parts cover.
const INITIATIVE = "reports";
const PLANS = `docs/plans/${INITIATIVE}`;
const plan = [
  { op: "split", parent: INITIATIVE, children: [{ slug: "download", title: "Download reports", requirements: ["req.md#R1"] }, { slug: "audit", title: "Audit downloads", requirements: ["req.md#R2"] }] },
  { op: "accept_design", slug: "download", frozenTests: ["test/download.test.mjs"], review: "none" },
  { op: "accept_design", slug: "audit", frozenTests: ["test/audit.test.mjs"], review: "none" }
];

async function project(context) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-requirement-revision-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await mkdir(path.join(root, "test"), { recursive: true });
  await mkdir(path.join(root, PLANS, "audit"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.md"), "## Paths\n- Plans: docs/plans\n");
  await writeFile(path.join(root, PLANS, "slice.md"), "# Signed reports\n\n## Contract\n1. Downloads write the report.\n");
  await writeFile(path.join(root, PLANS, "audit", "slice.md"), "# Audit downloads\n\n## Contract\n1. Each download is audited.\n");
  for (const name of ["download", "audit", "audit-read", "audit-export"]) await writeFile(path.join(root, "test", `${name}.test.mjs`), `// frozen ${name} test\n`);
  await writeOverview(root, PLANS, ["download", "audit"]);
  await updateInitiative({ projectRoot: root, initiative: INITIATIVE, expectedRevision: null, operations: [{ op: "create", slug: INITIATIVE, title: "Signed reports", requirements: ["req.md#R1", "req.md#R2"] }] });
  await update(root, [{ op: "propose_design", slug: INITIATIVE, operations: plan }]);
  await update(root, [{ op: "accept_proposal", slug: INITIATIVE, reviewRequired: [] }]);
  return root;
}

async function update(root, operations) {
  const current = await getInitiative({ projectRoot: root, initiative: INITIATIVE });
  return updateInitiative({ projectRoot: root, initiative: INITIATIVE, expectedRevision: current.revision, operations });
}

const parts = [{ slug: "audit-read", title: "Read the audit", requirements: ["req.md#R2"] }, { slug: "audit-export", title: "Export the audit", requirements: ["req.md#R3"] }];
const auditRevision = [
  { op: "set_requirements", slug: "audit", requirements: ["req.md#R2", "req.md#R3"] },
  { op: "split", parent: "audit", children: parts },
  { op: "accept_design", slug: "audit-read", frozenTests: ["test/audit-read.test.mjs"], review: "none" },
  { op: "accept_design", slug: "audit-export", frozenTests: ["test/audit-export.test.mjs"], review: "none" }
];

test("a proposal on an unstarted slice takes new requirements, and every split slice above it follows its parts", async (context) => {
  const root = await project(context);
  await writeOverview(root, `${PLANS}/audit`, ["audit-read", "audit-export"]);
  await update(root, [{ op: "propose_design", slug: "audit", operations: auditRevision }]);
  const accepted = await update(root, [{ op: "accept_proposal", slug: "audit", reviewRequired: [] }]);
  assert.deepEqual(accepted.record.slices.audit.requirements, ["req.md#R2", "req.md#R3"]);
  assert.equal(accepted.record.slices.audit.status, "split");
  assert.deepEqual(accepted.record.slices["audit-export"].requirements, ["req.md#R3"]);
  assert.deepEqual(accepted.record.slices[INITIATIVE].requirements, ["req.md#R1", "req.md#R2", "req.md#R3"], "the root follows the requirements its parts cover");
  assert.deepEqual(accepted.record.slices.download.requirements, ["req.md#R1"]);
});

test("a slice with an accepted design whose requirements change takes its design again in the same proposal", async (context) => {
  const root = await project(context);
  const moved = [
    { op: "set_requirements", slug: INITIATIVE, requirements: ["req.md#R1", "req.md#R2", "req.md#R3"] },
    { op: "set_requirements", slug: "audit", requirements: ["req.md#R2", "req.md#R3"] }
  ];
  await assert.rejects(update(root, [{ op: "propose_design", slug: INITIATIVE, operations: moved }]), /requirements of audit change, so the proposal of reports takes accept_design for it again/);
  await assert.rejects(update(root, [{ op: "propose_design", slug: INITIATIVE, operations: moved.slice(0, 1) }]), /Incomplete child coverage/, "exact coverage is still checked");
  // The accepted design staged audit's frozen test, so a revision puts it back before accepting the design again.
  await update(root, [{ op: "restore_tests", slug: "audit" }]);
  await update(root, [{ op: "propose_design", slug: INITIATIVE, operations: [...moved, { op: "accept_design", slug: "audit", frozenTests: ["test/audit.test.mjs"], review: "none" }] }]);
  const accepted = await update(root, [{ op: "accept_proposal", slug: INITIATIVE, reviewRequired: [] }]);
  assert.deepEqual(accepted.record.slices.audit.requirements, ["req.md#R2", "req.md#R3"]);
  assert.deepEqual(accepted.record.slices[INITIATIVE].requirements, ["req.md#R1", "req.md#R2", "req.md#R3"]);
});

test("set_requirements and a split of an already split slice stand only inside a design proposal", async (context) => {
  const root = await project(context);
  await assert.rejects(update(root, [{ op: "set_requirements", slug: "audit", requirements: ["req.md#R3"] }]), /stands only inside a propose_design/);
  await assert.rejects(update(root, [{ op: "split", parent: INITIATIVE, children: [{ slug: "extra", title: "Extra", requirements: ["req.md#R3"] }] }]), /already split; add parts to it through the propose_design/);
});

test("a slice plan takes an added part only with its design, and the scope's proposal replaces the pending proposals inside it", async (context) => {
  const root = await project(context);
  await writeOverview(root, `${PLANS}/audit`, ["audit-read", "audit-export"]);
  await update(root, [{ op: "propose_design", slug: "audit", operations: auditRevision }]);
  const extra = { slug: "extra", title: "Extra reports", requirements: ["req.md#R3"] };
  const widen = { op: "set_requirements", slug: INITIATIVE, requirements: ["req.md#R1", "req.md#R2", "req.md#R3"] };
  await assert.rejects(update(root, [{ op: "propose_design", slug: INITIATIVE, operations: [widen, { op: "split", parent: INITIATIVE, children: [extra] }] }]), /is a slice plan, so each part added to it takes accept_design/);
  await writeFile(path.join(root, "test", "extra.test.mjs"), "// frozen extra test\n");
  await mkdir(path.join(root, PLANS, "extra"), { recursive: true });
  await writeFile(path.join(root, PLANS, "extra", "slice.md"), "# Extra reports\n\n## Contract\n1. Extra reports download.\n");
  await update(root, [{ op: "propose_design", slug: INITIATIVE, operations: [widen, { op: "split", parent: INITIATIVE, children: [extra] }, { op: "set_dependencies", slug: "extra", dependencies: ["download"] }, { op: "accept_design", slug: "extra", frozenTests: ["test/extra.test.mjs"], review: "none" }] }]);
  const accepted = await update(root, [{ op: "accept_proposal", slug: INITIATIVE, reviewRequired: [] }]);
  assert.equal(accepted.record.slices.extra.parent, INITIATIVE);
  assert.deepEqual(accepted.record.slices.extra.dependencies, ["download"]);
  assert.ok(accepted.record.slices.download.design, "the parts already planned keep their designs");
  assert.equal(accepted.record.proposals, undefined, "the pending proposal of audit is replaced");
  assert.deepEqual(accepted.record.history.at(-1).replacedProposals, ["audit"]);
});

test("a coverage refusal names the requirements on each side and says how to add newly approved ones", async (context) => {
  const root = await project(context);
  await writeOverview(root, `${PLANS}/audit`, ["audit-read", "audit-export"]);
  const unlisted = await update(root, [{ op: "propose_design", slug: "audit", operations: auditRevision.slice(1) }]).then(() => assert.fail("the proposal was recorded"), (error) => error);
  assert.equal(unlisted.code, "invalid_initiative");
  assert.match(unlisted.message, /Incomplete child coverage of audit: its parts cite req\.md#R3, which audit does not list\. To add newly approved requirements, put set_requirements \{ slug: "audit", requirements \} in this propose_design/);
  assert.deepEqual(unlisted.coverage, { slug: "audit", unlisted: ["req.md#R3"], untaken: [] });
  const untaken = await update(root, [{ op: "propose_design", slug: INITIATIVE, operations: [{ op: "set_requirements", slug: INITIATIVE, requirements: ["req.md#R1", "req.md#R2", "req.md#R3"] }] }]).then(() => assert.fail("the proposal was recorded"), (error) => error);
  assert.match(untaken.message, /Incomplete child coverage of reports: reports lists req\.md#R3, which no part takes\. Give each requirement reports lists to one of its parts, or leave it out with set_requirements\./);
  assert.deepEqual(untaken.coverage, { slug: INITIATIVE, unlisted: [], untaken: ["req.md#R3"] });
  await update(root, [{ op: "propose_design", slug: "audit", operations: auditRevision }]);
});
