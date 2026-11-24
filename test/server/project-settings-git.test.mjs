import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { browserRequest, exists, git, isolateGit, ok, reviewBrowser, server, workspace } from "./fixtures/workspace-artifacts.mjs";

// Requirements: docs/requirements/project-settings.md §11, §12, §14; docs/requirements/review-app-actions.md §18.
// Contract: docs/plans/workspace-management/slice.md clauses 32, 35 to 39, and 42; each test names the clauses it checks at the start of its title.
// A configuration change that the app wrote is committed alone and pushed on request, Git runs with no hook, and Git's messages lose every credential.

await isolateGit();

const checkoutId = (root) => createHash("sha256").update(root).digest("hex").slice(0, 16);
const CONFIG = "schemaVersion: 1\nrepository: api\nstore: ../store\nstack:\n  testCommand: node check.mjs\n";
const MARKDOWN = "# Workflow config\n\n## Stack\n- Test command: node check.mjs\n\n## Workspace\n- Store: ../store\n- Repository: api\n";

/** A checkout of api on main with a bare upstream, holding the given configuration file under .prism/. */
async function checkout(machine, { file = "workflow.yaml", content = CONFIG } = {}) {
  const remote = path.join(machine.parent, "api-remote.git");
  const root = path.join(machine.parent, "api");
  git(machine.parent, "init", "-q", "--bare", "-b", "main", remote);
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, "check.mjs"), "process.exit(0);\n");
  await writeFile(path.join(root, "notes.txt"), "first\n");
  await writeFile(path.join(root, ".prism", file), content);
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

const availability = async (browser, root, action) => (await listing(browser, `settings:checkout/${checkoutId(root)}`)).body.actions.find((item) => item.id === action);

test("clauses 35, 36: a commit asks for confirmation, then commits only the configuration file with the person's message and Git's own identity", async (context) => {
  const machine = await workspace(context);
  const { root } = await checkout(machine);
  const browser = await review(context, machine, root);
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "TypeScript" })).status, 200);
  await writeFile(path.join(root, "notes.txt"), "the person's staged work\n");
  git(root, "add", "notes.txt");
  await writeFile(path.join(root, "draft.txt"), "untracked work\n");
  const unconfirmed = await apply(browser, root, "settings.commit", { message: "Set the languages" }, { confirmed: false });
  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.body.code, "confirmation_required");
  const committed = await apply(browser, root, "settings.commit", { message: "Set the languages\n\nThe screen changed one setting." });
  assert.equal(committed.status, 200, JSON.stringify(committed.body));
  const head = git(root, "rev-parse", "HEAD");
  assert.equal(committed.body.settings.commit, head);
  assert.equal(committed.body.settings.branch, "main");
  assert.equal(git(root, "show", "--name-only", "--format=", "HEAD"), ".prism/workflow.yaml", "only the configuration file is committed");
  assert.equal(git(root, "log", "-1", "--format=%B"), "Set the languages\n\nThe screen changed one setting.");
  assert.equal(git(root, "log", "-1", "--format=%an <%ae>|%cn <%ce>"), "Prism Test <test@example.invalid>|Prism Test <test@example.invalid>");
  assert.deepEqual(git(root, "status", "--porcelain").split("\n").sort(), ["?? draft.txt", "M  notes.txt"], "the person's staged and untracked work stays out of the commit");
});

