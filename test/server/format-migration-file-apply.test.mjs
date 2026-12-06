import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { CONFORMING, PATHS, REQUIREMENT } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditContent, auditProposal, entryFor, listedTools, readRun, runCheckout, runFor, waitFor } from "./fixtures/format-migration-runs.mjs";

// A format migration run applies each file, with the files linked to it, as soon as it is ready, asks only about the files with open points,
// and a failure holds back only its own file, so a run can end partly applied.

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const UNANCHORED = REQUIREMENT.replace('<a id="2"></a>\n', "");
const RECOMMENDATION = "Leave it unknown until the team decides.";
const ASKED_AGAIN = "The run asked again after the person answered.";
const repairProposal = (run) => ({ run, type: "requirements", source: PATHS.requirements, target: PATHS.requirements, content: REQUIREMENT, summary: "Adds the anchor of section 2.", leftovers: [] });
const migrationOf = (record, file) => record.migrations.find((migration) => migration.source.path === file);
const artifactOf = (record, file) => record.set.artifacts.find((artifact) => artifact.path === file);
const read = (root, file) => readFile(path.join(root, file), "utf8");

/** A project whose run holds the unanchored requirement file, which applies without a question, and the audit file, whose unknown values ask. */
async function mixed(context) {
  const { root, call, hosts } = await runCheckout(context, { ...CONFORMING, [PATHS.requirements]: UNANCHORED, [AUDIT]: AUDIT_SOURCE });
  const run = await runFor(call, PATHS.requirements);
  assert.equal(await runFor(call, AUDIT), run, "both requirement files are one set, so one run holds them");
  return { root, call, hosts, run };
}

async function proposeBoth(call, run) {
  const repaired = await call("propose_migration", repairProposal(run));
  assert.equal(repaired.refused, false, repaired.text);
  const bare = await call("propose_migration", auditProposal(run));
  assert.equal(bare.value?.code, "migration_unsettled", bare.text);
  const asked = bare.value.points.map((point) => ({ point, recommendation: RECOMMENDATION }));
  const proposed = await call("propose_migration", auditProposal(run, { asked }));
  assert.equal(proposed.refused, false, proposed.text);
  return { repair: repaired.value.migration, audit: proposed.value.migration };
}

const answersFor = (points) => Object.fromEntries(points.map((point) => [point.id, { choice: "value", value: "unknown", by: { name: "Ada", email: null, checkout: "here" }, at: new Date().toISOString() }]));

async function answer(root, run, points) {
  const { answerMigrationRun } = await import("../../dist/server/workflow/migration-runs.mjs");
  await answerMigrationRun(root, run, answersFor(points));
}

test("clauses 2, 3, 4, 7, 8: finishing applies the file without a question at once, asks only about the file with open points, and shows which file applied", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  const { repair, audit } = await proposeBoth(call, run);
  const finished = await call("finish_migration_run", { run });
  assert.equal(finished.refused, false, finished.text);
  const record = await readRun(call, run);
  assert.equal(record.status, "asking");
  assert.equal(await read(root, PATHS.requirements), REQUIREMENT, "the file without a question applied without waiting for the answer");
  assert.equal(await read(root, AUDIT), AUDIT_SOURCE, "the file with open points waits for the answer");
  assert.ok(record.question.points.length > 0);
  assert.ok(record.question.points.every((point) => point.artifact.path === AUDIT), "the question names only the file with open points");
  const applied = migrationOf(record, PATHS.requirements);
  assert.equal(applied.group, repair.id, "a migration that shares no artifact with another is a group of its own");
  assert.equal(applied.outcome?.status, "applied");
  assert.equal(typeof applied.outcome.at, "string");
  const waiting = migrationOf(record, AUDIT);
  assert.equal(waiting.group, audit.id);
  assert.equal(waiting.outcome, null, "a migration that waits has no outcome");
  assert.equal(artifactOf(record, PATHS.requirements).outcome?.status, "applied");
  assert.equal(artifactOf(record, PATHS.requirements).outcome.migration, repair.id);
  assert.equal(artifactOf(record, AUDIT).outcome, null);
  assert.equal(record.result.length, 1, "the result lists the applied migration while the run asks");
  assert.equal(record.result[0].migration, repair.id);
  assert.equal(typeof record.result[0].at, "string");
  const entry = await entryFor(call, PATHS.requirements);
  assert.equal(entry.conforms, true);
  assert.equal(entry.migration, null, "no run holds the applied file at its new version");
});

