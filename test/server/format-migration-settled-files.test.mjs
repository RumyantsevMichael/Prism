import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { CONFORMING, PATHS, REQUIREMENT } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditProposal, entryFor, readRun, runCheckout, runFor, waitFor } from "./fixtures/format-migration-runs.mjs";

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;

// A file that already applied or failed in a format migration run is settled there:
// its newer version neither ends the run nor fails the run's other files, while a newer version of a file that is still waiting ends the run.

const UNANCHORED = REQUIREMENT.replace('<a id="2"></a>\n', "");
const SUPERSEDED = "An artifact of the run changed into a newer version that breaks its format, so a new run migrates that version: ";
const artifactOf = (record, file) => record.set.artifacts.find((artifact) => artifact.path === file);

/** A run whose requirement file failed as stale after its proposal and that asks about the audit file: { root, call, run }. */
async function staleAndAsking(context) {
  const { root, call } = await runCheckout(context, { ...CONFORMING, [PATHS.requirements]: UNANCHORED, [AUDIT]: AUDIT_SOURCE });
  const run = await runFor(call, PATHS.requirements);
  const repaired = await call("propose_migration", { run, type: "requirements", source: PATHS.requirements, target: PATHS.requirements, content: REQUIREMENT, summary: "Adds the anchor of section 2.", leftovers: [] });
  assert.equal(repaired.refused, false, repaired.text);
  const bare = await call("propose_migration", auditProposal(run));
  const asked = bare.value.points.map((point) => ({ point, recommendation: "Leave it unknown." }));
  const proposed = await call("propose_migration", auditProposal(run, { asked }));
  assert.equal(proposed.refused, false, proposed.text);
  await writeFile(path.join(root, PATHS.requirements), UNANCHORED.replace("Clients give up on the first dropped connection.", "Clients give up on the first dropped connection, every time."));
  const finished = await call("finish_migration_run", { run });
  assert.equal(finished.refused, false, finished.text);
  const record = await readRun(call, run);
  assert.equal(record.status, "asking");
  assert.equal(artifactOf(record, PATHS.requirements).outcome?.status, "failed");
  assert.equal(artifactOf(record, AUDIT).outcome, null);
  return { root, call, run };
}

test("a check after a file failed in a run leaves the run asking about its other file", { skip: posixOnly }, async (context) => {
  const { call, run } = await staleAndAsking(context);
  await entryFor(call, AUDIT);
  const after = await readRun(call, run);
  assert.equal(after.status, "asking", JSON.stringify({ status: after.status, failure: after.failure }));
  assert.equal(artifactOf(after, AUDIT).outcome, null);
  assert.equal(after.migrations.find((migration) => migration.source.path === AUDIT).outcome, null);
});

test("a newer version of a file that has no outcome yet still ends the run", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await staleAndAsking(context);
  await writeFile(path.join(root, AUDIT), AUDIT_SOURCE.replace("record every administrative action", "record every administrative action and its author"));
  const ended = await waitFor(async () => {
    await entryFor(call, AUDIT);
    const record = await readRun(call, run);
    return record.status === "asking" ? null : record;
  }, { what: "the run to end for the audit file's newer version" });
  assert.equal(ended.status, "failed");
  const audit = artifactOf(ended, AUDIT).outcome;
  assert.equal(audit?.status, "failed");
  assert.ok(audit.reason.startsWith(`${SUPERSEDED}${AUDIT}.`), audit.reason);
  assert.notEqual(artifactOf(ended, PATHS.requirements).outcome.reason, audit.reason);
});