test("clauses 36, 37: a commit is unavailable with nothing written, refused on no branch, and refused without an identity Git can resolve", async (context) => {
  const machine = await workspace(context);
  const { root } = await checkout(machine);
  const browser = await review(context, machine, root);
  const idle = await availability(browser, root, "settings.commit");
  assert.deepEqual([idle.available, idle.reason], [false, "Nothing that Prism wrote is waiting to be committed in this checkout."]);
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  const identity = { name: process.env.GIT_AUTHOR_NAME, email: process.env.GIT_AUTHOR_EMAIL, committer: process.env.GIT_COMMITTER_NAME, committerEmail: process.env.GIT_COMMITTER_EMAIL };
  for (const name of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"]) delete process.env[name];
  git(root, "config", "user.useConfigOnly", "true");
  try {
    const anonymous = await apply(browser, root, "settings.commit", { message: "Set the languages" });
    assert.equal(anonymous.status, 409);
    assert.equal(anonymous.body.code, "git_identity_missing");
    assert.match(anonymous.body.message, /git config user\.name/);
    assert.match(anonymous.body.message, /git config user\.email/);
    assert.equal(git(root, "rev-list", "--count", "HEAD"), "1", "nothing is committed");
  } finally {
    Object.assign(process.env, { GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.committer, GIT_COMMITTER_EMAIL: identity.committerEmail });
    git(root, "config", "--unset", "user.useConfigOnly");
  }
  git(root, "checkout", "-q", "--detach");
  const detached = await apply(browser, root, "settings.commit", { message: "Set the languages" });
  assert.equal(detached.status, 409);
  assert.equal(detached.body.code, "branch_detached");
});

test("clause 35: a conversion's commit holds the new YAML file and the removal of the Markdown file", async (context) => {
  const machine = await workspace(context);
  const { root } = await checkout(machine, { file: "workflow.md", content: MARKDOWN });
  const browser = await review(context, machine, root);
  const converted = await apply(browser, root, "settings.convert");
  assert.equal(converted.status, 200, JSON.stringify(converted.body));
  assert.deepEqual(converted.body.settings.diff.map((item) => [item.path, item.after === null]).sort(), [[".prism/workflow.md", true], [".prism/workflow.yaml", false]]);
  const committed = await apply(browser, root, "settings.commit", { message: "Convert the Prism configuration to YAML" });
  assert.equal(committed.status, 200, JSON.stringify(committed.body));
  assert.deepEqual(git(root, "show", "--name-status", "--format=", "HEAD").split("\n").sort(), ["A\t.prism/workflow.yaml", "D\t.prism/workflow.md"]);
});

test("clauses 32, 38: a push asks for confirmation, pushes the branch to its upstream, and is unavailable without an upstream", async (context) => {
  const machine = await workspace(context);
  const { root, remote } = await checkout(machine);
  const browser = await review(context, machine, root);
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  assert.equal((await apply(browser, root, "settings.commit", { message: "Set the languages" })).status, 200);
  const unconfirmed = await apply(browser, root, "settings.push", {}, { confirmed: false });
  assert.equal(unconfirmed.body.code, "confirmation_required");
  const pushed = await apply(browser, root, "settings.push");
  assert.equal(pushed.status, 200, JSON.stringify(pushed.body));
  assert.deepEqual(pushed.body.settings.pushed, { remote: "origin", branch: "main" });
  assert.equal(git(remote, "rev-parse", "main"), git(root, "rev-parse", "HEAD"));
  const pending = (await browserRequest(browser, "/api/project-settings")).body.checkouts[0].pending;
  assert.deepEqual(pending, { written: false, commit: null });
  git(root, "checkout", "-q", "-b", "local-only");
  const lonely = await availability(browser, root, "settings.push");
  assert.deepEqual([lonely.available, lonely.reason], [false, "This branch has no upstream to push to."]);
});

test("clause 38: a push never carries a commit Prism did not make", async (context) => {
  const machine = await workspace(context);
  const { root, remote } = await checkout(machine);
  const browser = await review(context, machine, root);
  await writeFile(path.join(root, "notes.txt"), "the person's own commit\n");
  git(root, "commit", "-q", "-am", "the person's work");
  const own = git(root, "rev-parse", "HEAD");
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  assert.equal((await apply(browser, root, "settings.commit", { message: "Set the languages" })).status, 200);
  const refused = await apply(browser, root, "settings.push");
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "push_includes_other_commits");
  assert.ok(refused.body.message.includes(own.slice(0, 7)), "the refusal names the person's commit");
  assert.notEqual(git(remote, "rev-parse", "main"), git(root, "rev-parse", "HEAD"), "nothing is pushed");
});

/** Adds count empty commits of the person's own on top of the checkout's branch, each with a subject longer than any refusal names, through one fast-import. */
function foreignCommits(root, count, subjectLength) {
  const parent = git(root, "rev-parse", "HEAD");
  let stream = "";
  for (let index = 1; index <= count; index += 1) {
    const message = `the person's commit ${index} ${"s".repeat(subjectLength)}\n`;
    stream += `commit refs/heads/main\nmark :${index}\ncommitter Prism Test <test@example.invalid> ${1700000000 + index} +0000\ndata ${Buffer.byteLength(message)}\n${message}from ${index === 1 ? parent : `:${index - 1}`}\n\n`;
  }
  execFileSync("git", ["fast-import", "--quiet"], { cwd: root, input: stream, stdio: ["pipe", "pipe", "pipe"] });
}

test("clause 38: over a long history a refusal comes before confirmation, states the exact number of commits Prism did not make, and names at most the 20 newest within 8 KiB", async (context) => {
  const machine = await workspace(context);
  const { root, remote } = await checkout(machine);
  const browser = await review(context, machine, root);
  foreignCommits(root, 1000, 1000);
  assert.equal(git(root, "status", "--porcelain"), "", "the person's commits change no file");
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  assert.equal((await apply(browser, root, "settings.commit", { message: "Set the languages" })).status, 200);
  const refused = await apply(browser, root, "settings.push", {}, { confirmed: false });
  assert.equal(refused.status, 409, "the refusal comes before the push asks for confirmation");
  assert.equal(refused.body.code, "push_includes_other_commits");
  assert.equal(refused.body.count, 1000, "the count is exact");
  const newest = git(root, "rev-list", "--max-count=20", "HEAD~1").split("\n");
  assert.deepEqual(refused.body.commits.map((item) => item.id), newest, "the 20 newest of the person's commits, newest first");
  for (const [index, item] of refused.body.commits.entries()) {
    assert.ok(item.subject.length <= 100, "a subject is cut to 100 characters");
    assert.ok(`the person's commit ${1000 - index} ${"s".repeat(1000)}`.startsWith(item.subject), "a subject is the start of the commit's own");
    assert.ok(refused.body.message.includes(item.id.slice(0, 7)), "the message names each listed commit by its short id");
  }
  assert.match(refused.body.message, /\b1000 commits\b/);
  assert.match(refused.body.message, /\band 980 more\b/);
  assert.ok(Buffer.byteLength(JSON.stringify(refused.body)) < 8192, "the refusal stays under 8 KiB");
  assert.notEqual(git(remote, "rev-parse", "main"), git(root, "rev-parse", "HEAD"), "nothing is pushed");
});

