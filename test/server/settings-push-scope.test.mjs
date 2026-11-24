import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { browserRequest, git, isolateGit, ok, reviewBrowser, server, workspace } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/project-settings.md §11, §12.
// A push from the review app's settings actions sends the one configuration branch and nothing else, and a refusal counts every commit it would have carried and names the newest few.

await isolateGit();

const checkoutId = (root) => createHash("sha256").update(root).digest("hex").slice(0, 16);
const CONFIG = "schemaVersion: 1\nrepository: api\nstore: ../store\nstack:\n  testCommand: node check.mjs\n";

/** A checkout of api on main with a bare upstream, holding a YAML configuration. */
async function checkout(machine) {
  const remote = path.join(machine.parent, "api-remote.git");
  const root = path.join(machine.parent, "api");
  git(machine.parent, "init", "-q", "--bare", "-b", "main", remote);
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, "check.mjs"), "process.exit(0);\n");
  await writeFile(path.join(root, "notes.txt"), "first\n");
  await writeFile(path.join(root, ".prism", "workflow.yaml"), CONFIG);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "configure Prism");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "-q", "-u", "origin", "main");
  git(root, "remote", "set-head", "origin", "main");
  return { root: await realpath(root), remote };
}

async function review(context, machine, root) {
  process.env.PRISM_REVIEW_APP_DIR = machine.app;
  context.after(() => { delete process.env.PRISM_REVIEW_APP_DIR; });
  ok(await (await server(context, machine, root)).call("get_project_settings", {}));
  return reviewBrowser(context, root);
}

const listing = (browser, target) => browserRequest(browser, `/api/actions?target=${encodeURIComponent(target)}`);

async function apply(browser, root, action, input = {}, { confirmed = true } = {}) {
  const target = `settings:checkout/${checkoutId(root)}`;
  const listed = await listing(browser, target);
  const definition = listed.body.actions.find((item) => item.id === action);
  assert.ok(definition, `${target} lists ${action}`);
  return browserRequest(browser, "/api/actions/apply", { method: "POST", body: { action, target, input, revision: definition.revision, ...(confirmed ? { confirmed: true } : {}) } });
}

test("a push sends no tag even when the person's Git configuration follows tags", async (context) => {
  const machine = await workspace(context);
  const { root, remote } = await checkout(machine);
  git(root, "tag", "-a", "-m", "an unpublished release", "v9-unpublished");
  git(root, "config", "push.followTags", "true");
  git(root, "config", "push.recurseSubmodules", "on-demand");
  const browser = await review(context, machine, root);
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  git(root, "tag", "-a", "-m", "a tag on the configuration commit's parent", "v9-parent");
  assert.equal((await apply(browser, root, "settings.commit", { message: "Set the languages" })).status, 200);
  git(root, "tag", "-a", "-m", "a tag on the configuration commit", "v9-head");
  const pushed = await apply(browser, root, "settings.push");
  assert.equal(pushed.status, 200, JSON.stringify(pushed.body));
  assert.equal(git(remote, "rev-parse", "main"), git(root, "rev-parse", "HEAD"), "the branch is pushed");
  assert.equal(git(remote, "tag", "--list"), "", "the remote holds no tag");
  assert.equal(git(remote, "for-each-ref", "--format=%(refname)"), "refs/heads/main", "the remote holds only the branch");
});

