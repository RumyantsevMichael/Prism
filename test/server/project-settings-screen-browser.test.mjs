import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { escapes, launch, openPage, reviewUrl, settle, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { git, isolateGit, ok, server, workspace } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/project-settings.md §5, §6, §13, §18.
// Contract: docs/plans/workspace-management/slice.md clauses 45 to 49, 51, 52, and 55 to 57; each test names the clauses it checks at the start of its title.
// The approved mockup is scripts/review-demo/mockups/workspace-management/mockup.html.
// Settings keeps the person's own and the app's sections, and the context selector opens each workspace's configuration window,
// whose every setting says where it is kept and whom a change reaches. These tests run a session server, whose context selector holds its one project.

await isolateGit();

const READ_ONLY = "This tab can only read. To make changes, run prism review in this project, or ask the agent to present the review.";
const STORE_NOTE = "These settings describe the whole project. A change here reaches everyone who shares the record store.";
const NO_STORE_NOTE = "This workspace has no record store, so each repository keeps these settings in its own configuration.";
const NOTICE = "Running sessions keep the settings they started with. Sessions started after this change use it.";
const SETTINGS_SECTIONS = ["Appearance", "Layout", "Personal", "Record store", "Prism's own runs", "Coding agents", "About Prism"];
const CONFIG = "schemaVersion: 1\nrepository: api\nstore: ../store\nstack:\n  testCommand: node check.mjs\ncomponents:\n  billing:\n    folder: packages/billing\n  shared:\n    folder: packages/shared\n";
const NO_STORE = "schemaVersion: 1\nstack:\n  testCommand: node check.mjs\nproject:\n  tracker:\n    system: GitHub issues\n";
const escaped = (value) => new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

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

const settings = (page) => page.getByRole("dialog", { name: "Settings" });
const configuration = (page) => page.getByRole("dialog", { name: "Workspace configuration" });
const region = (page, name) => configuration(page).getByRole("region", { name, exact: true });
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");

// The context selector's button is enabled once the page has read the workspaces it lists.
async function openSelector(page) {
  await page.waitForFunction(() => document.getElementById("project-button")?.hasAttribute("disabled") === false);
  await page.locator("#project-button").click();
}
const configureButton = (page) => page.locator("#project-menu").getByRole("button", { name: /^Configure / });

async function openConfiguration(page) {
  await openSelector(page);
  await configureButton(page).first().click();
  await configuration(page).waitFor();
}

async function openSection(page, item, name) {
  await openConfiguration(page);
  await configuration(page).getByRole("treeitem", { name: item, exact: true }).click();
  await region(page, name).waitFor();
}

test("clause 45: Settings lists only the person's own and the app's sections in their groups, and no workspace or repository section", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context);
  await page.locator("#statusbar").getByRole("button", { name: "Settings", exact: true }).click();
  await settings(page).waitFor();
  const sections = (await settings(page).getByRole("treeitem").allInnerTexts()).map((name) => name.trim());
  assert.deepEqual(sections, SETTINGS_SECTIONS);
  for (const group of ["You", "This workspace", "This computer", "Prism"]) assert.match(await text(settings(page)), new RegExp(group), `the ${group} group heading shows`);
  assert.equal(await settings(page).getByRole("treeitem", { name: /^(Project|Repository )/ }).count(), 0);
  const box = await settings(page).boundingBox();
  assert.ok(box.width <= 801 && box.height <= 601, `the Settings frame is at most 800 by 600: ${JSON.stringify(box)}`);
  assert.deepEqual(page.errors, []);
});

test("clauses 46, 47: the context selector's item has a Configure button at its end, which opens the window by click or by keyboard and leaves the page where it was", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context);
  const address = page.url();
  await openSelector(page);
  const item = page.locator("#project-menu").getByRole("menuitemradio").first();
  const name = (await item.innerText()).split("\n")[0].trim();
  assert.equal(await configureButton(page).count(), 1);
  assert.equal(await page.locator("#project-menu").getByRole("button", { name: `Configure ${name}`, exact: true }).count(), 1, "the button names the workspace");
  await item.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await configureButton(page).evaluate((button) => button === document.activeElement || button.matches(":focus-within") || button.contains(document.activeElement)), true, "ArrowRight moves to the button");
  await page.keyboard.press("Enter");
  await configuration(page).waitFor();
  assert.match(await text(configuration(page)), new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "the window names the workspace");
  assert.equal(page.url(), address, "configuring does not open another page");
  await page.keyboard.press("Escape");
  await configuration(page).waitFor({ state: "hidden" });
  await openSelector(page);
  await configureButton(page).click();
  await configuration(page).waitFor();
  assert.equal(page.url(), address);
  assert.deepEqual(page.errors, []);
});

test("clauses 48, 49: the window lists Project and then the repository, and Project shows the workspace name and each project-wide setting as kept for everyone who shares the store", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context);
  await openSection(page, "Project", "Project settings");
  const sections = (await configuration(page).getByRole("treeitem").allInnerTexts()).map((name) => name.trim());
  assert.deepEqual(sections, ["Project", "Repository api"]);
  const project = region(page, "Project settings");
  assert.match(await text(project.getByRole("status").first()), escaped(STORE_NOTE));
  for (const label of ["Workspace name", "Product name", "One-line description", "Tracker", "Tracker labels", "Commit scopes", "Commit notes", "Constraints", "Run statistics"]) {
    assert.equal(await project.getByLabel(label, { exact: true }).count(), 1, `${label} has one control`);
  }
  assert.equal((await text(project)).match(/Everyone who shares the store/g)?.length, 9, "every row says whom a change reaches");
  assert.deepEqual(page.errors, []);
});

