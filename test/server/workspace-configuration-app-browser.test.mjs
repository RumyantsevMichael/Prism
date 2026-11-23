import assert from "node:assert/strict";
import test from "node:test";
import { launch, openPage, reviewUrl, settle, skip } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { isolateGit, networkStore, place, startApp, storeCheckout, workspaceId } from "./fixtures/workspace-view.mjs";

// Requirements: docs/requirements/project-settings.md §6, §18, §19.
// Contract: docs/plans/workspace-management/slice.md clauses 46, 47, 50, and 58 to 60; each test names the clauses it checks at the start of its title.
// The approved mockup is scripts/review-demo/mockups/workspace-management/mockup.html.
// In the review app, which serves each workspace under its own address, the tests answer every write through the page, since the app gives one write grant; the context selector configures any workspace it lists,
// and adding a workspace continues from its store address into that workspace's configuration in the same window.

await isolateGit();

const STORE_NOTE = "These settings describe the whole project. A change here reaches everyone who shares the record store.";
const NO_CHECKOUT = "No checkout of this workspace is on this computer, so only its project-wide settings can change here.";
const escaped = (value) => new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
const yaml = (repository, store) => `schemaVersion: 1\nrepository: ${repository}\nstore: ${store}\nstoreSync: on\nstack:\n  testCommand: node check.mjs\n`;

/**
 * The review app with two workspaces, store and other, each served by a registered checkout, and a third store that only the Add workspace window adds,
 * open on store's page with the one write grant the app's opening gives.
 */
async function app(context, { width = 1440 } = {}) {
  const where = await place(context);
  const store = await networkStore(where, "store");
  const other = await networkStore(where, "other");
  const third = await networkStore(where, "third");
  const prism = await startApp(context, where);
  for (const [name, remote] of [["api", store], ["web", other]]) {
    await prism.register(await storeCheckout(context, where, name, remote.url, { files: { ".prism/workflow.yaml": yaml(name, remote.url) } }));
  }
  const ids = { store: workspaceId(store.identity), other: workspaceId(other.identity), third: workspaceId(third.identity) };
  const presented = await prism.control("present", { method: "POST", body: { open: true, acceptsGrant: true } });
  assert.equal(presented.status, 200, presented.body);
  assert.ok(presented.json.writeGrant, presented.body);
  const browser = await launch(context);
  const page = await openPage(browser, "about:blank", { viewport: { width, height: 900 } });
  const exchanged = page.waitForResponse((response) => response.url().endsWith("/api/write-session"));
  await page.goto(`${reviewUrl(`${prism.viewer}/w/${ids.store}`, "attention")}#write=${presented.json.writeGrant}`);
  assert.equal((await exchanged).status(), 200);
  await settle(page);
  return { prism, page, ids, third };
}

async function addThird(page, third) {
  await openSelector(page);
  await page.locator("#project-menu").getByRole("menuitem", { name: /^Add workspace/ }).click();
  await adding(page).getByLabel("Store address", { exact: true }).fill(third.url);
  await adding(page).getByRole("button", { name: "Add workspace", exact: true }).click();
  await configuration(page).waitFor({ timeout: 60000 });
}

const configuration = (page) => page.getByRole("dialog", { name: "Workspace configuration" });
const adding = (page) => page.getByRole("dialog", { name: "Add a workspace" });
const region = (page, name) => configuration(page).getByRole("region", { name, exact: true });
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");

// The context selector's button is enabled once the page has read the workspaces it lists.
async function openSelector(page) {
  await page.waitForFunction(() => document.getElementById("project-button")?.hasAttribute("disabled") === false);
  await page.locator("#project-button").click();
}
const tracker = async (prism, id) => (await prism.get(`/w/${id}/api/project-settings`)).json?.project?.settings?.find((setting) => setting.key === "project.tracker.system")?.value ?? null;

async function openMenu(page) {
  await openSelector(page);
  await page.locator("#project-menu").getByRole("menuitemradio", { name: /other/ }).waitFor();
}

test("clauses 46, 47: each listed workspace has its Configure button, and configuring another workspace reads and writes only that workspace without leaving this page", { skip, timeout: 120000 }, async (context) => {
  const { prism, page, ids } = await app(context);
  const address = page.url();
  await openMenu(page);
  for (const name of ["store", "other"]) assert.equal(await page.locator("#project-menu").getByRole("button", { name: `Configure ${name}`, exact: true }).count(), 1, `${name} has its button`);
  const read = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith(`/w/${ids.other}/api/project-settings`));
  await page.locator("#project-menu").getByRole("button", { name: "Configure other", exact: true }).click();
  await configuration(page).waitFor();
  await read;
  assert.match(await text(configuration(page)), /other/, "the window names the workspace it configures");
  assert.equal(page.url(), address, "the open page stays where it was");
  await configuration(page).getByRole("treeitem", { name: "Project", exact: true }).click();
  const project = region(page, "Project settings");
  await project.waitFor();
  assert.match(await text(project), escaped(STORE_NOTE));
  const field = project.getByLabel("Tracker", { exact: true });
  await field.fill("Linear");
  await field.press("Enter");
  assert.equal(await settled(() => tracker(prism, ids.other), "Linear"), "Linear", "the change reaches the configured workspace's store");
  assert.notEqual(await tracker(prism, ids.store), "Linear", "the open page's workspace is unchanged");
  assert.equal(page.url(), address);
  assert.deepEqual(page.errors, []);
});

