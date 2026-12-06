import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING, PATHS, REQUIREMENT } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditProposal, readRun, runFor, runStore } from "./fixtures/format-migration-runs.mjs";
import { launch, openPage, skip as noBrowser, waitForView } from "./fixtures/kit-browser.mjs";
import { get, startActionReview } from "./fixtures/review-actions.mjs";

// Requirements: docs/requirements/document-changes.md §16; contract clauses 21 to 24 of docs/plans/document-change-view/slice.md.
// A format migration run shows on Attention as one item per group of linked migrations that waits for answers or failed, naming its files and opening their pages,
// with a failure's reason and rerun on the item, and the review app has no page for the run itself.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-migration-attention-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const skip = noBrowser || (process.platform === "win32" ? "the stub hosts are POSIX scripts" : false);
const UNANCHORED = REQUIREMENT.replace('<a id="2"></a>\n', "");

async function project(context, files) {
  const { root, call, hosts } = await runStore(context, files);
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  return { root, call };
}

async function attention(context, root) {
  const { review, base, opened } = await startActionReview(context, root);
  await review.open([]);
  const browser = await launch(context);
  const page = await openPage(browser, opened.at(-1), { viewport: { width: 1440, height: 900 } });
  await waitForView(page);
  return { page, base };
}

const runLinks = (page) => page.evaluate(() => [...document.querySelectorAll("[data-artifact], a[href]")].map((element) => element.getAttribute("data-artifact") ?? element.getAttribute("href")).filter((value) => /migration-run/.test(value ?? "")));

test("clauses 21, 22, 24: an asking run's group with open points is one Attention item that names its file and opens its page, and the run has no page", { skip, timeout: 180000 }, async (context) => {
  const { root, call } = await project(context, { ...CONFORMING, [PATHS.requirements]: UNANCHORED, [AUDIT]: AUDIT_SOURCE });
  const run = await runFor(call, AUDIT);
  // The requirements file migrates without a question and applies, so only the audit file's group asks.
  assert.equal((await call("propose_migration", { run, type: "requirements", source: PATHS.requirements, target: PATHS.requirements, content: REQUIREMENT, summary: "Adds the anchor of section 2.", leftovers: [] })).refused, false);
  const bare = await call("propose_migration", auditProposal(run));
  const asked = bare.value.points.map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  assert.equal((await call("propose_migration", auditProposal(run, { asked }))).refused, false);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "asking");
  const { page, base } = await attention(context, root);
  const items = page.locator("prism-inbox-item", { hasText: "Format migration" });
  await items.first().waitFor({ timeout: 15000 });
  assert.equal(await items.count(), 1, "the applied group lists no item");
  assert.match(await items.first().innerText(), new RegExp(`Format migration · ${AUDIT.replace(/[.]/g, "\\.")}`));
  await items.first().click();
  const row = page.locator("#artifact prism-row, #artifact [data-file-row]", { hasText: AUDIT }).first();
  await row.waitFor({ timeout: 10000 });
  assert.match(await page.locator("#artifact").innerText(), new RegExp(`${asked.length} open points?`));
  assert.deepEqual(await runLinks(page), [], "nothing links to the run itself");
  await row.getByRole("button").or(row.getByRole("link")).first().click();
  await page.locator("#artifact [data-proposed]").waitFor({ timeout: 15000 });
  assert.equal((await get(base, `api/entity?ref=${encodeURIComponent(`migration-run:${run}`)}`)).status, 404, "the review app shows no page for a run");
  assert.deepEqual(page.errors, []);
});

test("clauses 21, 22, 23: a failed run's group is one Attention item with its reason and the rerun, and no link to the run", { skip, timeout: 180000 }, async (context) => {
  const { root, call } = await project(context, { ...CONFORMING, [PATHS.requirements]: UNANCHORED });
  const run = await runFor(call, PATHS.requirements);
  assert.equal((await call("fail_migration_run", { run, reason: "The section numbers are ambiguous." })).refused, false);
  const { page } = await attention(context, root);
  const item = page.locator("prism-inbox-item", { hasText: "Format migration" }).first();
  await item.waitFor({ timeout: 15000 });
  assert.match(await item.innerText(), new RegExp(`Format migration · ${PATHS.requirements.replace(/[.]/g, "\\.")}`));
  await item.click();
  const sheet = page.locator("#artifact");
  await sheet.getByText("The section numbers are ambiguous.").first().waitFor({ timeout: 10000 });
  assert.equal(await sheet.getByRole("button", { name: "Run again" }).count(), 1);
  assert.ok(await sheet.locator("prism-row, [data-file-row]", { hasText: PATHS.requirements }).count() >= 1, "the sheet names the group's file");
  assert.deepEqual(await runLinks(page), []);
  assert.deepEqual(page.errors, []);
});

test("clause 24: the Agents page and a format finding never link to a run page", { skip, timeout: 180000 }, async (context) => {
  const { root, call } = await project(context, { ...CONFORMING, [AUDIT]: AUDIT_SOURCE });
  const run = await runFor(call, AUDIT);
  const bare = await call("propose_migration", auditProposal(run));
  const asked = bare.value.points.map((point) => ({ point, recommendation: "Leave it unknown until the team decides." }));
  assert.equal((await call("propose_migration", auditProposal(run, { asked }))).refused, false);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const { page } = await attention(context, root);
  await page.locator("prism-inbox-item", { hasText: "Format migration" }).first().waitFor({ timeout: 15000 });
  for (const ref of ["attention:formats", "agents"]) {
    await page.goto(page.url().replace(/review\?.*$/, `review?artifact=${encodeURIComponent(ref)}`));
    await waitForView(page);
    assert.deepEqual(await runLinks(page), [], `${ref} links to no run page`);
  }
});
