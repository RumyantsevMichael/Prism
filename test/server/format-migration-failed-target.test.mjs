import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { CONFORMING, checked, entryOf, read } from "./fixtures/artifact-formats.mjs";
import { auditContent, readRun, runCheckout, waitFor } from "./fixtures/format-migration-runs.mjs";

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;

// A set artifact that fails in a format migration run fails every group that writes, removes, or takes text from it,
// so a failed target keeps its text and the separate source migrated into it stays, and a failed target takes no proposal of another source.

const EXTRA = "docs/requirements/extra.md";
const AUDIT = "docs/requirements/audit.md";
const HEADER = "# Audit log\n\nStatus: Draft\nCreated: 2026-08-01\nApproved: n/a\n";
const PROBLEM = "Administrators change settings that nobody can trace.";
const EXTRA_SOURCE = `${HEADER}\n## Context\n\n${PROBLEM}\n\n## 1\n\nThe system shall record every administrative action.\n`;
const AUDIT_SOURCE = `${HEADER}\n## Context\n\n${PROBLEM}\n`;
const REMOVE = { point: { kind: "remove-source" }, recommendation: "Remove it, since its statements now live in the audit log." };
const exists = (root, file) => stat(path.join(root, file)).then(() => true, () => false);
const outcomeOf = (record, file) => record.set.artifacts.find((artifact) => artifact.path === file).outcome;

/** A run whose set holds extra.md and audit.md, with no proposal yet: { root, call, run }. */
async function mergingRun(context) {
  const { root, call } = await runCheckout(context, { ...CONFORMING, [EXTRA]: EXTRA_SOURCE, [AUDIT]: AUDIT_SOURCE });
  const run = (await waitFor(async () => entryOf(await checked(call, [EXTRA]), EXTRA)?.migration ?? null, { what: "the run" })).run;
  return { root, call, run };
}

/** Propose extra.md into audit.md, asking every point that the proposal must settle or ask. */
async function proposeIntoAudit(call, run) {
  let args = { run, type: "requirements", source: EXTRA, target: AUDIT, content: auditContent({ problem: PROBLEM }), summary: "Merges the extra file into the audit log.", leftovers: [], asked: [REMOVE] };
  let proposed = await call("propose_migration", args);
  if (proposed.value?.code === "migration_unsettled") {
    const more = proposed.value.points.filter((point) => point.kind !== "remove-source").map((point) => ({ point, recommendation: "Leave it unknown." }));
    args = { ...args, asked: [...args.asked, ...more] };
    proposed = await call("propose_migration", args);
  }
  return proposed;
}

async function assertNothingApplied(root, record) {
  assert.equal(record.status, "failed", JSON.stringify({ status: record.status, failure: record.failure }));
  assert.equal(record.migrations[0].outcome?.status, "failed");
  assert.equal(outcomeOf(record, EXTRA)?.status, "failed");
  assert.equal(outcomeOf(record, AUDIT)?.status, "failed");
  assert.equal(await read(root, AUDIT), AUDIT_SOURCE, "the failed audit log keeps its text");
  assert.equal(await exists(root, EXTRA), true, "the separate source migrated into the failed audit log stays");
}

test("failing the target of another proposal fails that proposal's group too", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mergingRun(context);
  const proposed = await proposeIntoAudit(call, run);
  assert.equal(proposed.refused, false, proposed.text);
  const failed = await call("fail_migration_run", { run, reason: "The audit log cannot be migrated.", artifacts: [AUDIT] });
  assert.equal(failed.refused, false, failed.text);
  await assertNothingApplied(root, await readRun(call, run));
});

test("a run's session that ends with a target unproposed fails the group that writes it", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mergingRun(context);
  const proposed = await proposeIntoAudit(call, run);
  assert.equal(proposed.refused, false, proposed.text);
  const { sessionEnded } = await import("../../dist/server/workflow/migration-runs.mjs");
  await sessionEnded(root, run, { reason: "The host exited with code 1." });
  await assertNothingApplied(root, await readRun(call, run));
});

test("a target that already failed in the run takes no proposal of another source", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mergingRun(context);
  const failed = await call("fail_migration_run", { run, reason: "The audit log cannot be migrated.", artifacts: [AUDIT] });
  assert.equal(failed.refused, false, failed.text);
  const proposed = await proposeIntoAudit(call, run);
  assert.equal(proposed.value?.code, "migration_failed", proposed.text);
  assert.equal(proposed.value.run, run);
  assert.equal(proposed.value.path, AUDIT);
  assert.equal((await readRun(call, run)).migrations.length, 0);
  assert.equal(await read(root, AUDIT), AUDIT_SOURCE);
});
