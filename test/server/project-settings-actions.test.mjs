import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createInitiative } from "./fixtures/repository-checkouts.mjs";
import { READ_ONLY, browserRequest, git, isolateGit, ok, reviewBrowser, server, workspace } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/project-settings.md §4, §6, §7, §8, §10, §13, §14; docs/requirements/review-app-actions.md §18.
// Contract: docs/plans/workspace-management/slice.md clauses 28 to 30, 40, and 41; each test names the clauses it checks at the start of its title.
// The session server reads every checkout's settings and changes project-wide settings in the store; a code-bound change is saved only through Prism's own clone,
// as docs/plans/workspace-management/project-settings-screen/slice.md clause 19 says.

await isolateGit();

const NOTICE = "Running sessions keep the settings they started with. Sessions started after this change use it.";
const NO_STORE = "This workspace has no record store, so each repository keeps its project-wide settings in its own configuration.";
const checkoutId = (root) => createHash("sha256").update(root).digest("hex").slice(0, 16);
const yamlConfig = (name, { store = "../store" } = {}) => `schemaVersion: 1\n${store ? `repository: ${name}\nstore: ${store}\n` : ""}stack:\n  testCommand: node check.mjs  # the suite\n`;

/**
 * A checkout of a repository with a bare upstream whose HEAD names main, so the checkout knows its default branch.
 * branch other than main puts the checkout on that branch with its own upstream.
 */
async function checkout(machine, name, { folder = name, branch = "main", config = yamlConfig(name), clone = null } = {}) {
  const remote = path.join(machine.parent, `${name}-remote.git`);
  const root = path.join(machine.parent, folder);
  if (clone === null) {
    git(machine.parent, "init", "-q", "--bare", "-b", "main", remote);
    await mkdir(path.join(root, ".prism"), { recursive: true });
    await writeFile(path.join(root, "check.mjs"), "process.exit(0);\n");
    await writeFile(path.join(root, ".prism", "workflow.yaml"), config);
    git(root, "init", "-q", "-b", "main");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "configure Prism");
    git(root, "remote", "add", "origin", remote);
    git(root, "push", "-q", "-u", "origin", "main");
    git(root, "remote", "set-head", "origin", "main");
  } else {
    git(machine.parent, "clone", "-q", remote, folder);
  }
  if (branch !== "main") {
    git(root, "checkout", "-q", "-b", branch);
    git(root, "push", "-q", "-u", "origin", branch);
  }
  return realpath(root);
}

/** A review of root whose page holds a write session, with the machine's application folder, after a Prism server recorded each given checkout. */
async function review(context, machine, root, recorded = []) {
  process.env.PRISM_REVIEW_APP_DIR = machine.app;
  context.after(() => { delete process.env.PRISM_REVIEW_APP_DIR; });
  for (const other of [root, ...recorded]) ok(await (await server(context, machine, other)).call("get_project_settings", {}));
  return reviewBrowser(context, root);
}

const listing = (browser, target, headers = {}) => browserRequest(browser, `/api/actions?target=${encodeURIComponent(target)}`, { headers });

async function apply(browser, target, action, input, { confirmed = false, headers = {}, revision: given } = {}) {
  const listed = await listing(browser, target);
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  const definition = listed.body.actions.find((item) => item.id === action);
  assert.ok(definition, `${target} lists ${action}`);
  return browserRequest(browser, "/api/actions/apply", { method: "POST", body: { action, target, input, revision: given ?? definition.revision, ...(confirmed ? { confirmed: true } : {}) }, headers });
}

const settingsOf = async (browser, headers = READ_ONLY) => {
  const answer = await browserRequest(browser, "/api/project-settings", { headers });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body;
};
const value = (settings, key) => settings.find((setting) => setting.key === key);

