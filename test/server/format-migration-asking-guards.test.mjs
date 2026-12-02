import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditContent, auditProposal, readRun, runCheckout, runFor } from "./fixtures/format-migration-runs.mjs";
import { actionOf, apply, listing, pageSession, startActionReview } from "./fixtures/review-actions.mjs";
import { settled } from "./fixtures/wait.mjs";

// A continuing format migration run that fail_migration_run fails, or whose session ended, settles its groups as clauses 22 and 23 say.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-asking-guards-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const RECOMMENDATION = "Leave it unknown until the team decides.";
const PATTERN = "Event-driven";
const BILLING = "docs/requirements/billing.md";
const BILLING_SOURCE = AUDIT_SOURCE.replace("# Audit log", "# Billing log");
const billingProposal = (run) => ({ ...auditProposal(run), source: BILLING, target: BILLING, content: auditContent().replace("# Audit log", "# Billing log") });
const migrationOf = (record, file) => record.migrations.find((migration) => migration.source.path === file);
const launchRecord = async (hosts, id) => JSON.parse(await readFile(path.join(hosts.app, "launches", id, "launch.json"), "utf8"));

async function served(context) {
  const { root, call, hosts } = await runCheckout(context, { ...CONFORMING, [AUDIT]: AUDIT_SOURCE, [BILLING]: BILLING_SOURCE });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const { review, base, opened } = await startActionReview(context, root);
  const headers = await pageSession(review, opened);
  const target = (run) => `migration-run:${run}`;
  const act = async (run, id, input) => {
    const listed = await listing(base, target(run), headers);
    assert.equal(listed.status, 200, listed.text);
    const action = actionOf(listed, id);
    assert.ok(action, `the run lists ${id}`);
    return apply(base, { action: id, target: target(run), input, revision: action.revision, confirmed: true }, headers);
  };
  return { root, call, hosts, act };
}

async function proposeAsked(call, proposal) {
  const bare = await call("propose_migration", proposal);
  assert.equal(bare.value?.code, "migration_unsettled", bare.text);
  const asked = bare.value.points.map((point) => ({ point, recommendation: point.kind === "leftover" ? "Problem" : point.kind === "unknown" && point.field === "Pattern" ? PATTERN : RECOMMENDATION }));
  const proposed = await call("propose_migration", { ...proposal, asked });
  assert.equal(proposed.refused, false, proposed.text);
}

// A run that asks about the audit file and the billing file, each a group of its own.
async function bothAsking(call) {
  const run = await runFor(call, AUDIT);
  await proposeAsked(call, auditProposal(run));
  await proposeAsked(call, billingProposal(run));
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "asking");
  return run;
}

test("fail_migration_run without artifacts on a continuing run fails every group without an outcome, the asking one included", { skip: posixOnly }, async (context) => {
  const { call, act } = await served(context);
  const run = await bothAsking(call);
  assert.equal((await act(run, "migration-run.accept", { migration: migrationOf(await readRun(call, run), AUDIT).id })).status, 200);
  assert.equal((await readRun(call, run)).status, "continuing");
  const failed = await call("fail_migration_run", { run, reason: "The session gave up." });
  assert.equal(failed.refused, false, failed.text);
  const record = await readRun(call, run);
  assert.equal(record.status, "failed");
  assert.equal(migrationOf(record, AUDIT).outcome?.status, "failed");
  assert.equal(migrationOf(record, BILLING).outcome?.status, "failed");
});

test("a continuing run whose session the check finds ended applies the continuing file that needs no new proposal and keeps the asking file asked", { skip: posixOnly }, async (context) => {
  const { root, call, hosts, act } = await served(context);
  const run = await bothAsking(call);
  assert.equal((await act(run, "migration-run.accept", { migration: migrationOf(await readRun(call, run), AUDIT).id })).status, 200);
  const continuing = await readRun(call, run);
  assert.equal(continuing.status, "continuing");
  assert.ok(continuing.launch?.id, "the continuation runs in the run's session");
  // The session's supervisor and host end without reporting it, after the continuation's lease passed.
  const launch = await launchRecord(hosts, continuing.launch.id);
  for (const pid of [launch.runs.at(-1).supervisorPid, launch.runs.at(-1).hostPid]) try { process.kill(pid, "SIGKILL"); } catch {}
  const { readRun: storedRun, writeRun } = await import("../../dist/server/workflow/migration-runs.mjs");
  const stored = await storedRun(root, run);
  await writeRun(root, { ...stored, continuingAt: new Date(Date.now() - 10 * 60000).toISOString() });
  // The check finds the session ended once its launch record says so.
  const record = await settled(async () => {
    await call("check_artifacts", {});
    return readRun(call, run);
  }, (value) => value.status !== "continuing");
  assert.equal(migrationOf(record, AUDIT).outcome?.status, "applied", JSON.stringify(migrationOf(record, AUDIT).outcome));
  assert.notEqual(await readFile(path.join(root, AUDIT), "utf8"), AUDIT_SOURCE);
  assert.equal(migrationOf(record, BILLING).outcome, null, "the asking file is not failed");
  assert.equal(record.status, "asking");
  assert.equal(await readFile(path.join(root, BILLING), "utf8"), BILLING_SOURCE);
});

test("an orphan check that read a continuing run before an answer continued it again leaves the new continuation alone", { skip: posixOnly }, async (context) => {
  const { root, call, hosts, act } = await served(context);
  const run = await bothAsking(call);
  assert.equal((await act(run, "migration-run.accept", { migration: migrationOf(await readRun(call, run), AUDIT).id })).status, 200);
  const continuing = await readRun(call, run);
  assert.equal(continuing.status, "continuing");
  // The session ends without reporting it, and the check reads the run once the continuation's lease passed.
  const launch = await launchRecord(hosts, continuing.launch.id);
  for (const pid of [launch.runs.at(-1).supervisorPid, launch.runs.at(-1).hostPid]) try { process.kill(pid, "SIGKILL"); } catch {}
  const { launchEndReason } = await import("../../dist/server/session/launched-sessions.mjs");
  await settled(() => launchEndReason({ id: continuing.launch.id }), (value) => value !== null);
  const { readRun: storedRun, writeRun, failOrphanedRuns } = await import("../../dist/server/workflow/migration-runs.mjs");
  const read = { ...(await storedRun(root, run)), continuingAt: new Date(Date.now() - 10 * 60000).toISOString() };
  // Before the check takes the run's lock, an answer continues the run again in the same launch.
  const fresh = { ...(await storedRun(root, run)), continuingAt: new Date().toISOString() };
  await writeRun(root, fresh);
  await failOrphanedRuns(root, [read]);
  assert.deepEqual(await storedRun(root, run), fresh, "the ended session's check fails nothing");
  await failOrphanedRuns(root, [{ ...read, launch: null }]);
  assert.deepEqual(await storedRun(root, run), fresh, "a check that found no continuation fails nothing");
});