test("clause 38: Prism remembers every commit of its own that the upstream lacks, so 51 unpushed settings commits push", async (context) => {
  const machine = await workspace(context);
  const { root, remote } = await checkout(machine);
  const browser = await review(context, machine, root);
  for (let index = 0; index < 51; index += 1) {
    assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: `Go ${index}` })).status, 200);
    assert.equal((await apply(browser, root, "settings.commit", { message: `Set languages ${index}` })).status, 200);
  }
  assert.equal(git(root, "rev-list", "--count", "origin/main..HEAD"), "51");
  const pushed = await apply(browser, root, "settings.push");
  assert.equal(pushed.status, 200, JSON.stringify(pushed.body));
  assert.equal(git(remote, "rev-parse", "main"), git(root, "rev-parse", "HEAD"));
});

test("clause 39: a push that Git refuses shows Git's reason with every credential removed", async (context) => {
  const machine = await workspace(context);
  const { root } = await checkout(machine);
  const browser = await review(context, machine, root);
  git(root, "remote", "set-url", "origin", "https://prism-user:secret-token@127.0.0.1:9/acme/api.git?access_token=other-secret#frag");
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  assert.equal((await apply(browser, root, "settings.commit", { message: "Set the languages" })).status, 200);
  const failed = await apply(browser, root, "settings.push");
  assert.equal(failed.status, 409);
  assert.equal(failed.body.code, "push_failed");
  assert.ok(failed.body.message.length > 0);
  for (const secret of ["secret-token", "prism-user", "other-secret", "frag"]) assert.equal(JSON.stringify(failed.body).includes(secret), false, `${secret} is removed`);
});

test("clause 42: Git runs with no hook, a setting's value never runs, and a configuration file behind a symbolic link is refused", async (context) => {
  const machine = await workspace(context);
  const { root, remote } = await checkout(machine);
  const marker = path.join(machine.parent, "hook-ran");
  const hooks = path.join(machine.parent, "team-hooks");
  await mkdir(hooks, { recursive: true });
  for (const folder of [path.join(root, ".git", "hooks"), hooks]) {
    for (const hook of ["pre-commit", "commit-msg", "post-commit", "pre-push"]) {
      await writeFile(path.join(folder, hook), `#!/bin/sh\necho ${hook} >> "${marker}"\n`);
      await chmod(path.join(folder, hook), 0o755);
    }
  }
  const browser = await review(context, machine, root);
  const pwned = path.join(machine.parent, "pwned");
  const value = `node check.mjs; touch "${pwned}" $(touch "${pwned}")`;
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.testCommand", value })).status, 200);
  assert.equal((await apply(browser, root, "settings.commit", { message: `$(touch "${pwned}")` })).status, 200);
  git(root, "config", "core.hooksPath", hooks);
  assert.equal((await apply(browser, root, "settings.write", { key: "stack.languages", value: "Go" })).status, 200);
  assert.equal((await apply(browser, root, "settings.commit", { message: "Set the languages" })).status, 200);
  assert.equal((await apply(browser, root, "settings.push")).status, 200);
  assert.equal(git(remote, "rev-parse", "main"), git(root, "rev-parse", "HEAD"));
  assert.equal(await exists(marker), false, "no Git hook ran");
  assert.equal(await exists(pwned), false, "no setting's value or message ran as a command");
  assert.equal(git(root, "log", "-2", "--format=%s").split("\n")[1], `$(touch "${pwned}")`, "the message is kept as written");
  if (process.platform !== "win32") {
    const outside = path.join(machine.parent, "elsewhere.yaml");
    await writeFile(outside, CONFIG);
    const config = path.join(root, ".prism", "workflow.yaml");
    const before = await readFile(config, "utf8");
    await writeFile(config, "");
    await (await import("node:fs/promises")).rm(config);
    await symlink(outside, config);
    const linked = await apply(browser, root, "settings.write", { key: "stack.languages", value: "Rust" });
    assert.equal(linked.status, 409);
    assert.equal(linked.body.code, "config_file_unsafe");
    assert.equal(await readFile(outside, "utf8"), CONFIG, "the file behind the link is untouched");
    assert.ok(before);
  }
});
