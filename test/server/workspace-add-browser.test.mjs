import assert from "node:assert/strict";
import test from "node:test";
import { launch, openPage, reviewUrl, settle, skip } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { git, isolateGit, networkStore, place, startApp, workspaceId } from "./fixtures/workspace-view.mjs";

// Requirements: docs/requirements/project-settings.md §19, §31.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 51 and 53; each test names the clauses it checks at the start of its title.
// The approved mockup is scripts/review-demo/mockups/workspace-management/mockup.html, scenes 11 to 13.
// Add workspace connects to an existing workspace or creates one in an empty repository, and the same dialog continues into that workspace's settings window.

await isolateGit();

const NO_COMMIT = "This repository holds no commit yet. Choose Create a new workspace to start one there.";
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

/** The review app with the workspace home's page open and writable unless writable is false, and stores to add: home, joined (a workspace), and empty (no commit). */
async function app(context, { writable = true } = {}) {
  const where = await place(context);
  const home = await networkStore(where, "home");
  const joined = await networkStore(where, "joined", { files: { "roadmap.json": `${JSON.stringify({ schemaVersion: 1, workspaceName: "Joined" })}\n` } });
  const empty = await networkStore(where, "empty", { files: null });
  const prism = await startApp(context, where);
  const browser = await launch(context);
  const page = await openPage(browser, "about:blank", { viewport: { width: 1440, height: 900 } });
  // The app gives one write grant at its opening: a writable page takes it, and otherwise the test's own request does.
  let headers;
  if (writable) {
    const presented = await prism.control("present", { method: "POST", body: { open: true, acceptsGrant: true } });
    assert.equal(presented.status, 200, presented.body);
    const exchanged = page.waitForResponse((response) => response.url().endsWith("/api/write-session"));
    await page.goto(`${prism.viewer}/#write=${presented.json.writeGrant}`);
    const answer = await exchanged;
    assert.equal(answer.status(), 200);
    headers = { "X-Prism-Write": (await answer.json()).token };
  } else {
    headers = await prism.grant();
  }
  const added = await prism.post("/api/workspaces", { url: home.url }, headers);
  assert.equal(added.status, 200, added.body);
  await page.goto(reviewUrl(`${prism.viewer}/w/${workspaceId(home.identity)}`, "attention"));
  await settle(page);
  return { prism, page, home, joined, empty };
}

const adding = (page) => page.getByRole("dialog", { name: "Add a workspace" });
const window = (page) => page.getByRole("dialog", { name: "Workspace settings" });

async function openAdd(page) {
  await page.waitForFunction(() => document.getElementById("project-button")?.hasAttribute("disabled") === false);
  await page.locator("#project-button").click();
  await page.locator("#project-menu").getByRole("menuitem", { name: /^Add workspace/ }).click();
}

test("clause 51: Add workspace asks what to do, and each choice shows its own fields and button", { skip, timeout: 120000 }, async (context) => {
  const { page } = await app(context);
  await openAdd(page);
  const dialog = adding(page);
  await dialog.waitFor();
  assert.match(await text(dialog), /What do you want to do\?/);
  assert.match(await text(dialog), /Your team already uses Prism, or you set it up on another computer\./);
  assert.match(await text(dialog), /Start a workspace for a project that does not use Prism yet\./);
  await dialog.getByRole("radio", { name: /^Connect to an existing workspace/ }).click();
  assert.equal(await dialog.getByRole("textbox", { name: "Workspace address", exact: true }).count(), 1);
  assert.equal(await dialog.getByRole("button", { name: "Connect", exact: true }).count(), 1);
  await dialog.getByRole("radio", { name: /^Create a new workspace/ }).click();
  assert.match(await text(dialog), /Before you start/);
  for (const label of ["Workspace name", "Empty repository address"]) assert.equal(await dialog.getByRole("textbox", { name: label, exact: true }).count(), 1, label);
  assert.equal(await dialog.getByRole("button", { name: "Create", exact: true }).count(), 1);
  assert.deepEqual(page.errors, []);
});