test("clauses 28, 29: the screen's read lists the project-wide settings and every recorded checkout of the store with its branch and default branch, without a write session", async (context) => {
  const machine = await workspace(context);
  const api = await checkout(machine, "api");
  const feature = await checkout(machine, "api", { folder: "api-feature", branch: "feature", clone: true });
  const browser = await review(context, machine, api, [feature]);
  const answer = await settingsOf(browser);
  assert.deepEqual(Object.keys(answer).sort(), ["checkouts", "project", "sessions"]);
  assert.equal(answer.project.store, "../store");
  assert.deepEqual(answer.project.settings.map((setting) => setting.key), ["project.product.name", "project.product.description", "project.tracker.kind", "project.tracker.address", "project.tracker.labels", "project.commits.scopes", "project.commits.notes", "project.constraints", "project.runStatistics.collection"]);
  assert.deepEqual(answer.checkouts.map((item) => [item.id, item.repository, item.path, item.current]), [[checkoutId(api), "api", api, true], [checkoutId(feature), "api", feature, false]]);
  const [main, other] = answer.checkouts;
  assert.deepEqual([main.branch, main.defaultBranch, main.onDefaultBranch], ["main", "main", true]);
  assert.deepEqual([other.branch, other.defaultBranch, other.onDefaultBranch], ["feature", "main", false]);
  assert.equal(main.settings.format, "yaml");
  assert.equal(value(main.settings.settings, "stack.testCommand").value, "node check.mjs");
  assert.deepEqual(answer.sessions, { running: 0, notice: null });
});

test("clause 30: the actions list the project target, and a checkout is no target any more", async (context) => {
  const machine = await workspace(context);
  const api = await checkout(machine, "api");
  const browser = await review(context, machine, api);
  const project = await listing(browser, "settings:project");
  assert.deepEqual(project.body.actions.map((item) => [item.id, item.available]), [["settings.set", true]]);
  const gone = await listing(browser, `settings:checkout/${checkoutId(api)}`);
  assert.equal(gone.status, 404);
  assert.equal(gone.body.code, "unknown_target", "a configuration is written only through Prism's own clone");
  const repositoryKey = await apply(browser, "settings:project", "settings.set", { key: "stack.testCommand", value: "node check.mjs" });
  assert.equal(repositoryKey.body.code, "setting_unknown");
});

test("clause 30: without a store the project target is unavailable and names why", async (context) => {
  const machine = await workspace(context);
  const api = await checkout(machine, "api", { config: yamlConfig("api", { store: null }) });
  const browser = await review(context, machine, api);
  const project = await listing(browser, "settings:project");
  assert.deepEqual(project.body.actions.map((item) => [item.id, item.available, item.reason]), [["settings.set", false, NO_STORE]]);
  const answer = await settingsOf(browser);
  assert.equal(answer.project.store, null);
});

test("clauses 6, 28, 31: a project-wide change is written to the store against the revision the screen showed, and a stale one is refused", async (context) => {
  const machine = await workspace(context);
  const api = await checkout(machine, "api");
  const browser = await review(context, machine, api);
  const applied = await apply(browser, "settings:project", "settings.set", { key: "project.tracker.kind", value: "github" });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.settings.diff, null, "a store change writes no file");
  const after = await settingsOf(browser);
  assert.deepEqual([value(after.project.settings, "project.tracker.kind").value, value(after.project.settings, "project.tracker.kind").source], ["github", "store"]);
  assert.equal(git(api, "status", "--porcelain"), "", "nothing in the checkout changes");
  const stale = await apply(browser, "settings:project", "settings.set", { key: "project.tracker.kind", value: "jira" }, { revision: "sha256:0000" });
  assert.equal(stale.status, 409);
  const agent = ok(await (await server(context, machine, api)).call("get_project_settings", {}));
  assert.equal(value(agent.settings, "project.tracker.kind").value, "github", "agents read the screen's change");
});

