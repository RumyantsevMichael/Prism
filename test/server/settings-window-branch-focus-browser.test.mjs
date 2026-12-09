import assert from "node:assert/strict";
import { chmod, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { skip } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { isolateGit } from "./fixtures/workspace-view.mjs";
import { settingsPage, text } from "./fixtures/settings-window.mjs";
import { API_CONFIG, teammatePush } from "./fixtures/workspace-settings.mjs";

await isolateGit();

// A pre-receive hook that refuses main and takes a few seconds to accept any other branch, so a push to a new branch is still running while the
// person moves the focus or types.
async function slowProtect(bare) {
  const hook = path.join(bare, "hooks", "pre-receive");
  await writeFile(hook, ["#!/bin/sh", "while read old new ref; do", "  if [ \"$ref\" = \"refs/heads/main\" ]; then echo refused >&2; exit 1; fi", "  sleep 3", "done", "exit 0", ""].join("\n"));
  await chmod(hook, 0o755);
}

// Waits until Prism's clone of api holds the teammate's push, which a workspace fetch brings in on its own schedule, so the window's next read is sure to show it.
async function fetchedTeammate(repository) {
  const value = async () => String((await repository("api"))?.settings?.find((setting) => setting.key === "verification")?.value ?? "");
  await settled(value, (shown) => shown.includes("Teammate check."), { timeout: 60000 });
}

// Saves api's check, which main refuses, and pushes it to a new branch.
async function pushToBranch({ openSection, window }, value) {
  const api = await openSection("api");
  await api.getByRole("textbox", { name: "How to check a change" }).fill(value);
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => text(api), (shown) => shown.includes("did not accept the change"), { timeout: 60000 });
  await api.getByRole("button", { name: "Push to a new branch", exact: true }).click();
  await settled(() => text(api), (shown) => shown.includes("Pushed to prism/settings-api"), { timeout: 60000 });
  return api;
}

// Whether the keyboard focus is inside the open settings window.
const focusInWindow = (window) => window().evaluate((dialog) => {
  const active = document.activeElement;
  return Boolean(active && active !== document.body && (dialog === active || dialog.contains(active)));
});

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

test("a teammate's change on the default branch after a push shows beside the field, and Save sends the pushed value with the current revision", { skip, timeout: 240000 }, async (context) => {
  const settings = await settingsPage(context);
  const { protect, openSection, window, note, remotes, where, repository } = settings;
  await protect("api");
  await pushToBranch(settings, "Pushed value.");
  await rm(path.join(remotes.api, "hooks", "pre-receive"));
  await teammatePush(where, remotes.api, { ".prism/workflow.yaml": API_CONFIG.replace("Run the exporter against the fixtures.", "Teammate check.") });
  await fetchedTeammate(repository);

  const project = await openSection("Project");
  await project.getByRole("textbox", { name: "Workspace name", exact: true }).fill("Exports");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => note(), (value) => !value.startsWith("Saving") && !value.includes("unsaved"), { timeout: 60000 });
  const api = await openSection("api");
  assert.match(await text(api), /Saved now: Teammate check\./, "the default branch's new value shows beside the field");
  assert.equal(await api.getByRole("textbox", { name: "How to check a change" }).inputValue(), "Pushed value.");
  assert.equal(await window().getByRole("button", { name: "Save", exact: true }).isDisabled(), false, "the pushed value counts as a change again");

  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => note(), (value) => value === "All changes saved", { timeout: 60000 });
  const saved = (await repository("api")).settings.find((setting) => setting.key === "verification")?.value;
  assert.match(String(saved), /Pushed value\./, "Save replaced the teammate's value with the one the person saw");
});

test("a keyboard Save from the footer leaves the focus in the window", { skip, timeout: 180000 }, async (context) => {
  const { openSection, window, page, note } = await settingsPage(context);
  const project = await openSection("Project");
  await project.getByRole("textbox", { name: "Workspace name", exact: true }).fill("Exports");
  await window().getByRole("button", { name: "Save", exact: true }).focus();
  await page.keyboard.press("Enter");
  await settled(() => note(), (value) => value === "All changes saved", { timeout: 60000 });
  assert.equal(await focusInWindow(window), true);
  assert.equal((await focused(page)).text, "Close", "the footer's Close takes the focus from the disabled Save");
});

test("a field and a navigation item focused while a push runs keep the focus after it ends", { skip, timeout: 240000 }, async (context) => {
  const { openSection, window, page, remotes } = await settingsPage(context);
  await slowProtect(remotes.api);
  const api = await openSection("api");
  const field = api.getByRole("textbox", { name: "How to check a change" });
  await field.fill("Pushed value.");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => text(api), (shown) => shown.includes("did not accept the change"), { timeout: 60000 });
  await api.getByRole("button", { name: "Push to a new branch", exact: true }).click();
  await field.focus();
  await page.keyboard.press("End");
  await page.keyboard.type(" More");
  await settled(() => text(api), (shown) => shown.includes("Pushed to"), { timeout: 60000 });
  await page.keyboard.type("X");
  assert.equal(await field.inputValue(), "Pushed value. MoreX", "typing goes on in the same field");

  await field.fill("Pushed again.");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => text(api), (shown) => shown.includes("did not accept the change"), { timeout: 60000 });
  await api.getByRole("button", { name: "Push to a new branch", exact: true }).click();
  await window().getByRole("tree", { name: "Sections" }).getByRole("treeitem", { name: "Project" }).focus();
  await settled(() => text(api), (shown) => shown.includes("Pushed to"), { timeout: 60000 });
  assert.equal(await focusInWindow(window), true);
  assert.equal(await window().getByRole("tree", { name: "Sections" }).getByRole("treeitem", { name: "Project" }).evaluate((item) => item === document.activeElement), true, "the navigation item keeps the focus");
});

test("a setting the person never changed takes a teammate's newer value after a save of another part, and no later Save sends it back", { skip, timeout: 240000 }, async (context) => {
  const { openSection, window, note, remotes, where, repository } = await settingsPage(context);
  await openSection("api");
  await teammatePush(where, remotes.api, { ".prism/workflow.yaml": API_CONFIG.replace("Run the exporter against the fixtures.", "Teammate check.") });
  await fetchedTeammate(repository);
  const project = await openSection("Project");
  await project.getByRole("textbox", { name: "Workspace name", exact: true }).fill("Exports");
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => note(), (value) => value === "All changes saved", { timeout: 60000 });
  assert.equal(await window().getByRole("button", { name: "Save", exact: true }).isDisabled(), true, "the untouched setting counts as no change");
  const api = await openSection("api");
  assert.match(await api.getByRole("textbox", { name: "How to check a change" }).inputValue(), /Teammate check\./, "the field shows the teammate's value");

  const again = await openSection("Project");
  await again.getByRole("textbox", { name: "Workspace name", exact: true }).fill("Exports 2");
  await settled(() => note(), (value) => value.startsWith("1 unsaved change"));
  await window().getByRole("button", { name: "Save", exact: true }).click();
  await settled(() => note(), (value) => value === "All changes saved", { timeout: 60000 });
  const stored = (await repository("api")).settings.find((setting) => setting.key === "verification")?.value;
  assert.match(String(stored), /Teammate check\./, "a later Save leaves the teammate's value in place");
});