test("clauses 49, 52: changing a project-wide setting in the window saves it to the store, and every agent reads it", { skip, timeout: 90000 }, async (context) => {
  const { page, machine, root } = await fixture(context);
  await openSection(page, "Project", "Project settings");
  const field = region(page, "Project settings").getByLabel("Tracker", { exact: true });
  await field.fill("GitHub issues");
  await field.press("Enter");
  const prism = await server(context, machine, root);
  const read = async () => ok(await prism.call("get_project_settings", {})).settings.find((setting) => setting.key === "project.tracker.system").value;
  assert.equal(await settled(read, "GitHub issues"), "GitHub issues");
});

test("clauses 51, 52: a repository's section shows its code-bound settings as kept on its branch, and a value that breaks a rule is marked beside its field", { skip, timeout: 90000 }, async (context) => {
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

test("clauses 49, 51: without a store the project-wide settings are kept in the repository and labelled with its branch, and the name is the folder's", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context, { content: NO_STORE });
  await openSection(page, "Project", "Project settings");
  const project = region(page, "Project settings");
  assert.match(await text(project), escaped(NO_STORE_NOTE));
  assert.match(await text(project), /This workspace has no record store, so its name is its folder's\./);
  assert.equal(await project.getByRole("textbox", { name: "Workspace name", exact: true }).count(), 0, "the name cannot be changed without a store");
  await configuration(page).getByRole("treeitem", { name: /^Repository / }).first().click();
  const section = configuration(page).getByRole("region", { name: /^Repository / });
  await section.waitFor();
  assert.equal(await section.getByLabel("Tracker", { exact: true }).inputValue(), "GitHub issues");
  assert.match(await text(section), / on main/);
});

test("clause 55: the window keeps a slot for the repositories and each repository's components, and offers no control to add or remove either", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context);
  await openSection(page, "Project", "Project settings");
  assert.match(await text(region(page, "Project settings")), /Repositories: 1 in this workspace\. You add and remove them on the workspace page\./);
  await configuration(page).getByRole("treeitem", { name: "Repository api", exact: true }).click();
  const section = region(page, "Repository api");
  await section.waitFor();
  assert.match(await text(section), /Components: 2 declared\. You list and change them on the workspace page\./);
  assert.equal(await configuration(page).getByRole("button", { name: /add|remove/i }).count(), 0);
});

test("clause 56: a tab without a write session shows every value with its controls disabled and the read-only notice, and no text names a host", { skip, timeout: 90000 }, async (context) => {
  const { page } = await fixture(context, { writable: false });
  await openSection(page, "Repository api", "Repository api");
  const section = region(page, "Repository api");
  const field = section.getByLabel("Test command", { exact: true });
  assert.equal(await field.inputValue(), "node check.mjs");
  assert.equal(await field.isDisabled(), true);
  assert.match(await text(section), escaped(READ_ONLY));
  await configuration(page).getByRole("treeitem", { name: "Project", exact: true }).click();
  const project = region(page, "Project settings");
  await project.waitFor();
  assert.equal(await project.getByLabel("Tracker", { exact: true }).isDisabled(), true);
  assert.doesNotMatch(await text(configuration(page)), /Claude|Codex/);
  assert.equal(NOTICE.includes("Claude") || NOTICE.includes("Codex"), false);
});

test("clause 57: Settings and the window keep a fixed frame inside the page at each width, and a phone shows the section list then one section", { skip, timeout: 240000 }, async (context) => {
  for (const width of [390, 820, 1440]) {
    for (const colorScheme of ["light", "dark"]) {
      const { page } = await fixture(context, { width, colorScheme });
      await openConfiguration(page);
      const boxes = [];
      for (const [item, name] of [["Project", "Project settings"], ["Repository api", "Repository api"]]) {
        if (width === 390 && !(await configuration(page).getByRole("treeitem", { name: item, exact: true }).isVisible())) await configuration(page).getByRole("button", { name: "All sections", exact: true }).click();
        await configuration(page).getByRole("treeitem", { name: item, exact: true }).click();
        await region(page, name).waitFor();
        if (width === 390) assert.equal(await configuration(page).getByRole("treeitem", { name: item, exact: true }).isVisible(), false, "a phone shows one section at a time");
        assert.deepEqual(await escapes(page, "prism-dialog"), [], `${name} at ${width} ${colorScheme}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no sideways scroll at ${width}`);
        boxes.push(await configuration(page).boundingBox());
      }
      if (width >= 820) {
        assert.ok(boxes.every((box) => box.width <= 801 && box.height <= 601), `the window's frame is at most 800 by 600 at ${width}: ${JSON.stringify(boxes)}`);
        assert.deepEqual(boxes.map((box) => [Math.round(box.width), Math.round(box.height)]), [boxes[0], boxes[0]].map((box) => [Math.round(box.width), Math.round(box.height)]), "the frame keeps its size from section to section");
      }
      await page.keyboard.press("Escape");
      await page.locator("#statusbar").getByRole("button", { name: "Settings", exact: true }).click();
      await settings(page).waitFor();
      assert.deepEqual(await escapes(page, "prism-dialog"), [], `Settings at ${width} ${colorScheme}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no sideways scroll in Settings at ${width}`);
      assert.deepEqual(page.errors, []);
      await page.close();
    }
  }
});
