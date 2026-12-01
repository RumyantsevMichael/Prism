import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import test from "node:test";
import { isolateGit } from "./fixtures/workspace-view.mjs";
import { launch, skip } from "./fixtures/kit-browser.mjs";
import { open } from "./fixtures/places-browser.mjs";
import { codePlaceWorkspace } from "./fixtures/code-place.mjs";

// Requirements: docs/requirements/code-place.md §2, §18, §24.
// The app builds a changed view out of sight beside the one showing, so a click on the tree still showing must reach the page being built.
const environment = await isolateGit();

const cleanups = [];
const suite = { after: (cleanup) => cleanups.push(cleanup) };
// The app and the browser close before their Git settings and data folder go, since Windows refuses to delete a file that a running Git process holds.
test.after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await rm(environment, { recursive: true, force: true });
});
const TIMEOUT = { skip, timeout: 600000 };

const tree = (page) => page.getByRole("tree", { name: "Files of every repository" });
const treeRow = (page, name) => tree(page).getByRole("treeitem", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) }).first();
const expanded = (page, label) => page.waitForFunction((name) => [...document.querySelectorAll("prism-tree-item")].some((node) => node.getAttribute("label") === name && node.hasAttribute("expanded") && !node.closest(".artifact-stage")), label, { timeout: 20000 });

test("a folder clicked on the view still showing while the app builds the next view opens in the view that replaces it", TIMEOUT, async () => {
  const built = await codePlaceWorkspace(suite);
  await built.ready("place");
  const browser = await launch(suite);
  const page = await open(browser, `${built.prism.viewer}/w/${built.id}`, "code");
  await tree(page).waitFor({ timeout: 20000 });
  for (const name of ["api", "src", "retry"]) {
    await treeRow(page, name).locator(":scope > a").first().click();
    await expanded(page, name);
  }
  // Opening a file swaps only the file pane, while going back to the Code page's own address builds the next view out of sight;
  // once its tree is drawn there, infra is clicked on the view still showing.
  await treeRow(page, "strategy.ts").locator(":scope > a").first().click();
  await page.getByRole("group", { name: "Versions of this file" }).waitFor({ timeout: 20000 });
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector(".artifact-stage prism-tree")) return;
      observer.disconnect();
      const shown = [...document.querySelectorAll('prism-tree-item[data-code-repository="infra"]')].find((node) => !node.closest(".artifact-stage"));
      globalThis.clickedInfra = Boolean(shown);
      shown?.querySelector(":scope > a")?.click();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page.goBack();
  await page.waitForFunction(() => globalThis.clickedInfra !== undefined, null, { timeout: 20000 });
  assert.equal(await page.evaluate(() => globalThis.clickedInfra), true, "infra was clicked while the next view was built");
  await expanded(page, "infra");
  for (const name of ["api", "src", "retry"]) assert.equal(await treeRow(page, name).getAttribute("aria-expanded"), "true", `${name} stays open`);
});