test("clause 53: Create continues into the new workspace's window on Repositories, and closing it leaves the page as it was", { skip, timeout: 180000 }, async (context) => {
  const { prism, page, empty } = await app(context);
  const address = page.url();
  await openAdd(page);
  const dialog = adding(page);
  await dialog.getByRole("radio", { name: /^Create a new workspace/ }).click();
  await dialog.getByRole("textbox", { name: "Workspace name", exact: true }).fill("Exports");
  await dialog.getByRole("textbox", { name: "Empty repository address", exact: true }).fill(empty.url);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await window(page).waitFor({ timeout: 60000 });
  await window(page).getByRole("region", { name: "Repositories", exact: true }).waitFor();
  assert.match(await text(window(page)), /Exports created/);
  assert.equal(await window(page).getByRole("button", { name: "Open Exports", exact: true }).count(), 1);
  assert.equal(JSON.parse(git(empty.bare, "show", "main:roadmap.json")).workspaceName, "Exports");
  assert.ok((await prism.workspaces()).some((entry) => entry.id === workspaceId(empty.identity)));
  await window(page).getByRole("button", { name: "Close", exact: true }).first().click();
  await window(page).waitFor({ state: "hidden" });
  assert.equal(page.url(), address);
  await page.locator("#project-button").click();
  assert.equal(await page.locator("#project-menu").getByRole("menuitemradio", { name: /Exports/ }).count(), 1, "the selector lists the new workspace");
});

test("clause 53: Connect continues into the joined workspace's window on Project, and Open goes to its page", { skip, timeout: 180000 }, async (context) => {
  const { page, joined } = await app(context);
  await openAdd(page);
  const dialog = adding(page);
  await dialog.getByRole("radio", { name: /^Connect to an existing workspace/ }).click();
  await dialog.getByRole("textbox", { name: "Workspace address", exact: true }).fill(joined.url);
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await window(page).waitFor({ timeout: 60000 });
  await window(page).getByRole("region", { name: "Project", exact: true }).waitFor();
  assert.match(await text(window(page)), /Added Joined\./);
  await window(page).getByRole("button", { name: "Open Joined", exact: true }).click();
  await settled(() => page.url(), (url) => url.includes(`/w/${workspaceId(joined.identity)}/`));
});

test("clause 53: Connect to a repository without a commit is refused beside the address, and Create's bad name beside the name", { skip, timeout: 180000 }, async (context) => {
  const { page, empty, joined } = await app(context);
  await openAdd(page);
  const dialog = adding(page);
  await dialog.getByRole("radio", { name: /^Connect to an existing workspace/ }).click();
  const address = dialog.getByRole("textbox", { name: "Workspace address", exact: true });
  await address.fill(empty.url);
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await settled(() => text(dialog), (value) => value.includes(NO_COMMIT), { timeout: 60000 });
  assert.equal(await address.getAttribute("aria-invalid"), "true");
  await dialog.getByRole("radio", { name: /^Create a new workspace/ }).click();
  await dialog.getByRole("textbox", { name: "Workspace name", exact: true }).fill(" padded");
  await dialog.getByRole("textbox", { name: "Empty repository address", exact: true }).fill(joined.url);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await settled(() => dialog.getByRole("textbox", { name: "Workspace name", exact: true }).getAttribute("aria-invalid"), (value) => value === "true", { timeout: 60000 });
  assert.equal(await window(page).count(), 0, "no window opens on a refusal");
});

test("clause 51: a tab without a write session is told so instead of opening the dialog", { skip, timeout: 120000 }, async (context) => {
  const { page } = await app(context, { writable: false });
  await openAdd(page);
  assert.equal(await adding(page).isVisible(), false);
  assert.match(await text(page.locator("body")), /This tab can only read/);
});
