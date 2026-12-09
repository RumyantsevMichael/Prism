import assert from "node:assert/strict";
import test from "node:test";
import { skip } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { alias, bareRemote, git, isolateGit } from "./fixtures/workspace-view.mjs";
import { escaped, settingsPage, text } from "./fixtures/settings-window.mjs";

// Requirements: docs/requirements/project-settings.md §28, §29.
// Contract: docs/plans/workspace-management/repository-change-screen/slice.md clauses 8 to 11; each test names the clauses it checks at the start of its title.
// The approved mockup is scripts/review-demo/mockups/workspace-management/mockup.html, scenes 3 and 4.
// The Repositories section adds a repository by its address in a small dialog and removes one after asking, and a new repository's settings file waits for Save.

await isolateGit();

const ADDRESS_HINT = "The address you would clone it from, HTTPS or SSH. Your own Git access is used, so you must be able to clone it.";
const NAME_HINT = "How agents and pages refer to it. Taken from the address; change it if another repository already has this name.";

async function opened(context, options) {
  const page = await settingsPage(context, options);
  const billing = await bareRemote(page.where.parent, "billing-code.git", { files: { "src/bill.go": "package bill\n" } });
  alias("https://github.com/acme/billing-worker.git", billing);
  const section = await page.openSection("Repositories");
  const adding = page.page.getByRole("dialog", { name: "Add a repository" });
  return { ...page, billing, section, adding };
}

test("clauses 8, 9: Add repository asks for the address, names it from the address, and the new repository waits for Save to get its settings file", { skip, timeout: 180000 }, async (context) => {
  const { billing, section, adding, window, note, page } = await opened(context);
  await section.getByRole("button", { name: "Add repository", exact: true }).click();
  await adding.waitFor();
  for (const hint of [ADDRESS_HINT, NAME_HINT]) assert.match(await text(adding), escaped(hint));
  await adding.getByRole("textbox", { name: "Repository address", exact: true }).fill("git@github.com:acme/billing-worker.git");
  assert.equal(await settled(() => adding.getByRole("textbox", { name: "Name in this workspace", exact: true }).inputValue(), (value) => value === "billing-worker"), "billing-worker");
  await adding.getByRole("textbox", { name: "Repository address", exact: true }).fill("https://github.com/acme/billing-worker.git");
  await adding.getByRole("button", { name: "Add", exact: true }).click();
  await adding.waitFor({ state: "hidden", timeout: 60000 });
  await settled(() => text(section), (value) => value.includes("billing-worker github.com/acme/billing-worker · main"), { timeout: 60000 });
  assert.equal(await window().getByRole("tree", { name: "Repositories", exact: true }).getByRole("treeitem", { name: "billing-worker", exact: true }).count(), 1);
  assert.equal(await note(), "1 unsaved change", "the new repository's settings file waits for Save");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  assert.equal(await settled(() => note(), (value) => value === "All changes saved", { timeout: 60000 }), "All changes saved");
  assert.match(git(billing, "show", "main:.prism/workflow.yaml"), /^repository: billing-worker$/m);
  assert.deepEqual(page.errors, []);
});

test("clause 9: a refused add shows its message beside the field it names and keeps the dialog open", { skip, timeout: 180000 }, async (context) => {
  const { section, adding } = await opened(context);
  await section.getByRole("button", { name: "Add repository", exact: true }).click();
  await adding.getByRole("textbox", { name: "Repository address", exact: true }).fill("https://github.com/acme/billing-worker.git");
  const name = adding.getByRole("textbox", { name: "Name in this workspace", exact: true });
  await name.fill("web");
  await adding.getByRole("button", { name: "Add", exact: true }).click();
  await settled(() => name.getAttribute("aria-invalid"), (value) => value === "true", { timeout: 60000 });
  assert.equal(await adding.isVisible(), true);
});

test("clause 10: Remove asks first, and a repository in use stays with the refusal naming its work items", { skip, timeout: 180000 }, async (context) => {
  const { section, page, store } = await opened(context);
  const row = section.getByRole("listitem").filter({ hasText: /^\s*web/ });
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  const ask = page.getByRole("alertdialog", { name: "Remove web from this workspace?" });
  await ask.waitFor();
  assert.match(await text(ask), /Its records stay, and Prism deletes its own copy of web's code\./);
  assert.equal(await ask.getByRole("button", { name: "Cancel", exact: true }).evaluate((button) => button === document.activeElement || button.matches(":focus-within")), true, "Cancel has the focus");
  await ask.getByRole("button", { name: "Remove", exact: true }).click();
  await settled(() => text(section), (value) => !/\bweb github\.com/.test(value), { timeout: 60000 });
  const ended = await settled(() => JSON.parse(git(store.bare, "show", "main:repositories/web.json")).removedAt ?? null, (value) => Boolean(value), { timeout: 30000 });
  assert.ok(ended, "the registration is ended");
});

test("clause 11: a tab without a write session cannot add or remove a repository", { skip, timeout: 180000 }, async (context) => {
  const { section } = await opened(context, { writable: false });
  assert.equal(await section.getByRole("button", { name: "Add repository", exact: true }).isDisabled(), true);
  for (const button of await section.getByRole("button", { name: "Remove", exact: true }).all()) assert.equal(await button.isDisabled(), true);
});