test("clause 60: a workspace that no checkout here serves shows its project-wide settings and says why no repository can change", { skip, timeout: 120000 }, async (context) => {
  const { prism, page, ids, third } = await app(context);
  await addThird(page, third);
  assert.match(await settled(() => text(configuration(page)), (value) => value.includes(NO_CHECKOUT)), escaped(NO_CHECKOUT));
  assert.equal(await configuration(page).getByRole("treeitem", { name: /^Repository / }).count(), 0);
  await configuration(page).getByRole("treeitem", { name: "Project", exact: true }).click();
  const field = region(page, "Project settings").getByLabel("Tracker", { exact: true });
  assert.equal(await field.isDisabled(), false);
  await field.fill("Jira");
  await field.press("Enter");
  assert.equal(await settled(() => tracker(prism, ids.third), "Jira"), "Jira", "the change reaches the added workspace's store");
});

test("clause 50: the workspace name saves to the store and renames the workspace in the context selector, and a name that breaks the rule is marked beside its field", { skip, timeout: 120000 }, async (context) => {
  const { prism, page, ids } = await app(context);
  await openMenu(page);
  await page.locator("#project-menu").getByRole("button", { name: "Configure other", exact: true }).click();
  await configuration(page).getByRole("treeitem", { name: "Project", exact: true }).click();
  const field = region(page, "Project settings").getByLabel("Workspace name", { exact: true });
  assert.equal(await field.inputValue(), "other");
  await field.fill("x".repeat(65));
  await field.press("Enter");
  assert.equal(await settled(() => field.getAttribute("aria-invalid"), "true"), "true");
  assert.match(await text(region(page, "Project settings")), /at most 64 characters/);
  const name = async () => (await prism.workspaces()).find((entry) => entry.id === ids.other)?.name;
  assert.equal(await name(), "other", "nothing is written");
  await field.fill("Billing records");
  await field.press("Enter");
  assert.equal(await settled(name, "Billing records"), "Billing records");
  await page.keyboard.press("Escape");
  await openSelector(page);
  assert.equal(await settled(() => page.locator("#project-menu").getByRole("button", { name: "Configure Billing records", exact: true }).count(), 1), 1);
});

test("clauses 58, 59: Add workspace opens the window at its store address step, and once the store is cloned the same window continues into the new workspace's configuration", { skip, timeout: 120000 }, async (context) => {
  const { prism, page, ids, third } = await app(context);
  await page.evaluate(() => {
    window.__closed = 0;
    document.addEventListener("prism-close", () => { window.__closed += 1; }, true);
  });
  await openSelector(page);
  await page.locator("#project-menu").getByRole("menuitem", { name: /^Add workspace/ }).click();
  await adding(page).waitFor();
  const steps = adding(page).getByRole("list", { name: "Add a workspace" }).getByRole("listitem");
  assert.deepEqual((await steps.locator(".prism-step-name").allInnerTexts()).map((step) => step.trim()), ["Store address", "Configuration"]);
  assert.equal(await steps.nth(0).getAttribute("aria-current"), "step");
  await adding(page).getByRole("button", { name: "Add workspace", exact: true }).click();
  assert.match(await text(adding(page)), /Give the store's address\./);
  await adding(page).getByLabel("Store address", { exact: true }).fill(third.url);
  await adding(page).getByRole("button", { name: "Add workspace", exact: true }).click();
  await configuration(page).waitFor({ timeout: 60000 });
  assert.equal(await page.evaluate(() => window.__closed), 0, "the window never closed");
  assert.equal(await page.getByRole("dialog").count(), 1, "one window moved on to the next step");
  const done = configuration(page).getByRole("list", { name: "Add a workspace" }).getByRole("listitem");
  assert.equal(await done.nth(1).getAttribute("aria-current"), "step", "Configuration is the current step");
  assert.match(await text(configuration(page)), /Added third\./);
  await configuration(page).getByRole("treeitem", { name: "Project", exact: true }).click();
  const field = region(page, "Project settings").getByLabel("Workspace name", { exact: true });
  assert.equal(await field.inputValue(), "third");
  await field.fill("Exports");
  await field.press("Enter");
  assert.equal(await settled(async () => (await prism.workspaces()).find((entry) => entry.id === ids.third)?.name, "Exports"), "Exports");
  await configuration(page).getByRole("button", { name: "Open Exports", exact: true }).click();
  assert.equal(await settled(() => new URL(page.url()).pathname.includes(`/w/${ids.third}/`), true), true, "Open goes to the new workspace's page");
  assert.deepEqual(page.errors, []);
});
