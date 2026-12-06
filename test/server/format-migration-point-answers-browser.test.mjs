import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditContent, auditProposal, readRun, runCheckout, runFor, waitFor } from "./fixtures/format-migration-runs.mjs";
import { escapes, launch, openPage, skip as noBrowser, waitForView } from "./fixtures/kit-browser.mjs";
import { startActionReview } from "./fixtures/review-actions.mjs";

// A format migration run's page offers a send for each point and an accept of Prism's recommendations for each file, shows who answered
// a point and lets the answer change until its file continues, and Attention says that each point is answered on its own.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-point-answers-page-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const skip = noBrowser || (process.platform === "win32" ? "the stub hosts are POSIX scripts" : false);
const RECOMMENDATION = "Leave it unknown until the team decides.";
const BILLING = "docs/requirements/billing.md";
const BILLING_SOURCE = AUDIT_SOURCE.replace("# Audit log", "# Billing log");
const billingProposal = (run, extra = {}) => ({ ...auditProposal(run), source: BILLING, target: BILLING, content: auditContent().replace("# Audit log", "# Billing log"), ...extra });
const ONE_ANSWER = /One answer settles|Send answers|cannot change the answers/i;
const HEADING = "Answer each point on its own";
const BANNER = "Prism could not settle the points below on its own. Each holds Prism's recommendation. Send each answer on its own, or accept Prism's recommendations for a whole file. Prism applies a file once its last point is answered, and you can change an answer until then.";

async function opened(context, { open = (run) => [`migration-run:${run}`] } = {}) {
  const { root, call, hosts } = await runCheckout(context, { ...CONFORMING, [AUDIT]: AUDIT_SOURCE, [BILLING]: BILLING_SOURCE });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const run = await runFor(call, AUDIT);
  for (const proposal of [auditProposal(run), billingProposal(run)]) {
    const bare = await call("propose_migration", proposal);
    const asked = bare.value.points.map((point) => ({ point, recommendation: RECOMMENDATION }));
    assert.equal((await call("propose_migration", { ...proposal, asked })).refused, false);
  }
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const record = await readRun(call, run);
  assert.equal(record.status, "asking");
  const asked = record.migrations.flatMap((migration) => migration.points.filter((point) => point.asked));
  const { review, opened: urls } = await startActionReview(context, root);
  await review.open(open(run));
  const browser = await launch(context);
  const page = await openPage(browser, urls.at(-1));
  await waitForView(page);
  return { page, call, run, asked };
}

const sendButtons = (page) => page.getByRole("button", { name: /^send answer$/i });
const acceptButtons = (page) => page.getByRole("button", { name: /^accept prism's recommendations$/i });

test("clauses 27, 28, 29, 32: an asking run's page offers a send for each point and an accept for each file, and no longer one answer for the run", { skip, timeout: 120000 }, async (context) => {
  const { page, asked } = await opened(context);
  await page.getByText(HEADING).first().waitFor();
  const text = await page.locator("body").innerText();
  assert.ok(text.includes(BANNER), text);
  assert.equal(await sendButtons(page).count(), asked.length, "one send per open point");
  assert.equal(await acceptButtons(page).count(), 2, "one accept per file with an open point");
  assert.doesNotMatch(text, ONE_ANSWER);
  assert.deepEqual(await escapes(page), []);
  assert.deepEqual(page.errors, []);
});

test("clauses 28, 31: sending one point records only it, names who answered, and offers to change the answer", { skip, timeout: 120000 }, async (context) => {
  const { page, call, run, asked } = await opened(context);
  await page.getByText(HEADING).first().waitFor();
  const first = page.locator(`[data-point="${asked[0].id}"]`);
  await first.getByRole("button", { name: /^send answer$/i }).click();
  await page.getByText("Answer recorded.").first().waitFor();
  const record = await waitFor(async () => {
    const current = await readRun(call, run);
    return current.answers?.[asked[0].id] ? current : null;
  }, { what: "the sent answer to be recorded" });
  assert.deepEqual(Object.keys(record.answers), [asked[0].id], "only the sent point is answered");
  const point = page.locator(`[data-point="${asked[0].id}"]`);
  await point.getByRole("button", { name: /^change answer$/i }).waitFor();
  assert.match(await point.innerText(), /Answered by /);
  assert.equal(await sendButtons(page).count(), asked.length - 1);
  assert.deepEqual(page.errors, []);
});

test("clauses 29, 30, 31: accepting a file's recommendations records them, and the file shows that Prism applies the answers while the other file still asks", { skip, timeout: 120000 }, async (context) => {
  const { page, call, run } = await opened(context);
  await page.getByText(HEADING).first().waitFor();
  const auditFile = page.locator(".run-file", { hasText: AUDIT }).first();
  await auditFile.getByRole("button", { name: /^accept prism's recommendations$/i }).click();
  await page.getByText(`Prism's recommendations recorded for ${AUDIT}.`).first().waitFor();
  await waitFor(async () => (await readRun(call, run)).status === "continuing" || null, { what: "the audit file to continue" });
  await page.locator(".run-file", { hasText: AUDIT }).getByText("Prism applies your answers").first().waitFor();
  const auditText = await page.locator(".run-file", { hasText: AUDIT }).first().innerText();
  assert.match(auditText, /Answered by /);
  assert.equal(await page.locator(".run-file", { hasText: AUDIT }).first().getByRole("button", { name: /^(send|change) answer$/i }).count(), 0, "a continuing file takes no answer");
  assert.equal(await acceptButtons(page).count(), 1, "the file that still asks keeps its accept");
  assert.deepEqual(page.errors, []);
});

test("clause 33: the Attention sheet of an asking run says each point is answered on its own", { skip, timeout: 120000 }, async (context) => {
  const { page, asked } = await opened(context, { open: () => [] });
  await page.getByText("Requirements in this checkout").first().click();
  const sheet = page.locator(".note-migration-question");
  await sheet.waitFor();
  const text = await sheet.innerText();
  assert.ok(text.includes(`Prism could not settle ${asked.length} points in 2 of the run's 2 files. Answer each point on its own on the run's page, or accept Prism's recommendations for a whole file; Prism applies each file once its last point is answered.`), text);
  assert.doesNotMatch(text, ONE_ANSWER);
});
