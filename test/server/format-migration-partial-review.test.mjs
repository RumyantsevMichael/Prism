import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING, PATHS, REQUIREMENT } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditProposal, readRun, runCheckout, runFor } from "./fixtures/format-migration-runs.mjs";
import { actionOf, get, listing, pageSession, startActionReview } from "./fixtures/review-actions.mjs";

// The review app shows which files of a format migration run already applied, lists a partly applied run on Attention and offers its rerun,
// and no longer says that a run applies every file together, or none.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-run-partial-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const posixOnly = process.platform === "win32" ? "the stub hosts are POSIX scripts" : false;
const UNANCHORED = REQUIREMENT.replace('<a id="2"></a>\n', "");
const ALL_OR_NONE = /together, or none|or none of them/i;

async function served(context) {
  const { root, call, hosts } = await runCheckout(context, { ...CONFORMING, [PATHS.requirements]: UNANCHORED, [AUDIT]: AUDIT_SOURCE });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const { review, base, opened } = await startActionReview(context, root);
  const headers = await pageSession(review, opened);
  const kindPage = async (kind) => (await get(base, `api/entity?ref=attention:${kind}`, headers)).json.data.filter.items.map((entry) => entry.item);
  const view = async (run) => (await get(base, `api/entity?ref=${encodeURIComponent(`migration-run:${run}`)}`, headers)).json.data;
  const run = await runFor(call, PATHS.requirements);
  assert.equal((await call("propose_migration", { run, type: "requirements", source: PATHS.requirements, target: PATHS.requirements, content: REQUIREMENT, summary: "Adds the anchor of section 2.", leftovers: [] })).refused, false);
  return { root, call, base, headers, kindPage, view, run };
}

test("clauses 20, 22, 23: a partly applied run is a failed item on Attention that names the files that did not apply, its view shows each file's outcome, and it offers the rerun", { skip: posixOnly }, async (context) => {
  const { call, base, headers, kindPage, view, run } = await served(context);
  assert.equal((await call("fail_migration_run", { run, reason: "The audit file mixes two decisions.", artifacts: [AUDIT] })).refused, false);
  assert.equal((await readRun(call, run)).status, "partly-applied");
  const item = (await kindPage("failed")).find((entry) => entry.type === "migration-failed" && entry.run === run);
  assert.ok(item, "the partly applied run waits on the person");
  assert.equal(item.applied, 1, "the item counts the files that applied");
  assert.equal(item.files, 2);
  assert.deepEqual(item.artifacts.map((artifact) => artifact.path), [AUDIT], "the item lists only the files that did not apply");
  assert.equal(item.reason, "The audit file mixes two decisions.");
  const data = await view(run);
  assert.equal(data.status, "partly-applied");
  const byPath = Object.fromEntries(data.artifacts.map((artifact) => [artifact.path, artifact.outcome]));
  assert.equal(byPath[PATHS.requirements]?.status, "applied");
  assert.equal(byPath[AUDIT]?.status, "failed");
  assert.equal(byPath[AUDIT].reason, "The audit file mixes two decisions.");
  const migration = data.migrations.find((entry) => entry.source.path === PATHS.requirements);
  assert.equal(migration.outcome?.status, "applied");
  assert.equal(migration.group, migration.id);
  const rerun = actionOf(await listing(base, `migration-run:${run}`, headers), "migration-run.rerun");
  assert.ok(rerun, "a partly applied run lists its rerun");
  assert.ok(!rerun.unavailable, `the rerun is available: ${JSON.stringify(rerun)}`);
});

test("clause 21: the answer action says each file applies once its answers are in, never every file together or none", { skip: posixOnly }, async (context) => {
  const { call, base, headers, run } = await served(context);
  const bare = await call("propose_migration", auditProposal(run));
  const asked = bare.value.points.map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  assert.equal((await call("propose_migration", auditProposal(run, { asked }))).refused, false);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const action = actionOf(await listing(base, `migration-run:${run}`, headers), "migration-run.answer");
  assert.ok(action);
  assert.equal(action.effect, "Records your answers, and Prism continues the run with them; it then applies each file whose answers are in, and a file that fails holds back only itself.");
  assert.equal(action.confirm?.message, "Prism continues the run with your answers and applies each file whose answers are in; a file that fails holds back only itself. You cannot change the answers afterwards.");
  assert.doesNotMatch(JSON.stringify(action), ALL_OR_NONE);
});