test("clauses 4, 5: a file that changed since its proposal fails alone, and the run still asks about the other file", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  await proposeBoth(call, run);
  const changed = UNANCHORED.replace("Clients give up on the first dropped connection.", "Clients give up on the first dropped connection, every time.");
  await writeFile(path.join(root, PATHS.requirements), changed);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const record = await readRun(call, run);
  assert.equal(record.status, "asking", "the failed file holds back nothing else");
  const failed = migrationOf(record, PATHS.requirements);
  assert.equal(failed.outcome?.status, "failed");
  assert.ok(failed.outcome.reason.includes(PATHS.requirements), failed.outcome.reason);
  assert.equal(artifactOf(record, PATHS.requirements).outcome?.status, "failed");
  assert.equal(await read(root, PATHS.requirements), changed, "the failed file is not written");
  assert.deepEqual(record.result, [], "nothing applied yet");
});

test("clauses 7, 10, 15: once the answer is in, the run applies the rest, refuses a proposal of a file that applied, and ends applied", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  const { repair, audit } = await proposeBoth(call, run);
  await call("finish_migration_run", { run });
  await answer(root, run, audit.points);
  assert.equal((await readRun(call, run)).status, "continuing");
  const again = await call("propose_migration", repairProposal(run));
  assert.equal(again.value?.code, "migration_applied", again.text);
  assert.equal(again.value.id ?? again.value.migration, repair.id, "the refusal names the migration that applied");
  const finished = await call("finish_migration_run", { run });
  assert.equal(finished.refused, false, finished.text);
  const record = await readRun(call, run);
  assert.equal(record.status, "applied");
  assert.equal(record.failure, null);
  assert.deepEqual(record.result.map((entry) => entry.migration), [repair.id, audit.id], "the result lists each migration in the order it applied");
  assert.notEqual(await read(root, AUDIT), AUDIT_SOURCE);
});

test("clauses 9, 15, 16: a partly answered file keeps asking, a file whose continuation finds a point the person was not asked fails alone, and the run ends partly applied", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  const { audit } = await proposeBoth(call, run);
  await call("finish_migration_run", { run });
  await answer(root, run, audit.points.slice(1));
  assert.equal((await readRun(call, run)).status, "asking", "a file with an open point keeps asking");
  await answer(root, run, audit.points.slice(0, 1));
  assert.equal((await readRun(call, run)).status, "continuing", "the file's last answer continues it");
  const leftovers = [{ statement: "Administrators change settings that nobody can trace.", home: "Problem" }];
  const bare = await call("propose_migration", auditProposal(run, { content: auditContent({ problem: "unknown" }), leftovers }));
  assert.equal(bare.value?.code, "migration_unsettled", bare.text);
  const asked = bare.value.points.map((point) => ({ point, recommendation: RECOMMENDATION }));
  assert.equal((await call("propose_migration", auditProposal(run, { content: auditContent({ problem: "unknown" }), leftovers, asked }))).refused, false);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const record = await readRun(call, run);
  assert.equal(record.status, "partly-applied");
  assert.equal(migrationOf(record, AUDIT).outcome?.reason, ASKED_AGAIN);
  assert.equal(record.failure?.reason, ASKED_AGAIN, "the one failed file's reason is the run's");
  assert.equal(await read(root, PATHS.requirements), REQUIREMENT, "the applied file stays applied");
  assert.equal(await read(root, AUDIT), AUDIT_SOURCE);
  assert.equal((await call("finish_migration_run", { run })).value?.code, "migration_run_closed", "a partly applied run has ended");
});

test("clauses 11, 15, 17: failing named files fails only them and finishes the rest, and check_artifacts reports the failed file's own reason", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  assert.equal((await call("propose_migration", repairProposal(run))).refused, false);
  const outside = await call("fail_migration_run", { run, reason: "No.", artifacts: ["docs/requirements/none.md"] });
  assert.equal(outside.value?.code, "invalid_input", "a file outside the run's set is refused");
  const failed = await call("fail_migration_run", { run, reason: "The audit file mixes two decisions.", artifacts: [AUDIT] });
  assert.equal(failed.refused, false, failed.text);
  const record = await readRun(call, run);
  assert.equal(record.status, "partly-applied");
  assert.equal(artifactOf(record, AUDIT).outcome?.status, "failed");
  assert.equal(artifactOf(record, AUDIT).outcome.migration, null, "a file without a proposal fails without a migration");
  assert.equal(artifactOf(record, AUDIT).outcome.reason, "The audit file mixes two decisions.");
  assert.equal(record.failure?.reason, "The audit file mixes two decisions.");
  assert.equal(await read(root, PATHS.requirements), REQUIREMENT);
  assert.equal(await read(root, AUDIT), AUDIT_SOURCE);
  const entry = await entryFor(call, AUDIT);
  assert.deepEqual(entry.migration, { run, status: "failed", reason: "The audit file mixes two decisions." });
});

