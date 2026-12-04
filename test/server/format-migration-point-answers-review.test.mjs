import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditContent, auditProposal, readRun, runCheckout, runFor } from "./fixtures/format-migration-runs.mjs";
import { actionOf, apply, get, listing, pageSession, startActionReview } from "./fixtures/review-actions.mjs";

// Attention counts only the points of a format migration run that still wait for an answer, and keeps the run a question while a file of it
// continues and another still asks; the run's page data says which points are open, which answer replaced which, and which file continues.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-point-answers-review-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const RECOMMENDATION = "Leave it unknown until the team decides.";
const BILLING = "docs/requirements/billing.md";
const BILLING_SOURCE = AUDIT_SOURCE.replace("# Audit log", "# Billing log");
const billingProposal = (run, extra = {}) => ({ ...auditProposal(run), source: BILLING, target: BILLING, content: auditContent().replace("# Audit log", "# Billing log"), ...extra });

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
  const questions = async () => (await get(base, "api/entity?ref=attention:questions", headers)).json.data.filter.items.map((entry) => entry.item);
  const view = async (run) => (await get(base, `api/entity?ref=${encodeURIComponent(`migration-run:${run}`)}`, headers)).json.data;
  const act = async (run, id, input) => {
    const action = actionOf(await listing(base, `migration-run:${run}`, headers), id);
    assert.ok(action, id);
    return apply(base, { action: id, target: `migration-run:${run}`, input, revision: action.revision, confirmed: true }, headers);
  };
  const run = await runFor(call, AUDIT);
  for (const proposal of [auditProposal(run), billingProposal(run)]) {
    const bare = await call("propose_migration", proposal);
    const asked = bare.value.points.map((point) => ({ point, recommendation: RECOMMENDATION }));
    assert.equal((await call("propose_migration", { ...proposal, asked })).refused, false);
  }
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const record = await readRun(call, run);
  assert.equal(record.status, "asking");
  const pointsOf = (file) => record.migrations.find((migration) => migration.source.path === file).points.filter((point) => point.asked);
  return { call, questions, view, act, run, record, audit: pointsOf(AUDIT), billing: pointsOf(BILLING) };
}

test("clause 25: Attention counts only the open points, and keeps the run a question while one file continues and another asks", { skip: posixOnly }, async (context) => {
  const { call, questions, act, run, record, audit, billing } = await served(context);
  const total = audit.length + billing.length;
  assert.equal((await act(run, "migration-run.answer", { [audit[0].id]: "unknown" })).status, 200);
  let item = (await questions()).find((entry) => entry.type === "migration-question" && entry.run === run);
  assert.ok(item, "the run is still a question");
  assert.equal(item.points, total - 1, "the answered point is no longer counted");
  const byPath = (entry) => Object.fromEntries(entry.asking.map((file) => [file.path, file.points]));
  assert.deepEqual(byPath(item), { [AUDIT]: audit.length - 1, [BILLING]: billing.length });
  const auditId = record.migrations.find((migration) => migration.source.path === AUDIT).id;
  assert.equal((await act(run, "migration-run.accept", { migration: auditId })).status, 200);
  assert.equal((await readRun(call, run)).status, "continuing");
  item = (await questions()).find((entry) => entry.type === "migration-question" && entry.run === run);
  assert.ok(item, "a continuing run with an open point is still a question");
  assert.equal(item.points, billing.length);
  assert.deepEqual(item.asking.map((file) => file.path), [BILLING], "only the file with open points is listed");
  for (const point of billing) assert.equal((await act(run, "migration-run.answer", { [point.id]: "unknown" })).status, 200);
  assert.equal((await questions()).some((entry) => entry.type === "migration-question" && entry.run === run), false, "a run with no open point is no question");
});

test("clause 26: the run's page data marks each open point, each replaced answer, each continuing file, and counts the open points", { skip: posixOnly }, async (context) => {
  const { view, act, run, audit, billing } = await served(context);
  assert.equal((await act(run, "migration-run.answer", { [audit[0].id]: "unknown" })).status, 200);
  assert.equal((await act(run, "migration-run.answer", { [audit[0].id]: "Retained for a year." })).status, 200);
  let data = await view(run);
  assert.equal(data.open, audit.length + billing.length - 1);
  const auditView = data.migrations.find((migration) => migration.source.path === AUDIT);
  const answered = auditView.points.find((point) => point.id === audit[0].id);
  assert.equal(answered.open, false);
  assert.equal(answered.answer.value, "Retained for a year.");
  assert.equal(answered.history.length, 1, "the replaced answer is listed with the point");
  assert.equal(answered.history[0].value, "unknown");
  assert.equal(typeof answered.history[0].replacedAt, "string");
  assert.ok(auditView.points.filter((point) => point.asked && point.id !== audit[0].id).every((point) => point.open === true && point.history.length === 0));
  assert.equal(auditView.continuingAt, null);
  assert.equal((await act(run, "migration-run.accept", { migration: auditView.id })).status, 200);
  data = await view(run);
  const continuing = data.migrations.find((migration) => migration.source.path === AUDIT);
  assert.equal(typeof continuing.continuingAt, "string");
  assert.ok(continuing.points.filter((point) => point.asked).every((point) => point.open === false), "a continuing file has no open point");
  assert.equal(data.open, billing.length);
});
