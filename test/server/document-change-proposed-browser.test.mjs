import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING } from "./fixtures/artifact-formats.mjs";
import { AUDIT, AUDIT_SOURCE, auditContent, auditProposal, readRun, runFor, runStore } from "./fixtures/format-migration-runs.mjs";
import { escapes, launch, openPage, skip as noBrowser, waitForView } from "./fixtures/kit-browser.mjs";
import { get, startActionReview } from "./fixtures/review-actions.mjs";
import { version } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/document-changes.md §6, §7, §8, §9, §15; contract clauses 10 to 16 of docs/plans/document-change-view/slice.md.
// While a format migration asks, the page of the file it writes shows the proposed file, marked as not applied, compared with its source only on request,
// with each asked point as Prism's question note at its block, answered there one by one or all at once with Prism's recommendations.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-proposed-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const skip = noBrowser || (process.platform === "win32" ? "the stub hosts are POSIX scripts" : false);
const MARKUP = "<img src=x onerror=window.__owned=1>";
const RECOMMENDATION = `Leave it unknown ${MARKUP}`;
const CONTENT = auditContent();

// A store workspace whose audit file breaks its format, a run that proposes its migration and asks every point, and the review app with a write session on the given page.
async function asking(context, { open = [AUDIT], content = CONTENT, target = AUDIT } = {}) {
  const { root, call, hosts } = await runStore(context, { ...CONFORMING, [AUDIT]: AUDIT_SOURCE });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const run = await runFor(call, AUDIT);
  const bare = await call("propose_migration", auditProposal(run, { content, target }));
  const points = bare.value.points ?? [];
  const asked = points.filter((point) => point.kind !== "remove-source").map((point) => ({ point, recommendation: RECOMMENDATION }));
  const removal = points.filter((point) => point.kind === "remove-source").map((point) => ({ point, recommendation: "Remove it once its text has a home." }));
  const proposed = await call("propose_migration", auditProposal(run, { content, target, asked: [...asked, ...removal] }));
  assert.equal(proposed.refused, false, proposed.text);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  const record = await readRun(call, run);
  assert.equal(record.status, "asking");
  const { review, base, opened } = await startActionReview(context, root);
  await review.open(open);
  return { call, run, record, migration: proposed.value.migration, base, opened, review };
}

async function page(context, opened) {
  const browser = await launch(context);
  const tab = await openPage(browser, opened.at(-1), { viewport: { width: 1440, height: 900 } });
  await waitForView(tab);
  await tab.locator("#artifact [data-proposed]").waitFor({ timeout: 15000 });
  return tab;
}

const artifactAnswer = async (base, file) => {
  const answer = await get(base, `api/artifact?path=${encodeURIComponent(file)}`);
  return { status: answer.status, body: answer.json };
};

test("clauses 10, 11: the artifact answer of a target while its run asks is the proposed file, compared with the source the migration read", { timeout: 180000 }, async (context) => {
  const { base, run, migration } = await asking(context, { open: [] });
  const { status, body } = await artifactAnswer(base, AUDIT);
  assert.equal(status, 200);
  assert.equal(body.content, CONTENT, "the page reads the proposed text, not the stored one");
  const proposed = body.artifact?.proposed;
  assert.ok(proposed, "the answer carries the proposal");
  assert.equal(proposed.run, run);
  assert.equal(proposed.migration, migration.id);
  assert.equal(proposed.version, version(CONTENT));
  assert.deepEqual(proposed.source, { path: AUDIT, scope: migration.source.scope ?? proposed.source.scope });
  const asked = migration.points.filter((point) => point.asked && ["unknown", "entry", "conflict"].includes(point.kind));
  assert.equal(proposed.points.length, asked.length);
  assert.equal(proposed.open, asked.length);
  for (const point of proposed.points) {
    assert.equal(point.kind, "unknown");
    assert.equal(Number.isInteger(point.block) && point.block >= 0, true, "each point names the block it shows at");
    assert.equal(point.question, "Which value is missing?");
    assert.equal(point.recommendation, RECOMMENDATION);
    assert.equal(point.answer, null);
    assert.equal(point.open, true);
  }
  assert.equal(body.artifact.baseline.kind, "source");
  assert.equal(body.artifact.baseline.content, AUDIT_SOURCE);
  assert.equal(body.artifact.baseline.held, true);
  assert.equal(body.artifact.baseline.at, migration.proposedAt);
});

