import assert from "node:assert/strict";
import test from "node:test";
import { skip } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { isolateGit } from "./fixtures/workspace-view.mjs";
import { settingsPage, text } from "./fixtures/settings-window.mjs";

await isolateGit();

// The workspace selector's own label follows a rename at the app's next list of workspaces, without a page load.
test("a workspace renamed in the settings window shows its new name on the workspace selector without a page load", { skip, timeout: 180000 }, async (context) => {
  const { openSection, window, note, page } = await settingsPage(context);
  const label = () => text(page.locator("#project"));
  const before = await label();
  assert.notEqual(before, "Exports Renamed");
  const project = await openSection("Project");
  await project.getByRole("textbox", { name: "Workspace name", exact: true }).fill("Exports Renamed");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => note(), (value) => value === "All changes saved", { timeout: 60000 });
  assert.equal(await settled(label, "Exports Renamed", { timeout: 20000 }), "Exports Renamed", "the selector's label shows the new name");
  assert.match(await page.title(), /^Exports Renamed/, "the page title follows the label");
});
