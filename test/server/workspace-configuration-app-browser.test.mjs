import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { skip } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { git, isolateGit, networkStore, sha16, workspaceId } from "./fixtures/workspace-view.mjs";
import { settingsPage, text } from "./fixtures/settings-window.mjs";

// Requirements: docs/requirements/project-settings.md §20, §22, §23.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 32, 38, 40, and 44; each test names the clauses it checks at the start of its title.
// The approved mockup is scripts/review-demo/mockups/workspace-management/mockup.html.
// In the review app, which serves each workspace under its own address, the window configures whichever listed workspace's gear opened it,
// and a save that Git cannot finish keeps the person's values and says why.

await isolateGit();

test("clause 32: the gear of another listed workspace configures only that workspace and leaves this page as it was", { skip, timeout: 180000 }, async (context) => {
  const { where, prism, headers, page, openWindow, openSection, window, note, settings } = await settingsPage(context);
  const other = await networkStore(where, "other");
  const added = await prism.post("/api/workspaces", { url: other.url }, headers);
  assert.equal(added.status, 200, added.body);
  const otherId = workspaceId(other.identity);
  const address = page.url();
  const writes = [];
  page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/api/actions/apply")) writes.push(new URL(request.url()).pathname); });
  await page.reload();
  await openWindow("other");
  assert.match(await text(window()), /other/);
  const project = await openSection("Project");
  assert.equal(await project.getByRole("textbox", { name: "Workspace address", exact: true }).inputValue(), other.url);
  await project.getByRole("textbox", { name: "Workspace name", exact: true }).fill("Other things");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  assert.equal(await settled(() => note(), (value) => value === "All changes saved", { timeout: 60000 }), "All changes saved");
  assert.deepEqual([...new Set(writes)], [new URL(`${prism.viewer}/w/${otherId}/api/actions/apply`).pathname], "the save goes to the other workspace's base");
  const otherSettings = await prism.get(`/w/${otherId}/api/project-settings`);
  assert.equal(otherSettings.json.workspace.name, "Other things");
  assert.notEqual((await settings()).workspace.name, "Other things", "this page's workspace is unchanged");
  assert.equal(page.url(), address);
  assert.deepEqual(page.errors, []);
});

test("clauses 38, 40: the footer says which parts were saved and which were not", { skip, timeout: 180000 }, async (context) => {
  const { protect, openSection, window, note } = await settingsPage(context);
  await protect("api");
  const project = await openSection("Project");
  await project.getByRole("textbox", { name: "Workspace name", exact: true }).fill("Exports");
  const api = await openSection("api");
  await api.getByRole("textbox", { name: "How to check a change" }).fill("Refused.");
  assert.equal(await note(), "2 unsaved changes");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  assert.equal(await settled(() => note(), (value) => value.includes("not saved yet"), { timeout: 60000 }), "Project settings saved · api not saved yet");
  assert.equal(await window().getByRole("button", { name: "Save", exact: true }).isDisabled(), false, "api's change is still unsaved");
});

test("clause 44: a push that Git cannot finish shows its reason in a danger banner and keeps the person's value", { skip, timeout: 180000 }, async (context) => {
  const { where, openSection, window } = await settingsPage(context);
  const clone = path.join(where.app, "code", `${sha16("github.com/acme/api")}.git`);
  const api = await openSection("api");
  git(clone, "remote", "set-url", "--push", "origin", path.join(where.parent, "nowhere.git"));
  await api.getByRole("textbox", { name: "How to check a change" }).fill("Never lands.");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  const banner = api.locator("prism-banner[tone=danger]");
  await banner.waitFor({ timeout: 60000 });
  assert.match(await text(banner), /nowhere\.git|does not appear to be a git repository|Could not read/);
  assert.equal(await api.getByRole("textbox", { name: "How to check a change" }).inputValue(), "Never lands.");
});