test("clause 10: a target that does not exist yet has a page that shows its proposed file", { timeout: 180000 }, async (context) => {
  const NEW = "docs/requirements/audit-log.md";
  const { base, run } = await asking(context, { open: [], target: NEW });
  const { status, body } = await artifactAnswer(base, NEW);
  assert.equal(status, 200, "the page of a file the migration creates answers before the file exists");
  assert.equal(body.content, CONTENT);
  assert.equal(body.artifact?.proposed?.run, run);
});

test("clauses 12, 13, 14, 15: the proposed file shows marked as not applied, hides its diff until asked, and carries Prism's question notes at their blocks", { skip, timeout: 180000 }, async (context) => {
  const { opened, migration } = await asking(context);
  const tab = await page(context, opened);
  assert.match(await tab.locator("#artifact [data-proposed]").innerText(), /Proposed by a format migration, not applied yet/);
  assert.equal(await tab.locator("#artifact .artifact-header prism-chip", { hasText: /^Proposed$/ }).count(), 1);
  assert.equal(await tab.locator("#artifact [data-diff]").count(), 0, "a migration's diff starts hidden");
  assert.match(await tab.locator("#artifact [data-baseline]").innerText(), new RegExp(`Compared with ${AUDIT.replace(/[.]/g, "\\.")} as the migration read it`));
  const questions = tab.locator("#artifact prism-doc[notes] prism-note", { hasText: "Which value is missing?" });
  const asked = migration.points.filter((point) => point.asked && point.kind === "unknown");
  await questions.first().waitFor({ state: "attached", timeout: 10000 });
  assert.equal(await questions.count(), asked.length, "each asked point is one question note at its block");
  for (const note of await questions.all()) {
    const text = await note.evaluate((element) => element.textContent);
    assert.match(text, /Prism/, "the note is authored by Prism");
    assert.ok(text.includes(RECOMMENDATION), "the recommendation shows as text");
  }
  assert.equal(await tab.evaluate(() => window.__owned ?? null), null, "no recommendation runs as markup");
  const toggle = tab.locator("#artifact [data-baseline] [data-changes-toggle]");
  await toggle.click();
  await tab.locator("#artifact prism-doc[notes] [data-diff]").first().waitFor({ timeout: 10000 });
  assert.equal(await tab.locator("#artifact prism-doc[notes] prism-note", { hasText: "Which value is missing?" }).count(), asked.length, "the notes stay while the marks show");
  await toggle.click();
  await tab.locator("#artifact [data-diff]").first().waitFor({ state: "detached", timeout: 10000 });
  assert.deepEqual(await escapes(tab), []);
  assert.deepEqual(tab.errors, []);
});

test("clause 14: Send answer on one question note records that point alone, with who answered", { skip, timeout: 180000 }, async (context) => {
  const { opened, call, run } = await asking(context);
  const tab = await page(context, opened);
  const question = tab.locator("#artifact prism-note", { hasText: "Which value is missing?" }).first();
  await question.waitFor({ state: "attached", timeout: 10000 });
  await question.scrollIntoViewIfNeeded();
  const field = question.getByRole("textbox").first();
  await field.fill("Ubiquitous");
  await question.getByRole("button", { name: "Send answer" }).click();
  await tab.locator("#artifact prism-note", { hasText: "Ubiquitous" }).first().waitFor({ timeout: 15000 });
  const record = await readRun(call, run);
  const answers = Object.values(record.answers ?? {});
  assert.equal(answers.length, 1, "one point is answered");
  assert.equal(answers[0].value, "Ubiquitous");
  assert.equal(typeof answers[0].by?.name, "string");
  assert.deepEqual(tab.errors, []);
});

test("clause 16: Accept Prism's recommendations answers every open point of the file in one step", { skip, timeout: 180000 }, async (context) => {
  const { opened, call, run, migration } = await asking(context);
  const tab = await page(context, opened);
  const accept = tab.locator("#artifact [data-proposed]").getByRole("button", { name: "Accept Prism's recommendations" });
  await accept.click();
  const confirm = tab.getByRole("dialog").getByRole("button", { name: /Accept|Confirm/ });
  if (await confirm.count()) await confirm.first().click();
  await accept.waitFor({ state: "detached", timeout: 15000 });
  const record = await readRun(call, run);
  const asked = migration.points.filter((point) => point.asked);
  assert.equal(Object.keys(record.answers ?? {}).length, asked.length, "every open point took Prism's recommendation");
  assert.deepEqual(tab.errors, []);
});