test("a push refusal counts every commit that Prism did not make and names only the 20 newest, however many there are", async (context) => {
  const machine = await workspace(context);
  const { root, remote } = await checkout(machine);
  const count = 300;
  const blob = git(root, "rev-parse", "HEAD^{tree}");
  let parent = git(root, "rev-parse", "HEAD");
  for (let index = 1; index <= count; index += 1) parent = git(root, "commit-tree", blob, "-p", parent, "-m", `the person's work ${index}`);
  git(root, "update-ref", "refs/heads/main", parent);
  const newest = git(root, "rev-list", "--max-count=20", "origin/main..main").split("\n");
  const browser = await review(context, machine, root);
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  assert.equal((await apply(browser, root, "settings.commit", { message: "Set the languages" })).status, 200);
  const refused = await apply(browser, root, "settings.push");
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "push_includes_other_commits");
  assert.equal(refused.body.count, count, "the count is exact");
  assert.deepEqual(refused.body.commits, newest.map((id, index) => ({ id, subject: `the person's work ${count - index}` })), "the 20 newest, newest first");
  assert.match(refused.body.message, new RegExp(`holds ${count} commits that Prism did not make`));
  for (const index of [count, 281]) assert.ok(refused.body.message.includes(`the person's work ${index}`), `the refusal names commit ${index}`);
  assert.ok(!refused.body.message.includes("the person's work 280;") && !refused.body.message.includes("the person's work 1;"), "older commits are counted, not named");
  assert.match(refused.body.message, /\band 280 more\b/);
  assert.ok(Buffer.byteLength(JSON.stringify(refused.body)) < 8192, "the refusal stays under 8 KiB");
  assert.notEqual(git(remote, "rev-parse", "main"), git(root, "rev-parse", "HEAD"), "nothing is pushed");
});

test("a push refusal of commits with long wide-character subjects stays under 8 KiB", async (context) => {
  const machine = await workspace(context);
  const { root } = await checkout(machine);
  const blob = git(root, "rev-parse", "HEAD^{tree}");
  let parent = git(root, "rev-parse", "HEAD");
  for (let index = 1; index <= 25; index += 1) parent = git(root, "commit-tree", blob, "-p", parent, "-m", `${"\u{1F600}\u6F22".repeat(200)} ${index}`);
  git(root, "update-ref", "refs/heads/main", parent);
  const browser = await review(context, machine, root);
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  assert.equal((await apply(browser, root, "settings.commit", { message: "Set the languages" })).status, 200);
  const refused = await apply(browser, root, "settings.push", {}, { confirmed: false });
  assert.equal(refused.body.code, "push_includes_other_commits");
  assert.equal(refused.body.count, 25);
  assert.equal(refused.body.commits.length, 20);
  for (const item of refused.body.commits) assert.ok(item.subject.length <= 100, "a subject is at most 100 characters");
  assert.match(refused.body.message, /\band 5 more\b/);
  assert.ok(Buffer.byteLength(JSON.stringify(refused.body)) < 8192, "the refusal stays under 8 KiB");
});

test("a push from another branch, refused, unconfirmed, or made, keeps Prism's unpushed commit on main as Prism's", async (context) => {
  const machine = await workspace(context);
  const { root, remote } = await checkout(machine);
  const browser = await review(context, machine, root);
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  const made = await apply(browser, root, "settings.commit", { message: "Set languages on main" });
  assert.equal(made.status, 200);
  const own = made.body.settings.commit;
  git(root, "checkout", "-q", "-b", "feature");
  git(root, "reset", "-q", "--hard", "origin/main");
  git(root, "push", "-q", "-u", "origin", "feature");
  await writeFile(path.join(root, "notes.txt"), "the person's work on feature\n");
  git(root, "commit", "-q", "-am", "the person's work on feature");
  assert.equal((await apply(browser, root, "settings.push", {}, { confirmed: false })).body.code, "push_includes_other_commits");
  git(root, "reset", "-q", "--hard", "origin/feature");
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Rust" })).status, 200);
  assert.equal((await apply(browser, root, "settings.commit", { message: "Set languages on feature" })).status, 200);
  assert.equal((await apply(browser, root, "settings.push", {}, { confirmed: false })).body.code, "confirmation_required");
  const pushedFeature = await apply(browser, root, "settings.push");
  assert.equal(pushedFeature.status, 200, JSON.stringify(pushedFeature.body));
  git(root, "checkout", "-q", "main");
  assert.equal(git(root, "rev-parse", "HEAD"), own);
  const pushedMain = await apply(browser, root, "settings.push");
  assert.equal(pushedMain.status, 200, JSON.stringify(pushedMain.body));
  assert.equal(git(remote, "rev-parse", "main"), own);
});
