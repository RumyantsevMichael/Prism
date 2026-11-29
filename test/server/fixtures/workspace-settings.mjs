import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { alias, bareRemote, eventually, git, networkStore, place, startApp, storeCheckout, workspaceId } from "./workspace-view.mjs";

// A store workspace in the review app whose registered repositories each have a code remote holding their Prism configuration,
// so the workspace settings window reads and saves them through the clones that Prism keeps, never through a checkout.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 14 to 29.

export const API_CONFIG = "schemaVersion: 1   # keep this comment\nrepository: api\nstore: https://example.invalid/store.git\nverification: |\n  Run the exporter against the fixtures.\ncomponents:\n  server:\n    folder: packages/server\n    dependsOn: [signing]\n  signing:\n    folder: packages/signing\n";
export const WEB_MARKDOWN = "# Workflow config\n\n## Workspace\n- Repository: web\n\n## Verification\n- Open the export page and download one file.\n\n## Tracker\n- System: Jira\n";

/**
 * The workspace: the store at https://example.invalid/<owner>/store.git, and for each of `repositories`, { name, files }, a code remote that
 * https://github.com/acme/<name>.git reaches and a registration of that name in the store, with a review app whose page's events stream is open.
 * session(app) answers the write session's headers, the app's own grant unless a page takes it.
 * It waits until every repository is cloned and returns { where, store, prism, id, headers, remotes, settings(), repository(), list(), apply(), save(), check(), remoteFile(), protect(), moveOnPush() }.
 */
export async function settingsWorkspace(context, { repositories = [
  { name: "api", files: { ".prism/workflow.yaml": API_CONFIG, "packages/server/main.ts": "export const main = 1;\n", "packages/signing/sign.ts": "export const sign = 1;\n", "db/schema.sql": "create table t (id int);\n" } },
  { name: "web", files: { ".prism/workflow.md": WEB_MARKDOWN, "src/page.js": "export const page = 1;\n" } }
], appOptions = {}, session = (app) => app.grant() } = {}) {
  const where = await place(context);
  const store = await networkStore(where);
  const remotes = {};
  for (const repository of repositories) {
    remotes[repository.name] = await bareRemote(where.parent, `${repository.name}-code.git`, { files: repository.files });
    alias(`https://github.com/acme/${repository.name}.git`, remotes[repository.name]);
    await storeCheckout(context, where, repository.name, store.url);
  }
  const prism = await startApp(context, where, { workspaceFetchMs: 300, ...appOptions });
  const headers = await session(prism);
  const added = await prism.post("/api/workspaces", { url: store.url }, headers);
  assert.equal(added.status, 200, added.body);
  const id = workspaceId(store.identity);
  // An open page's events stream drives the workspace's fetches, as a person's open tab does.
  const stream = http.get(`${prism.viewer}/w/${id}/api/events`);
  context.after(() => stream.destroy());
  const settings = async () => {
    const answer = await prism.get(`/w/${id}/api/project-settings`);
    assert.equal(answer.status, 200, answer.body);
    return answer.json;
  };
  const list = async (target = "settings:workspace") => {
    const answer = await prism.get(`/w/${id}/api/actions?target=${encodeURIComponent(target)}`);
    assert.equal(answer.status, 200, answer.body);
    return answer.json.actions;
  };
  const apply = async (action, input, { target = "settings:workspace", confirmed = true, revision } = {}) => {
    const definition = (await list(target)).find((item) => item.id === action);
    return prism.post(`/w/${id}/api/actions/apply`, { action, target, input, revision: revision ?? definition?.revision ?? "workspace", ...(confirmed ? { confirmed: true } : {}) }, headers);
  };
  const save = (changes, options) => apply("settings.save", { changes: JSON.stringify(changes) }, options);
  const check = (changes, options) => apply("settings.check", { changes: JSON.stringify(changes) }, options);
  const remoteFile = (name, file = ".prism/workflow.yaml", branch = "main") => {
    try { return git(remotes[name], "show", `${branch}:${file}`); } catch { return null; }
  };
  const repository = async (name) => (await settings()).repositories?.find((entry) => entry.name === name) ?? null;
  await eventually(async () => {
    const answer = await prism.get(`/w/${id}/api/project-settings`);
    assert.equal(answer.status, 200, `the workspace's settings read: ${answer.body}`);
    assert.ok(Array.isArray(answer.json?.repositories), `the workspace's settings list its repositories: ${answer.body.slice(0, 300)}`);
    const listed = answer.json.repositories;
    return repositories.every((item) => listed.some((entry) => entry.name === item.name && entry.state === "on"));
  }, 60000, "every repository cloned and read");
  return { where, store, prism, id, headers, remotes, settings, repository, list, apply, save, check, remoteFile, protect: (name) => protect(remotes[name]), moveOnPush: (name, times) => moveOnPush(remotes[name], times) };
}

/**
 * Protect a code remote's main branch as a Git host does: its pre-receive hook refuses every update of main with a host's message,
 * and answers a push of any other branch with a pull request link in a remote: line.
 */
export async function protect(bare) {
  const hook = path.join(bare, "hooks", "pre-receive");
  await writeFile(hook, [
    "#!/bin/sh",
    "while read old new ref; do",
    "  if [ \"$ref\" = \"refs/heads/main\" ]; then echo \"GH006: Protected branch update failed for refs/heads/main. Changes must be made through a pull request.\" >&2; exit 1; fi",
    "  branch=${ref#refs/heads/}",
    "  echo \"Create a pull request for '$branch' on GitHub by visiting:\" >&2",
    "  echo \"     https://github.com/acme/api/pull/new/$branch\" >&2",
    "done",
    "exit 0",
    ""
  ].join("\n"));
  await chmod(hook, 0o755);
}

/**
 * Move a code remote's main branch while each of the next `times` pushes is received, as a teammate's push that lands first does:
 * its pre-receive hook commits an empty teammate commit onto main, so Git refuses the push's own ref update with cannot lock ref.
 */
export async function moveOnPush(bare, times) {
  const hook = path.join(bare, "hooks", "pre-receive");
  await writeFile(path.join(bare, "moves-left"), `${times}\n`);
  await writeFile(hook, [
    "#!/bin/sh",
    "read old new ref",
    "left=$(cat \"$GIT_DIR/moves-left\")",
    "if [ \"$ref\" = \"refs/heads/main\" ] && [ \"$left\" -gt 0 ]; then",
    "  echo $((left - 1)) > \"$GIT_DIR/moves-left\"",
    "  unset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "  moved=$(GIT_AUTHOR_NAME=Teammate GIT_AUTHOR_EMAIL=teammate@example.invalid GIT_COMMITTER_NAME=Teammate GIT_COMMITTER_EMAIL=teammate@example.invalid git commit-tree \"$old^{tree}\" -p \"$old\" -m \"a teammate's push\")",
    "  git update-ref refs/heads/main \"$moved\" \"$old\"",
    "fi",
    "exit 0",
    ""
  ].join("\n"));
  await chmod(hook, 0o755);
}

/** Commit files to a code remote's main branch as a teammate's push would, from a work tree of its own. */
export async function teammatePush(where, bare, files, message = "a teammate's change") {
  const work = path.join(where.parent, `teammate-${path.basename(bare)}-${Date.now()}`);
  git(where.parent, "clone", "-q", bare, work);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(work, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", message);
  git(work, "push", "-q", "origin", "HEAD:main");
}
