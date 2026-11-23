import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { launch, openPage, reviewUrl, settle, skip, useAppDirectory } from "./fixtures/kit-browser.mjs";
import { settled } from "./fixtures/wait.mjs";
import { git, isolateGit, ok, server, workspace } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/project-settings.md §7, §8, §10, §11, §12, §16, §18.
// Contract: docs/plans/workspace-management/slice.md clauses 51 to 54; each test names the clauses it checks at the start of its title.
// The approved mockup is scripts/review-demo/mockups/workspace-management/mockup.html.
// A repository section of the workspace configuration window picks a checkout, shows the change as a diff, commits and pushes it, refuses a changed file, and offers a Markdown configuration's conversion.

await isolateGit();

const CONFIG = "schemaVersion: 1\nrepository: api\nstore: ../store\nstack:\n  testCommand: node check.mjs\n";
const MARKDOWN = "# Workflow config\n\n## Stack\n- Test command: node check.mjs\n\n## Workspace\n- Store: ../store\n- Repository: api\n";
const CHANGED = "The configuration file changed since this screen read it.";
const CONVERT = "This repository's configuration is Markdown. Convert it to YAML to change it here.";

/** The api repository's bare upstream and a checkout of it on main, plus a second checkout on feature when feature is true. */
async function checkouts(machine, { content = CONFIG, file = "workflow.yaml", feature = false } = {}) {
  const remote = path.join(machine.parent, "api-remote.git");
  const root = path.join(machine.parent, "api");
  git(machine.parent, "init", "-q", "--bare", "-b", "main", remote);
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism", file), content);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "configure Prism");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "-q", "-u", "origin", "main");
  git(root, "remote", "set-head", "origin", "main");
  const roots = [await realpath(root)];
  if (feature) {
    git(machine.parent, "clone", "-q", remote, "api-feature");
    const other = path.join(machine.parent, "api-feature");
    git(other, "checkout", "-q", "-b", "feature");
    git(other, "push", "-q", "-u", "origin", "feature");
    roots.push(await realpath(other));
  }
  return { remote, roots };
}

async function fixture(context, options = {}) {
  const app = await useAppDirectory(context);
  const machine = { ...(await workspace(context)), app };
  const { remote, roots } = await checkouts(machine, options);
  for (const root of roots) ok(await (await server(context, machine, root)).call("get_project_settings", {}));
  const { startReviewServer } = await import("../../dist/server/review/review-server.mjs");
  const opened = [];
  const review = await startReviewServer({ projectRoot: roots[0], openBrowser: async (url) => { opened.push(url); return true; } });
  context.after(() => review.close());
  await review.open([]);
  const base = review.baseUrl.replace(/\/$/, "");
  const grant = new URLSearchParams(new URL(opened.at(-1)).hash.slice(1)).get("write");
  const browser = await launch(context);
  const page = await openPage(browser, "about:blank", { viewport: { width: 1440, height: 900 } });
  const exchanged = page.waitForResponse((response) => response.url().endsWith("/api/write-session"));
  await page.goto(`${reviewUrl(base, "attention")}#write=${grant}`);
  assert.equal((await exchanged).status(), 200);
  await settle(page);
  // The workspace configuration window opens from the Configure button beside the workspace's name in the context selector.
  await openSelector(page);
  await page.locator("#project-menu").getByRole("button", { name: /^Configure / }).first().click();
  const configuration = page.getByRole("dialog", { name: "Workspace configuration" });
  await configuration.getByRole("treeitem", { name: "Repository api", exact: true }).click();
  const section = configuration.getByRole("region", { name: "Repository api", exact: true });
  await section.waitFor();
  return { machine, remote, roots, page, section };
}

const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");

// The context selector's button is enabled once the page has read the workspaces it lists.
async function openSelector(page) {
  await page.waitForFunction(() => document.getElementById("project-button")?.hasAttribute("disabled") === false);
  await page.locator("#project-button").click();
}

async function change(section, label, value) {
  const field = section.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press("Enter");
}