test("clause 11: failing named files while others still lack a proposal keeps the run open", { skip: posixOnly }, async (context) => {
  const { call, run } = await mixed(context);
  assert.equal((await call("fail_migration_run", { run, reason: "The audit file mixes two decisions.", artifacts: [AUDIT] })).refused, false);
  const record = await readRun(call, run);
  assert.ok(["starting", "running"].includes(record.status), record.status);
  assert.equal(artifactOf(record, AUDIT).outcome?.status, "failed");
  const incomplete = await call("finish_migration_run", { run });
  assert.equal(incomplete.value?.code, "migration_run_incomplete");
  assert.deepEqual(incomplete.value.artifacts.map((artifact) => artifact.path), [PATHS.requirements], "only the file without a proposal or an outcome is missing");
  const late = await call("propose_migration", auditProposal(run));
  assert.equal(late.value?.code, "migration_failed", "a file that failed in the run takes no proposal");
});

test("clauses 12, 15, 16: failing an asking run without naming files fails every file that has not applied and keeps the applied one", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  await proposeBoth(call, run);
  await call("finish_migration_run", { run });
  assert.equal((await call("fail_migration_run", { run, reason: "The team withdrew the audit file." })).refused, false);
  const record = await readRun(call, run);
  assert.equal(record.status, "partly-applied");
  assert.equal(migrationOf(record, AUDIT).outcome?.reason, "The team withdrew the audit file.");
  assert.equal(migrationOf(record, PATHS.requirements).outcome?.status, "applied");
  assert.equal(await read(root, PATHS.requirements), REQUIREMENT);
});

test("clause 16: a run whose files failed with different reasons names each file with its reason", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  await proposeBoth(call, run);
  await writeFile(path.join(root, PATHS.requirements), `${UNANCHORED}\nA later line.\n`);
  await call("finish_migration_run", { run });
  assert.equal((await call("fail_migration_run", { run, reason: "The team withdrew the audit file." })).refused, false);
  const record = await readRun(call, run);
  assert.equal(record.status, "failed", "a run where no file applied failed");
  const stale = migrationOf(record, PATHS.requirements).outcome.reason;
  assert.equal(record.failure.reason, `${AUDIT}: The team withdrew the audit file. ${PATHS.requirements}: ${stale}`, "each failed file in set order, by its name, with its reason");
});

test("clause 13: a run that a newer version of its asking file supersedes fails only that file and keeps the applied one", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  await proposeBoth(call, run);
  await call("finish_migration_run", { run });
  await writeFile(path.join(root, AUDIT), AUDIT_SOURCE.replace("## Context", "## Background"));
  await call("check_artifacts", {});
  const record = await waitFor(async () => {
    const current = await readRun(call, run);
    return current.status === "asking" ? null : current;
  }, { what: "the superseded run to end" });
  assert.equal(record.status, "partly-applied");
  assert.equal(migrationOf(record, AUDIT).outcome?.status, "failed");
  assert.equal(await read(root, PATHS.requirements), REQUIREMENT);
});

test("clause 14: a session that ends with a file unproposed fails that file with the session's reason and applies the proposed one", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  assert.equal((await call("propose_migration", repairProposal(run))).refused, false);
  const { sessionEnded } = await import("../../dist/server/workflow/migration-runs.mjs");
  await sessionEnded(root, run, { reason: "The host exited with code 1." });
  const record = await readRun(call, run);
  assert.equal(record.status, "partly-applied");
  assert.equal(await read(root, PATHS.requirements), REQUIREMENT);
  const outcome = artifactOf(record, AUDIT).outcome;
  assert.equal(outcome?.status, "failed");
  assert.ok(outcome.reason.startsWith("The run's session ended before the run finished: "), outcome.reason);
  assert.ok(outcome.reason.includes("The host exited with code 1."), outcome.reason);
});

test("clause 18: a partly applied run runs again for the files that did not apply", { skip: posixOnly }, async (context) => {
  const { root, call, run } = await mixed(context);
  assert.equal((await call("propose_migration", repairProposal(run))).refused, false);
  assert.equal((await call("fail_migration_run", { run, reason: "The audit file mixes two decisions.", artifacts: [AUDIT] })).refused, false);
  const { rerunMigration } = await import("../../dist/server/workflow/migration-runs.mjs");
  const { run: next } = await rerunMigration(root, run, { name: "Ada", email: "ada@example.invalid" });
  assert.notEqual(next.id, run);
  assert.equal(next.cause, "rerun");
  assert.deepEqual(next.set.artifacts.map((artifact) => artifact.path), [AUDIT], "the applied file is not run again");
});

test("clause 19: the run tools describe file-by-file apply, and fail_migration_run takes the files that fail", async (context) => {
  const { root } = await runCheckout(context);
  const tools = await listedTools(context, root);
  for (const name of ["finish_migration_run", "fail_migration_run", "propose_migration"]) {
    assert.doesNotMatch(tools[name].description, /or none|applies all the run's|whole run/i, name);
  }
  assert.match(tools.finish_migration_run.description, /partly-applied/);
  const artifacts = tools.fail_migration_run.inputSchema.properties.artifacts;
  assert.equal(artifacts?.type, "array");
  assert.equal(artifacts.minItems, 1);
  assert.equal(artifacts.maxItems, 200);
});
