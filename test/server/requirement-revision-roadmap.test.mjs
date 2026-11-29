import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { finished, finishedProject, requirementFile, roadmapOperation } from "./fixtures/shipped-work.mjs";

// A scope with done parts takes a new part for newly approved requirements, which its roadmap entry holds first; its done parts keep their records.
const KEPT = ["status", "design", "requirements", "dependencies", "parent", "title"];
const keptOf = (record, slug) => JSON.stringify(Object.fromEntries(KEPT.map((key) => [key, record.slices[slug][key] ?? null])));
const ALL = ["docs/requirements/reports.md#1", "docs/requirements/reports.md#2", "docs/requirements/reports.md#3"];

const update = async (call, operations) => {
  const current = await call("get_initiative", { initiative: "reports" });
  return call("update_initiative", { initiative: "reports", expectedRevision: current.value.revision, operations });
};
const read = async (call) => (await call("get_initiative", { initiative: "reports" })).value;

const proposal = { op: "propose_design", slug: "root", operations: [
  { op: "set_requirements", slug: "root", requirements: ALL },
  { op: "split", parent: "root", children: [{ slug: "export", title: "Export reports", outcome: "Reports export.", requirements: ["reports.md§3"] }] },
  { op: "set_dependencies", slug: "export", dependencies: ["download", "audit"] },
  { op: "accept_design", slug: "export", frozenTests: ["test/export.test.mjs"], review: "none" }
] };

async function exportProject(context) {
  const setup = await finishedProject(context);
  await writeFile(path.join(setup.root, "docs/requirements/reports.md"), requirementFile("Reports", ["Download", "Audit", "Export"]));
  await mkdir(path.join(setup.root, "docs/plans/reports/export"), { recursive: true });
  await writeFile(path.join(setup.root, "docs/plans/reports/export/slice.md"), "# Export reports\n\n## Contract\n\n1. Exporting a report writes it as CSV.\n\n## Changes\n\n- add `src/export.mjs`: export writes CSV (§1)\n");
  await mkdir(path.join(setup.root, "test"), { recursive: true });
  await writeFile(path.join(setup.root, "test/export.test.mjs"), "import test from \"node:test\";\ntest(\"exports a report\", () => {});\n");
  assert.equal((await update(setup.call, [{ op: "claim", slug: "root" }])).error, null);
  return setup;
}

test("a scope with done parts takes a new part once its roadmap entry holds the newly approved requirement", async (context) => {
  const { call } = await exportProject(context);
  const refused = await update(call, [proposal]);
  assert.equal(refused.value?.code, "roadmap_requirements", refused.text || refused.error?.message);
  assert.deepEqual(refused.value.gained, ["docs/requirements/reports.md#3"]);
  assert.equal((await roadmapOperation(call, { op: "update_initiative", id: "reports", requirements: ALL })).error, null);
  const before = (await read(call)).record;
  const proposed = await update(call, [proposal]);
  assert.equal(proposed.error, null, proposed.error?.message);
  const accepted = await update(call, [{ op: "accept_proposal", slug: "root", reviewRequired: [] }]);
  assert.equal(accepted.error, null, accepted.error?.message);
  const after = (await read(call)).record;
  assert.deepEqual(after.slices.root.requirements, ALL);
  assert.equal(after.slices.export.status, "not-started");
  assert.deepEqual([...after.slices.export.dependencies].sort(), ["audit", "download"]);
  for (const slug of ["download", "audit"]) assert.equal(keptOf(after, slug), keptOf(before, slug), `${slug} keeps its records`);
});

test("a done slice keeps the requirements it was verified against", async (context) => {
  const { call } = await exportProject(context);
  const refused = await update(call, [{ op: "propose_design", slug: "root", operations: [{ op: "set_requirements", slug: "download", requirements: ["reports.md§3"] }] }]);
  assert.equal(refused.value?.code, "validation_failed");
  assert.match(refused.error?.message ?? refused.text, /download is done, so it keeps the requirements it was verified against/);
});

test("a requirement dropped from the root must be off its roadmap entry first", async (context) => {
  const { call } = await finishedProject(context, "reports", { ...finished(), audit: { ...finished().audit, status: "not-started", dependencies: [] } });
  assert.equal((await roadmapOperation(call, { op: "update_initiative", id: "reports", requirements: ALL })).error, null);
  assert.equal((await update(call, [{ op: "claim", slug: "root" }])).error, null);
  const replace = { op: "propose_design", slug: "root", operations: [
    { op: "set_requirements", slug: "root", requirements: [ALL[0], ALL[2]] },
    { op: "set_requirements", slug: "audit", requirements: [ALL[2]] }
  ] };
  const refused = await update(call, [replace]);
  assert.equal(refused.value?.code, "roadmap_requirements", refused.error?.message);
  assert.deepEqual(refused.value.dropped, [ALL[1]]);
  assert.equal((await roadmapOperation(call, { op: "update_initiative", id: "reports", requirements: [ALL[0], ALL[2]] })).error, null);
  const proposed = await update(call, [replace]);
  assert.equal(proposed.error, null, proposed.error?.message);
});
