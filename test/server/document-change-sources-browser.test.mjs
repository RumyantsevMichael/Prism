import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CONFORMING, PATHS } from "./fixtures/artifact-formats.mjs";
import { readRun, runFor, runStore } from "./fixtures/format-migration-runs.mjs";
import { escapes, launch, openPage, skip as noBrowser, waitForView } from "./fixtures/kit-browser.mjs";
import { get, startActionReview } from "./fixtures/review-actions.mjs";

// Requirements: docs/requirements/document-changes.md §12, §13, §14; contract clauses 17 to 19 of docs/plans/document-change-view/slice.md.
// A migration that moves a separate source's text into the glossary: the glossary's page names the source it took text from, before and after the migration applies,
// and the source's page lists its text with no place in the new files, with Prism's question about where it goes, and asks whether to remove the source.

const privateData = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-sources-data-")));
process.env.PLUGIN_DATA = privateData;
delete process.env.CLAUDE_PLUGIN_DATA;
test.after(() => rm(privateData, { recursive: true, force: true }));

const skip = noBrowser || (process.platform === "win32" ? "the stub hosts are POSIX scripts" : false);
const TERMS = "docs/requirements/terms.md";
const PURPOSE = "Terms used by the payments team.";
const HOME = "The project instructions.";
const TERMS_TEXT = `# Payment terms\n\n${PURPOSE}\n\n| Term | Definition |\n| --- | --- |\n| Backoff | The wait between two attempts. |\n`;
const GLOSSARY = CONFORMING[PATHS.glossary];
const CONTENT = `${GLOSSARY}\n<a id="backoff"></a>\n## Backoff\n\nThe wait between two attempts.\n\nSource: migration\n`;

async function asking(context, { open = [] } = {}) {
  const { root, call, hosts } = await runStore(context, { ...CONFORMING, [TERMS]: TERMS_TEXT });
  const saved = { ...process.env };
  Object.assign(process.env, hosts.env, { PRISM_REVIEW_APP_DIR: hosts.app, PLUGIN_DATA: privateData });
  context.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  const run = await runFor(call, TERMS);
  const proposal = (extra = {}) => ({ run, type: "glossary", source: TERMS, target: PATHS.glossary, content: CONTENT, summary: "Moves the payments team's one term into the glossary.", leftovers: [{ statement: PURPOSE, home: HOME }], ...extra });
  const bare = await call("propose_migration", proposal());
  assert.equal(bare.value?.code, "migration_unsettled", bare.text);
  const asked = bare.value.points.map((point) => ({ point, recommendation: point.kind === "leftover" ? "Keep it in the project instructions." : "Remove it once its term has a home." }));
  const proposed = await call("propose_migration", proposal({ asked }));
  assert.equal(proposed.refused, false, proposed.text);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "asking");
  const { review, base, opened } = await startActionReview(context, root);
  await review.open(open);
  return { root, call, run, migration: proposed.value.migration, base, opened };
}

const artifactOf = async (base, file) => (await get(base, `api/artifact?path=${encodeURIComponent(file)}`)).json?.artifact;

async function tab(context, opened, ready) {
  const browser = await launch(context);
  const page = await openPage(browser, opened.at(-1), { viewport: { width: 1440, height: 900 } });
  await waitForView(page);
  await page.locator(ready).first().waitFor({ timeout: 15000 });
  return page;
}

test("clause 17: the proposed glossary names the source it takes text from, as a link to that file's page", { skip, timeout: 180000 }, async (context) => {
  const { base, opened } = await asking(context, { open: [PATHS.glossary] });
  const sources = (await artifactOf(base, PATHS.glossary))?.sources;
  assert.deepEqual(sources?.map((source) => [source.path, source.removed]), [[TERMS, false]]);
  assert.equal(typeof sources[0].location, "string");
  const page = await tab(context, opened, "#artifact [data-sources]");
  const link = page.locator("#artifact [data-sources]").getByRole("link", { name: TERMS });
  assert.equal(await link.count(), 1);
  await link.click();
  await page.locator("#artifact [data-leftovers]").waitFor({ timeout: 15000 });
  assert.deepEqual(page.errors, []);
});

test("clauses 18, 19: the source's page lists its text with no place, with Prism's question about its home, and asks whether to remove the source", { skip, timeout: 180000 }, async (context) => {
  const { opened } = await asking(context, { open: [TERMS] });
  const page = await tab(context, opened, "#artifact [data-leftovers]");
  const leftovers = page.locator("#artifact [data-leftovers]");
  assert.match(await leftovers.innerText(), /Text with no place in the new files/);
  assert.ok((await leftovers.innerText()).includes(PURPOSE), "the leftover statement shows as written");
  const question = leftovers.locator("prism-note", { hasText: "Where does this text belong?" });
  assert.equal(await question.count(), 1);
  assert.match(await question.evaluate((element) => element.textContent), /Prism[\s\S]*Keep it in the project instructions\./);
  assert.equal(await question.getByRole("button", { name: "Send answer" }).count(), 1);
  const removal = page.locator("#artifact [data-remove-source]");
  assert.match(await removal.innerText(), /Remove the source document\?/);
  assert.ok((await removal.innerText()).includes("Remove it once its term has a home."));
  assert.equal(await removal.getByRole("button", { name: "Send answer" }).count(), 1);
  assert.equal(await page.locator("#artifact [data-leftovers] ~ * [data-diff], #artifact [data-leftovers] [data-diff]").count(), 0, "leftovers stand apart from the source's blocks");
  assert.deepEqual(await escapes(page), []);
  assert.deepEqual(page.errors, []);
});

test("clauses 17, 18: once the migration applies, the glossary still names its source, as removed, and the leftover shows its answer", { skip, timeout: 180000 }, async (context) => {
  const { root, call, run, migration, base } = await asking(context);
  const { answerMigrationRun } = await import("../../dist/server/workflow/migration-runs.mjs");
  const at = new Date().toISOString();
  const by = { name: "Ada Reviewer", email: null, checkout: "api" };
  const answers = Object.fromEntries(migration.points.filter((point) => point.asked).map((point) => [point.id, point.kind === "remove-source" ? { choice: "remove", value: null, by, at } : { choice: null, value: HOME, by, at }]));
  await answerMigrationRun(root, run, answers);
  // The continuing session proposes the file again with the answers in place and finishes the run, as the migrate-artifact skill does.
  const again = await call("propose_migration", { run, type: "glossary", source: TERMS, target: PATHS.glossary, content: CONTENT, summary: "Moves the payments team's one term into the glossary.", leftovers: [{ statement: PURPOSE, home: HOME }], asked: migration.points.filter((point) => point.asked).map((point) => ({ point: Object.fromEntries(Object.entries(point).filter(([key]) => !["id", "asked", "settled"].includes(key))), recommendation: "As answered." })) });
  assert.equal(again.refused, false, again.text);
  assert.equal((await call("finish_migration_run", { run })).refused, false);
  assert.equal((await readRun(call, run)).status, "applied");
  const sources = (await artifactOf(base, PATHS.glossary))?.sources;
  assert.deepEqual(sources?.map((source) => [source.path, source.removed]), [[TERMS, true]], "the applied glossary names its source, which the migration removed");
});
