import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditContent, auditProposal, readRun, runCheckout, runFor } from "./fixtures/format-migration-runs.mjs";
import { actionOf, apply, get, listing, pageSession, startActionReview } from "./fixtures/review-actions.mjs";

// Attention lists each group of a format migration run that still holds an open point as its own question, counts only the points that still
// wait for an answer, and keeps a group a question while another group of the run continues.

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
  return { call, questions, act, run, record, audit: pointsOf(AUDIT), billing: pointsOf(BILLING) };
}

test("clause 25: Attention counts only the open points, one item per group, and keeps a group a question while another continues", { skip: posixOnly }, async (context) => {
  const { call, questions, act, run, record, audit, billing } = await served(context);
  const groups = async () => Object.fromEntries((await questions()).filter((entry) => entry.type === "migration-question" && entry.run === run).map((entry) => [entry.files.map((file) => file.path).join(","), entry]));
  assert.equal((await act(run, "migration-run.answer", { [audit[0].id]: "unknown" })).status, 200);
  let items = await groups();
  assert.deepEqual(Object.keys(items).sort(), [AUDIT, BILLING].sort(), "each group of the run is its own question");
  assert.equal(items[AUDIT].points, audit.length - 1, "the answered point is no longer counted");
  assert.equal(items[AUDIT].files[0].points, audit.length - 1);
  assert.equal(items[BILLING].points, billing.length);
  const auditId = record.migrations.find((migration) => migration.source.path === AUDIT).id;
  assert.equal((await act(run, "migration-run.accept", { migration: auditId })).status, 200);
  assert.equal((await readRun(call, run)).status, "continuing");
  items = await groups();
  assert.deepEqual(Object.keys(items), [BILLING], "only the group with open points is listed while the run continues");
  assert.equal(items[BILLING].points, billing.length);
  for (const point of billing) assert.equal((await act(run, "migration-run.answer", { [point.id]: "unknown" })).status, 200);
  assert.deepEqual(await groups(), {}, "a run with no open point is no question");
});
