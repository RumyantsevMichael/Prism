import assert from "node:assert/strict";
import test from "node:test";
import { skip } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { alias, bareRemote, isolateGit } from "./fixtures/workspace-view.mjs";
import { settingsPage, text } from "./fixtures/settings-window.mjs";

// Requirements: docs/requirements/project-settings.md §28.
// An add that the person stops watching still reaches the window: closing the Add a repository dialog while Prism clones lists the repository once the add ends,
// with its settings file waiting for Save.

await isolateGit();

test("closing the Add a repository dialog while it clones still lists the added repository and its unsaved settings file", { skip, timeout: 180000 }, async (context) => {
  const { page, where, window, note, openSection } = await settingsPage(context);
  const billing = await bareRemote(where.parent, "billing-code.git", { files: { "src/bill.go": "package bill\n" } });
  alias("https://github.com/acme/billing-worker.git", billing);
  const section = await openSection("Repositories");
  // The add's answer is held until the dialog has closed, as a slow clone holds it.
  let release;
  const closed = new Promise((resolve) => { release = resolve; });
  let answered = false;
  await page.route("**/api/actions/apply", async (route) => {
    const response = await route.fetch();
    await closed;
    await route.fulfill({ response });
    answered = true;
  });
  await section.getByRole("button", { name: "Add repository", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add a repository" });
  await dialog.getByRole("textbox", { name: "Repository address", exact: true }).fill("https://github.com/acme/billing-worker.git");
  const sent = page.waitForRequest((request) => request.url().endsWith("/api/actions/apply"));
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await sent;
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  release();
  await settled(() => answered, (value) => value === true, { timeout: 60000 });
  await settled(() => text(section), (value) => value.includes("billing-worker github.com/acme/billing-worker · main"), { timeout: 60000 });
  assert.equal(await window().getByRole("tree", { name: "Repositories", exact: true }).getByRole("treeitem", { name: "billing-worker", exact: true }).count(), 1);
  assert.equal(await settled(() => note(), (value) => value === "1 unsaved change"), "1 unsaved change");
});
