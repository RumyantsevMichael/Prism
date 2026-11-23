import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { escapes, launch, openPage, reviewUrl, settle, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { git, isolateGit, ok, server, workspace } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/project-settings.md §4, §5, §6, §13.
// Contract: docs/plans/workspace-management/slice.md clauses 45 to 48, 51 to 53; each test names the clauses it checks at the start of its title.
// The approved mockup is scripts/review-demo/mockups/workspace-management/mockup.html.
// Settings gains a Project section and one section per repository, each setting labelled with where it is kept and whom a change reaches.

await isolateGit();

const READ_ONLY = "This tab can only read. To make changes, run prism review in this project, or ask the agent to present the review.";
const STORE_NOTE = "These settings describe the whole project. A change here reaches everyone who shares the record store.";
const NO_STORE_NOTE = "This workspace has no record store, so each repository keeps these settings in its own configuration.";
const NOTICE = "Running sessions keep the settings they started with. Sessions started after this change use it.";
const CONFIG = "schemaVersion: 1\nrepository: api\nstore: ../store\nstack:\n  testCommand: node check.mjs\ncomponents:\n  billing:\n    folder: packages/billing\n  shared:\n    folder: packages/shared\n";
const NO_STORE = "schemaVersion: 1\nstack:\n  testCommand: node check.mjs\nproject:\n  tracker:\n    system: GitHub issues\n";

async function checkout(machine, content) {
  const remote = path.join(machine.parent, "api-remote.git");
  const root = path.join(machine.parent, "api");
  git(machine.parent, "init", "-q", "--bare", "-b", "main", remote);
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", "workflow.yaml"), content);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "configure Prism");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "-q", "-u", "origin", "main");
  git(root, "remote", "set-head", "origin", "main");
  return realpath(root);
}

// A review page of a checkout, writable through the one-time grant Prism's own opening gives unless writable is false.
async function fixture(context, { content = CONFIG, width = 1440, colorScheme = "light", writable = true } = {}) {
  const app = await useAppDirectory(context);
  const machine = { ...(await workspace(context)), app };
  const root = await checkout(machine, content);
  ok(await (await server(context, machine, root)).call("get_project_settings", {}));
  const { startReviewServer } = await import("../../dist/server/review/review-server.mjs");
  const opened = [];
  const review = await startReviewServer({ projectRoot: root, openBrowser: async (url) => { opened.push(url); return true; } });
  context.after(() => review.close());
  await review.open([]);
  const base = review.baseUrl.replace(/\/$/, "");
  const grant = new URLSearchParams(new URL(opened.at(-1)).hash.slice(1)).get("write");
  const browser = await launch(context);
  const url = writable ? `${reviewUrl(base, "attention")}#write=${grant}` : reviewUrl(base, "attention");
  const page = await openPage(browser, "about:blank", { viewport: { width, height: 900 }, colorScheme });
  const exchanged = writable ? page.waitForResponse((response) => response.url().endsWith("/api/write-session")) : null;
  await page.goto(url);
  if (exchanged) assert.equal((await exchanged).status(), 200);
  await settle(page);
  return { machine, root, base, page };
}

const dialog = (page) => page.getByRole("dialog", { name: "Settings" });
const region = (page, name) => dialog(page).getByRole("region", { name, exact: true });
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");

async function openSection(page, item, name) {
  await page.locator("#statusbar").getByRole("button", { name: "Settings", exact: true }).click();
  await dialog(page).waitFor();
  await dialog(page).getByRole("treeitem", { name: item, exact: true }).click();
  await region(page, name).waitFor();
}

test("clauses 45, 46: Settings lists Project and the repository after Record store, and Project shows each project-wide setting as kept for everyone who shares the store", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context);
  await openSection(page, "Project", "Project settings");
  const sections = (await dialog(page).getByRole("treeitem").allInnerTexts()).map((name) => name.trim());
  const store = sections.indexOf("Record store");
  assert.ok(store >= 0, JSON.stringify(sections));
  assert.deepEqual(sections.slice(store, store + 3), ["Record store", "Project", "Repository api"]);
  assert.ok(sections.indexOf("Prism's own runs") > store + 2, "the workspace's sections come before this computer's");
  const project = region(page, "Project settings");
  assert.match(await text(project.getByRole("status").first()), new RegExp(STORE_NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  for (const label of ["Product name", "One-line description", "Tracker", "Tracker labels", "Commit scopes", "Commit notes", "Constraints", "Run statistics"]) {
    assert.equal(await project.getByLabel(label, { exact: true }).count(), 1, `${label} has one control`);
  }
  assert.equal((await text(project)).match(/Everyone who shares the store/g)?.length, 8, "every row says whom a change reaches");
  assert.deepEqual(page.errors, []);
});

test("clauses 46, 48: changing a project-wide setting saves it to the store, and every agent reads it", { skip, timeout: 90000 }, async (context) => {
  const { page, machine, root } = await fixture(context);
  await openSection(page, "Project", "Project settings");
  const field = region(page, "Project settings").getByLabel("Tracker", { exact: true });
  await field.fill("GitHub issues");
  await field.press("Enter");
  const prism = await server(context, machine, root);
  const read = async () => ok(await prism.call("get_project_settings", {})).settings.find((setting) => setting.key === "project.tracker.system").value;
  assert.equal(await settled(read, "GitHub issues"), "GitHub issues");
});

test("clauses 47, 48: a repository's section shows its code-bound settings as kept on its branch, and a value that breaks a rule is marked beside its field", { skip, timeout: 90000 }, async (context) => {
  const { page, root } = await fixture(context);
  await openSection(page, "Repository api", "Repository api");
  const section = region(page, "Repository api");
  assert.match(await text(section), /api on main/);
  const field = section.getByLabel("Plans", { exact: true });
  await field.fill("/srv/plans");
  await field.press("Enter");
  assert.equal(await settled(() => field.getAttribute("aria-invalid"), "true"), "true");
  assert.match(await text(section), /relative to the project root|absolute/i, "the rule shows beside the field");
  assert.equal(await readFile(path.join(root, ".prism", "workflow.yaml"), "utf8"), CONFIG, "nothing is written");
  assert.equal(await section.getByLabel("Test command", { exact: true }).inputValue(), "node check.mjs", "the other rows keep their values");
});

test("clauses 46, 47: without a store the project-wide settings are kept in the repository and labelled with its branch", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context, { content: NO_STORE });
  await openSection(page, "Project", "Project settings");
  assert.match(await text(region(page, "Project settings")), new RegExp(NO_STORE_NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await dialog(page).getByRole("treeitem", { name: /^Repository / }).first().click();
  const section = dialog(page).getByRole("region", { name: /^Repository / });
  await section.waitFor();
  assert.equal(await section.getByLabel("Tracker", { exact: true }).inputValue(), "GitHub issues");
  assert.match(await text(section), / on main/);
});

test("clause 51: a repository section shows its components in a slot and offers no control to add or remove a repository or a component", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context);
  await openSection(page, "Repository api", "Repository api");
  const section = region(page, "Repository api");
  assert.match(await text(section), /Components: 2 declared\. You list and change them on the workspace page\./);
  assert.equal(await section.getByRole("button", { name: /add|remove/i }).count(), 0);
});

