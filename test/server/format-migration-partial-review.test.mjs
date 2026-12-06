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
  const run = await runFor(call, PATHS.requirements);
  assert.equal((await call("propose_migration", { run, type: "requirements", source: PATHS.requirements, target: PATHS.requirements, content: REQUIREMENT, summary: "Adds the anchor of section 2.", leftovers: [] })).refused, false);
  return { root, call, base, headers, kindPage, run };
}

test("clauses 20, 23: a partly applied run's failed group is a failed item on Attention that names only its own files and counts the files that applied, and the run offers the rerun", { skip: posixOnly }, async (context) => {
  const { call, base, headers, kindPage, run } = await served(context);
  assert.equal((await call("fail_migration_run", { run, reason: "The audit file mixes two decisions.", artifacts: [AUDIT] })).refused, false);
  assert.equal((await readRun(call, run)).status, "partly-applied");
  const items = (await kindPage("failed")).filter((entry) => entry.type === "migration-failed" && entry.run === run);
  assert.equal(items.length, 1, "only the group that did not apply waits on the person");
  const [item] = items;
  assert.equal(item.applied, 1, "the item counts the files that applied");
  assert.equal(item.total, 2);
  assert.deepEqual(item.files.map((file) => file.path), [AUDIT], "the item lists only the files that did not apply");
  assert.equal(item.reason, "The audit file mixes two decisions.");
  const rerun = actionOf(await listing(base, `migration-run:${run}`, headers), "migration-run.rerun");
  assert.ok(rerun, "a partly applied run lists its rerun");
  assert.ok(!rerun.unavailable, `the rerun is available: ${JSON.stringify(rerun)}`);
});

test("clause 21: the answer action says each file applies once its last point is answered, never every file together or none", { skip: posixOnly }, async (context) => {
  const { call, base, headers, run } = await served(context);
  const bare = await call("propose_migration", auditProposal(run));
  const asked = bare.value.points.map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  assert.equal((await call("propose_migration", auditProposal(run, { asked }))).refused, false);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const action = actionOf(await listing(base, `migration-run:${run}`, headers), "migration-run.answer");
  assert.ok(action);
  assert.equal(action.effect, "Records your answer to this one point. Prism applies its file, with the files linked to it, once their last point is answered, and you can change the answer until then.");
  assert.equal(action.confirm ?? null, null, "a point's answer asks no confirmation");
  assert.doesNotMatch(JSON.stringify(action), ALL_OR_NONE);
});