test("clause 28: in a workspace with a store the project section reads the store, not a checkout still configured in Markdown, and a change's before is the store's value", async (context) => {
  const machine = await workspace(context);
  const api = await checkout(machine, "api");
  git(api, "rm", "-q", "--", ".prism/workflow.yaml");
  await mkdir(path.join(api, ".prism"), { recursive: true });
  await writeFile(path.join(api, ".prism", "workflow.md"), "# Workflow config\n\n## Product\n- Name: md-name\n\n## Stack\n- Test command: node check.mjs\n\n## Workspace\n- Store: ../store\n- Repository: api\n");
  git(api, "add", "-A");
  git(api, "commit", "-q", "-m", "configure Prism in Markdown");
  git(api, "push", "-q");
  const browser = await review(context, machine, api);
  const name = (settings) => { const found = value(settings, "project.product.name"); return [found.value, found.kept, found.source]; };
  const before = await settingsOf(browser);
  assert.equal(before.checkouts[0].settings.format, "markdown");
  assert.deepEqual(name(before.project.settings), [null, "store", "default"], "the store holds no name yet, so its default shows");
  assert.deepEqual(name(before.checkouts[0].settings.settings), ["md-name", "store", "file"], "the Markdown checkout still reads its own file");
  const first = await apply(browser, "settings:project", "settings.set", { key: "project.product.name", value: "store-name" });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual([first.body.applied.before, first.body.applied.after], [{ key: "project.product.name", value: null }, { key: "project.product.name", value: "store-name" }]);
  const after = await settingsOf(browser);
  assert.deepEqual(name(after.project.settings), ["store-name", "store", "store"], "the screen shows the change it just made");
  assert.notEqual(after.project.revision, before.project.revision);
  assert.deepEqual(name(after.checkouts[0].settings.settings), ["md-name", "store", "file"], "the Markdown checkout keeps its file's value until it converts");
  const second = await apply(browser, "settings:project", "settings.set", { key: "project.product.name", value: "store-name-2" });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.deepEqual(second.body.applied.before, { key: "project.product.name", value: "store-name" }, "before is the store's value, never the file's");
});

test("clause 41: every settings action needs the page's write session and a request from the page", async (context) => {
  const machine = await workspace(context);
  const api = await checkout(machine, "api");
  const browser = await review(context, machine, api);
  const target = "settings:project";
  const readOnly = await apply(browser, target, "settings.set", { key: "project.product.name", value: "Exports" }, { headers: READ_ONLY });
  assert.equal(readOnly.status, 403);
  assert.equal(readOnly.body.code, "write_forbidden");
  const listed = await listing(browser, target);
  const definition = listed.body.actions.find((item) => item.id === "settings.set");
  const foreign = await browserRequest(browser, "/api/actions/apply", { method: "POST", body: { action: "settings.set", target, input: { key: "project.product.name", value: "Exports" }, revision: definition.revision }, headers: { Origin: "https://evil.example" } });
  assert.equal(foreign.status, 403);
  assert.equal(value((await settingsOf(browser)).project.settings, "project.product.name").value, null, "nothing was written");
});

test("clause 40: while an agent of the workspace works, the screen and each settings action give the notice, which names no host", async (context) => {
  const machine = await workspace(context);
  const api = await checkout(machine, "api");
  const browser = await review(context, machine, api);
  const created = await createInitiative(await server(context, machine, api), "reports");
  assert.equal(created.error, undefined, JSON.stringify(created.error));
  const agents = await browserRequest(browser, "/api/agents");
  const answer = await settingsOf(browser);
  assert.equal(answer.sessions.running, agents.body.counts.working);
  assert.ok(answer.sessions.running > 0, "the live claim counts as a working agent");
  assert.equal(answer.sessions.notice, NOTICE);
  const applied = await apply(browser, "settings:project", "settings.set", { key: "project.product.name", value: "Exports" });
  assert.equal(applied.body.settings.takesEffect, NOTICE);
  assert.doesNotMatch(NOTICE, /Claude|Codex/);
});