test("clause 52: a tab without a write session shows every value with its controls disabled and the read-only notice, and no text names a host", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context, { writable: false });
  await openSection(page, "Repository api", "Repository api");
  const section = region(page, "Repository api");
  const field = section.getByLabel("Test command", { exact: true });
  assert.equal(await field.inputValue(), "node check.mjs");
  assert.equal(await field.isDisabled(), true);
  assert.match(await text(section), new RegExp(READ_ONLY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await dialog(page).getByRole("treeitem", { name: "Project", exact: true }).click();
  const both = `${await text(section).catch(() => "")} ${await text(region(page, "Project settings"))}`;
  assert.doesNotMatch(both, /Claude|Codex/);
  assert.equal(NOTICE.includes("Claude"), false);
});

test("clause 53: both sections stay inside the dialog without sideways scrolling at each width, and a phone shows the section list then one section", { skip, timeout: 180000 }, async (context) => {
  for (const width of [390, 820, 1440]) {
    for (const colorScheme of ["light", "dark"]) {
      const { page } = await fixture(context, { width, colorScheme });
      await page.locator("#statusbar").getByRole("button", { name: "Settings", exact: true }).click();
      await dialog(page).waitFor();
      for (const [item, name] of [["Project", "Project settings"], ["Repository api", "Repository api"]]) {
        if (width === 390 && !(await dialog(page).getByRole("treeitem", { name: item, exact: true }).isVisible())) await dialog(page).getByRole("button", { name: /All settings|Back/ }).click();
        await dialog(page).getByRole("treeitem", { name: item, exact: true }).click();
        await region(page, name).waitFor();
        if (width === 390) assert.equal(await dialog(page).getByRole("treeitem", { name: item, exact: true }).isVisible(), false, "a phone shows one section at a time");
        assert.deepEqual(await escapes(page, "prism-dialog"), [], `${name} at ${width} ${colorScheme}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no sideways scroll at ${width}`);
      }
      assert.deepEqual(page.errors, []);
      await page.close();
    }
  }
});
