import assert from "node:assert/strict";
import { mkdir, rename } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { launch, openPage, reviewUrl, settle, skip } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { isolateGit, place, projectWorkspaceId, startApp } from "./fixtures/workspace-view.mjs";

// A workspace whose folder is gone shows as Folder missing in the workspace menu and on its own page, with Remove beside its settings,
// and its page opens again by itself once the folder is back.

await isolateGit();

const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

async function app(context) {
  const where = await place(context);
  const prism = await startApp(context, where);
  const folders = {};
  for (const name of ["kept", "gone"]) {
    folders[name] = path.join(where.parent, name);
    await mkdir(path.join(folders[name], "docs"), { recursive: true });
    await prism.register(folders[name]);
  }
  await rename(folders.gone, `${folders.gone}.away`);
  const browser = await launch(context);
  const page = await openPage(browser, "about:blank", { viewport: { width: 1440, height: 900 } });
  const presented = await prism.control("present", { method: "POST", body: { open: true, acceptsGrant: true } });
  assert.equal(presented.status, 200, presented.body);
  const exchanged = page.waitForResponse((response) => response.url().endsWith("/api/write-session"));
  await page.goto(`${prism.viewer}/#write=${presented.json.writeGrant}`);
  assert.equal((await exchanged).status(), 200);
  return { prism, page, folders };
}

const menu = (page) => page.locator("#project-menu");
async function openMenu(page) {
  await page.waitForFunction(() => document.getElementById("project-button")?.hasAttribute("disabled") === false);
  await page.locator("#project-button").click();
}

test("the workspace menu marks a workspace whose folder is gone, keeps its settings beside Remove, and Remove takes it off the list", { skip, timeout: 120000 }, async (context) => {
  const { prism, page, folders } = await app(context);
  await page.goto(reviewUrl(`${prism.viewer}/w/${projectWorkspaceId(folders.kept)}`, "attention"));
  await settle(page);
  await openMenu(page);
  const row = menu(page).getByRole("menuitemradio", { name: /^gone/ });
  await row.waitFor();
  assert.match(await text(row), /folder missing/);
  assert.match(await text(row), new RegExp(folders.gone.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")));
  const gear = menu(page).getByRole("button", { name: "Settings of gone", exact: true });
  assert.equal(await gear.isDisabled(), true, "its settings cannot be read while the folder is gone");
  assert.equal(await menu(page).getByRole("button", { name: "Remove kept from the list", exact: true }).count(), 0, "a workspace whose folder is there has no Remove yet");
  await menu(page).getByRole("button", { name: "Remove gone from the list", exact: true }).click();
  const dialog = page.locator("#action-dialog");
  await settled(() => dialog.evaluate((element) => element.isOpen ?? element.hasAttribute("open")), Boolean);
  assert.match(await text(dialog), /Nothing is deleted/);
  await page.locator("#action-dialog-confirm").click();
  await settled(async () => (await prism.workspaces()).some((entry) => entry.id === projectWorkspaceId(folders.gone)), (listed) => listed === false);
  assert.deepEqual(page.errors, []);
});

test("the page of a workspace whose folder is gone says so, and loads by itself once the folder is back", { skip, timeout: 120000 }, async (context) => {
  const { prism, page, folders } = await app(context);
  await page.goto(`${prism.viewer}/w/${projectWorkspaceId(folders.gone)}/`);
  const empty = page.locator("prism-empty-state[data-folder-missing]");
  await empty.waitFor({ timeout: 20000 });
  assert.match(await text(empty), /Folder missing/);
  assert.match(await text(empty), /Remove from the list/);
  assert.equal(await page.locator("#project-label, #project").first().innerText().then((value) => value.includes("gone")), true, "the top bar names the workspace");
  await rename(`${folders.gone}.away`, folders.gone);
  await page.waitForFunction(() => !document.querySelector("prism-empty-state[data-folder-missing]"), null, { timeout: 30000 });
  assert.deepEqual(page.errors, []);
});
