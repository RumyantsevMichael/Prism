import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditContent, auditProposal, readRun, runStore, runFor } from "./fixtures/format-migration-runs.mjs";
import { AUTHOR, actionOf, apply, get, listing, pageSession, startActionReview } from "./fixtures/review-actions.mjs";

// A run that asks about two files, each a group of its own, keeps the proposed page of the file that still asks once the other file continues,
// and a point the person answered while its file still asks counts as addressed, not open, so the page's notes count what the banner counts.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-proposed-groups-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const RECOMMENDATION = "Leave it unknown until the team decides.";
const BILLING = "docs/requirements/billing.md";
const BILLING_SOURCE = AUDIT_SOURCE.replace("# Audit log", "# Billing log");
const billingProposal = (run) => ({ ...auditProposal(run), source: BILLING, target: BILLING, content: auditContent().replace("# Audit log", "# Billing log") });

async function proposeAsked(call, proposal) {
  const bare = await call("propose_migration", proposal);
  assert.equal(bare.value?.code, "migration_unsettled", bare.text);
  const asked = bare.value.points.map((point) => ({ point, recommendation: point.kind === "leftover" ? "Problem" : point.kind === "unknown" && point.field === "Pattern" ? "Event-driven" : RECOMMENDATION }));
  const proposed = await call("propose_migration", { ...proposal, asked });
  assert.equal(proposed.refused, false, proposed.text);
  return proposed.value.migration;
}

test("a file that still asks keeps its proposed page and counts only unanswered points as open notes after another file continues", { skip: posixOnly }, async (context) => {
  const { root, call, hosts } = await runStore(context, { ...CONFORMING, [AUDIT]: AUDIT_SOURCE, [BILLING]: BILLING_SOURCE });
  // The run's answer actions record who answered, so the checkout names a Git user as a person's checkout does.
  execFileSync("git", ["config", "user.name", AUTHOR.name], { cwd: root, stdio: "pipe" });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const run = await runFor(call, AUDIT);
  assert.equal(await runFor(call, BILLING), run);
  const audit = await proposeAsked(call, auditProposal(run));
  await proposeAsked(call, billingProposal(run));
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "asking");

  const { review, base, opened } = await startActionReview(context, root);
  const headers = await pageSession(review, opened);
  const act = async (id, input) => {
    const action = actionOf(await listing(base, `migration-run:${run}`, headers), id);
    assert.ok(action, `the run lists ${id}`);
    return apply(base, { action: id, target: `migration-run:${run}`, input, revision: action.revision, confirmed: true }, headers);
  };
  const proposedOf = async (file) => {
    const answer = await get(base, `api/artifact?path=${encodeURIComponent(file)}`, headers);
    return answer.json?.artifact?.proposed ?? null;
  };

  const before = await proposedOf(BILLING);
  assert.ok(before, "the billing file shows its proposed page while the run asks");
  assert.ok(before.open >= 2, "the billing file asks more than one point");

  // The audit file's group continues, which moves the whole run to continuing while the billing file still asks.
  const accepted = await act("migration-run.accept", { migration: audit.id });
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal((await readRun(call, run)).status, "continuing");
  assert.equal(await proposedOf(AUDIT), null, "a file whose group continues no longer shows a proposed page");
  const still = await proposedOf(BILLING);
  assert.ok(still, "the billing file keeps its proposed page while it still asks");
  assert.equal(still.open, before.open);

  // One answered point of the still-asking file is addressed, so the notes count as many open questions as the banner.
  const first = still.points.find((point) => point.open);
  assert.equal((await act("migration-run.answer", { [first.id]: "unknown" })).status, 200);
  const answered = await proposedOf(BILLING);
  assert.equal(answered.open, before.open - 1);
  const { migrationNotes } = await import("../../dist/server/review/public/views/migration-notes.js");
  const notes = migrationNotes({ artifact: { proposed: answered } }, { state: {} });
  const open = notes.filter((note) => note.type === "question" && note.state === "open");
  assert.equal(open.length, answered.open, "the open question notes number the open points");
  assert.equal(notes.find((note) => note.id === `prism-${first.id}`).state, "addressed");
});
