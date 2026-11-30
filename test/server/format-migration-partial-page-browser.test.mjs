import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING, PATHS, REQUIREMENT } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditProposal, readRun, runCheckout, runFor } from "./fixtures/format-migration-runs.mjs";
import { escapes, launch, openPage, skip as noBrowser, waitForView } from "./fixtures/kit-browser.mjs";
import { startActionReview } from "./fixtures/review-actions.mjs";

// A format migration run's page and Attention show which files of the run already applied and which did not,
// and never say that the run applies every file together, or none.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-run-partial-page-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const skip = noBrowser || (process.platform === "win32" ? "the stub hosts are POSIX scripts" : false);
const UNANCHORED = REQUIREMENT.replace('<a id="2"></a>\n', "");
const ALL_OR_NONE = /together, or none|or none of them|apply together with the rest|nothing of the run was applied/i;

async function opened(context, prepare, { open = (prepared) => [`migration-run:${prepared.run}`] } = {}) {
  const { root, call, hosts } = await runCheckout(context, { ...CONFORMING, [PATHS.requirements]: UNANCHORED, [AUDIT]: AUDIT_SOURCE });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const run = await runFor(call, PATHS.requirements);
  assert.equal((await call("propose_migration", { run, type: "requirements", source: PATHS.requirements, target: PATHS.requirements, content: REQUIREMENT, summary: "Adds the anchor of section 2.", leftovers: [] })).refused, false);
  const prepared = { run, ...(await prepare(call, run)) };
  const { review, opened: urls } = await startActionReview(context, root);
  await review.open(open(prepared));
  const browser = await launch(context);
  const page = await openPage(browser, urls.at(-1));
  await waitForView(page);
  return { page, call, ...prepared };
}

const asking = async (call, run) => {
  const bare = await call("propose_migration", auditProposal(run));
  const asked = bare.value.points.map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  assert.equal((await call("propose_migration", auditProposal(run, { asked }))).refused, false);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "asking");
  return {};
};

const partly = async (call, run) => {
  assert.equal((await call("fail_migration_run", { run, reason: "The audit file mixes two decisions.", artifacts: [AUDIT] })).refused, false);
  assert.equal((await readRun(call, run)).status, "partly-applied");
  return {};
};

test("clause 24: an asking run's page lists the file that already applied and says each file applies once its answers are in", { skip, timeout: 120000 }, async (context) => {
  const { page } = await opened(context, asking);
  await page.getByText("One answer settles the rest of the run").first().waitFor();
  const text = await page.locator("body").innerText();
  assert.ok(text.includes("Prism then applies each file once its answers are in, and a file that fails holds back only itself."), text);
  assert.ok(text.includes("1 file already applied"), "the applied file is listed apart from the question");
  assert.doesNotMatch(text, ALL_OR_NONE);
  assert.deepEqual(await escapes(page), []);
  assert.deepEqual(page.errors, []);
});

test("clause 25: a partly applied run's page names how many files applied, lists the file that did not with its reason, and offers the rerun", { skip, timeout: 120000 }, async (context) => {
  const { page } = await opened(context, partly);
  await page.getByText("Partly applied: 1 of 2 files now keep the format").first().waitFor();
  const text = await page.locator("body").innerText();
  assert.ok(text.includes("The audit file mixes two decisions."));
  assert.ok(text.includes("Adds the anchor of section 2."), "the applied file shows what changed");
  const notApplied = page.locator("prism-row", { hasText: AUDIT });
  assert.ok(await notApplied.count() >= 1, "the file that did not apply is listed");
  assert.ok(text.includes("Running it again starts this format migration again for the files that did not apply, apart from every other task."));
  assert.ok(await page.getByRole("button", { name: /run (it )?again/i }).count() >= 1);
  assert.doesNotMatch(text, ALL_OR_NONE);
  assert.deepEqual(page.errors, []);
});

test("clause 20: a partly applied run's Attention sheet says how many files applied and lists only the files that did not", { skip, timeout: 120000 }, async (context) => {
  const { page } = await opened(context, partly, { open: () => [] });
  await page.getByText("Requirements in this checkout failed").first().click();
  const sheet = page.locator(".note-migration-failed");
  await sheet.waitFor();
  const text = await sheet.innerText();
  assert.ok(text.includes("Prism applied 1 of the run's 2 files. Its 1 other file still breaks the format."), text);
  assert.ok(text.includes(AUDIT));
  assert.ok(!text.includes(PATHS.requirements), "the applied file is not listed as failed");
  assert.doesNotMatch(text, ALL_OR_NONE);
});
