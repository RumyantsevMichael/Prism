import assert from "node:assert/strict";
import test from "node:test";
import { skip } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { isolateGit } from "./fixtures/workspace-view.mjs";
import { settingsPage, text } from "./fixtures/settings-window.mjs";

await isolateGit();

// The element that holds the keyboard focus, through open shadow roots, with its text.
const focused = (page) => page.evaluate(() => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const host = active?.getRootNode?.()?.host ?? active;
  return { tag: active?.tagName ?? "", host: host?.tagName ?? "", text: (host?.textContent ?? "").trim().slice(0, 60) };
});

test("a repository pushed to a new branch holds no unsaved change after a later save of another part", { skip, timeout: 180000 }, async (context) => {
  const { protect, openSection, window, page, note } = await settingsPage(context);
  await protect("api");
  const api = await openSection("api");
  await api.getByRole("textbox", { name: "How to check a change" }).fill("Checked by a reviewer.");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => text(api), (value) => value.includes("did not accept the change"), { timeout: 60000 });
  await api.getByRole("button", { name: "Push to a new branch", exact: true }).click();
  await settled(() => text(api), (value) => value.includes("Pushed to prism/settings-api"), { timeout: 60000 });

  const project = await openSection("Project");
  await project.getByRole("textbox", { name: "Workspace name", exact: true }).fill("Exports");
  await settled(() => note(), (value) => value.startsWith("1 unsaved change"));
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => note(), (value) => value === "All changes saved", { timeout: 60000 });

  assert.equal(await window().getByRole("button", { name: "Save", exact: true }).isDisabled(), true, "nothing is left to save");
  const dismiss = window().locator('prism-button[slot="footer"]').first();
  assert.equal((await dismiss.textContent()).trim(), "Close", "the footer offers Close, not Cancel");
  const again = await openSection("api");
  assert.equal(await again.getByRole("textbox", { name: "How to check a change" }).inputValue(), "Checked by a reviewer.", "the field keeps the value on the new branch");
  await dismiss.click();
  await window().waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("alertdialog").count(), 0, "closing asks no discard question");
});

test("a button inside a section keeps the keyboard focus inside the window after the section is drawn again", { skip, timeout: 180000 }, async (context) => {
  const { protect, openSection, window, page } = await settingsPage(context);
  await protect("api");

  const repositories = await openSection("Repositories");
  await repositories.getByRole("button", { name: "Settings" }).first().focus();
  await page.keyboard.press("Enter");
  let now = await focused(page);
  assert.equal(now.tag, "H3", "a row's Settings moves the focus to the opened section's heading");

  const web = await openSection("web");
  await web.getByRole("button", { name: "Update format", exact: true }).focus();
  await page.keyboard.press("Enter");
  now = await focused(page);
  assert.equal(now.tag, "H3", "Update format, which turns disabled, moves the focus to the section's heading");

  const api = await openSection("api");
  await api.getByRole("textbox", { name: "How to check a change" }).fill("Checked by a reviewer.");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => text(api), (value) => value.includes("did not accept the change"), { timeout: 60000 });
  await api.getByRole("button", { name: "Show Git's message", exact: true }).focus();
  await page.keyboard.press("Enter");
  await settled(() => focused(page), (value) => value.host === "PRISM-BUTTON" && value.text === "Hide Git's message");
  await page.keyboard.press("Enter");
  await settled(() => focused(page), (value) => value.host === "PRISM-BUTTON" && value.text === "Show Git's message");

  await api.getByRole("button", { name: "Push to a new branch", exact: true }).focus();
  await page.keyboard.press("Enter");
  await settled(() => text(api), (value) => value.includes("Pushed to prism/settings-api"), { timeout: 60000 });
  now = await focused(page);
  assert.notEqual(now.tag, "BODY", "Push to a new branch leaves the focus in the window");
  assert.equal(await window().evaluate((dialog) => {
    let active = document.activeElement;
    return Boolean(active && (dialog === active || dialog.contains(active)));
  }), true);
});