test("clause 51: the checkout picker lists each checkout with its branch and warns when the picked one is not on the default branch", { skip, timeout: 90000 }, async (context) => {
  const { page, section, roots } = await fixture(context, { feature: true });
  assert.doesNotMatch(await text(section), /This change lands on/);
  const picker = section.getByRole("button", { name: /Checkout/ });
  await picker.click();
  const options = page.getByRole("option");
  assert.equal(await options.count(), 2);
  assert.match(await text(options.nth(1)), new RegExp(`${path.basename(roots[1])}.*feature`));
  await options.nth(1).click();
  assert.match(await settled(() => text(section), (value) => /This change lands on feature/.test(value)), /This change lands on feature, not on main\. Other branches get it when feature is merged\./);
  assert.match(await text(section), /api on feature/);
});

test("clause 53: a write shows its diff and a commit message, Commit commits it, and Push pushes it", { skip, timeout: 120000 }, async (context) => {
  const { page, section, remote, roots } = await fixture(context);
  await change(section, "Languages", "TypeScript");
  await settled(() => section.getByRole("button", { name: "Commit", exact: true }).count(), 1);
  assert.match(await text(section), /\+\s*languages: TypeScript/, "the diff shows the added line");
  const message = section.getByLabel("Commit message", { exact: true });
  assert.match(await message.inputValue(), /^Change Prism settings/);
  assert.match(await message.inputValue(), /stack\.languages/);
  await message.fill("Set the languages");
  await section.getByRole("button", { name: "Commit", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Commit|Confirm/ }).last().click();
  assert.equal(await settled(() => git(roots[0], "log", "-1", "--format=%s"), "Set the languages"), "Set the languages");
  await section.getByRole("button", { name: "Push", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Push|Confirm/ }).last().click();
  assert.equal(await settled(() => git(remote, "rev-parse", "main"), git(roots[0], "rev-parse", "HEAD")), git(roots[0], "rev-parse", "HEAD"));
  assert.match(await text(section), /main/);
});

test("clause 53: a refused push shows Git's reason without credentials in a danger banner", { skip, timeout: 120000 }, async (context) => {
  const { page, section, roots } = await fixture(context);
  git(roots[0], "remote", "set-url", "origin", "https://prism-user:secret-token@127.0.0.1:9/acme/api.git");
  await change(section, "Languages", "Go");
  await section.getByRole("button", { name: "Commit", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Commit|Confirm/ }).last().click();
  await section.getByRole("button", { name: "Push", exact: true }).waitFor();
  await section.getByRole("button", { name: "Push", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Push|Confirm/ }).last().click();
  const alert = section.getByRole("alert");
  await alert.waitFor();
  const shown = await text(alert);
  assert.ok(shown.length > 0);
  assert.equal(shown.includes("secret-token") || shown.includes("prism-user"), false);
});

test("clause 52: a write over a file changed since the screen read it shows the warning and the file's current text", { skip, timeout: 90000 }, async (context) => {
  const { section, roots } = await fixture(context);
  const edited = `${CONFIG}# an agent's note\n`;
  await writeFile(path.join(roots[0], ".prism", "workflow.yaml"), edited);
  await change(section, "Languages", "Go");
  assert.match(await settled(() => text(section), (value) => value.includes(CHANGED)), new RegExp(CHANGED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(await text(section), /# an agent's note/, "the file's current text is shown");
  assert.equal(await readFile(path.join(roots[0], ".prism", "workflow.yaml"), "utf8"), edited);
});

test("clause 54: a Markdown configuration offers its conversion with a preview, keeps its rows read-only, and Convert writes the YAML file", { skip, timeout: 90000 }, async (context) => {
  const { section, roots } = await fixture(context, { content: MARKDOWN, file: "workflow.md" });
  assert.match(await text(section), new RegExp(CONVERT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(await section.getByLabel("Test command", { exact: true }).isDisabled(), true);
  await section.getByRole("button", { name: "Convert", exact: true }).click();
  assert.equal(await settled(async () => (await readFile(path.join(roots[0], ".prism", "workflow.yaml"), "utf8").catch(() => "")).startsWith("schemaVersion: 1"), true), true);
  assert.equal(await settled(() => section.getByLabel("Test command", { exact: true }).isDisabled(), false), false);
  assert.match(await text(section), /workflow\.md/, "the diff shows the removed Markdown file");
});
