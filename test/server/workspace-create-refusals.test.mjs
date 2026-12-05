import assert from "node:assert/strict";
import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { anotherMachineClone, commitFiles, git, isolateGit, networkStore, place, pushToRemote, startApp } from "./fixtures/workspace-view.mjs";

// Requirements: docs/requirements/project-settings.md §19, §31.
// Creating a workspace writes only into a repository that holds no ref at all, and a failed or refused create leaves a store clone that was already on this machine as it was.

await isolateGit();

const NOT_EMPTY = "That repository already holds files, so Prism cannot keep a workspace in it. Give the address of an empty repository.";
const storeFolders = async (where) => (await readdir(path.join(where.app, "stores")).catch(() => [])).sort();
const refs = (bare) => git(bare, "for-each-ref", "--format=%(refname) %(objectname)");

async function started(context) {
  const where = await place(context);
  const store = await networkStore(where, "fresh", { files: null });
  const prism = await startApp(context, where);
  await prism.grant();
  return { where, store, prism, create: (name = "Mine") => prism.post("/api/workspaces", { url: store.url, create: { name } }) };
}

// A clone of the empty repository that this machine already keeps in the app's stores folder, as one kept after a remove is.
async function keptClone(where, store) {
  const { cloneAddedStore } = await import("../../dist/server/workflow/record-store-remote.mjs");
  return (await cloneAddedStore(store.url, { directory: path.join(where.app, "stores"), refuseEmpty: false })).base;
}

function assertUntouched(clone) {
  assert.throws(() => git(clone, "rev-parse", "--verify", "HEAD"), "the kept clone still holds no commit");
  assert.equal(git(clone, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/tags"), "", "the kept clone gained no branch or tag");
  assert.equal(git(clone, "status", "--porcelain", "--untracked-files=all", "--", ":!.prism-sync"), "", "the kept clone's files are as they were");
}

test("a repository that holds only a tag is refused, and nothing is pushed or kept", async (context) => {
  const { where, store, create } = await started(context);
  const work = anotherMachineClone(where, store.bare);
  await commitFiles(work, { "src/secret.js": "x\n" }, "theirs");
  git(work, "tag", "v1");
  git(work, "push", "-q", "origin", "refs/tags/v1");
  const before = refs(store.bare);
  const answer = await create();
  assert.deepEqual([answer.status, answer.json?.code, answer.json?.message], [409, "store_not_empty", NOT_EMPTY], answer.body);
  assert.equal(refs(store.bare), before);
  assert.deepEqual(await storeFolders(where), []);
});

test("a repository whose default branch is unborn but another branch holds files is refused, and nothing is pushed or kept", async (context) => {
  const { where, store, create } = await started(context);
  const work = anotherMachineClone(where, store.bare);
  await commitFiles(work, { "src/index.js": "x\n" }, "theirs");
  git(work, "push", "-q", "origin", "HEAD:refs/heads/develop");
  const before = refs(store.bare);
  const answer = await create();
  assert.deepEqual([answer.status, answer.json?.code], [409, "store_not_empty"], answer.body);
  assert.equal(refs(store.bare), before);
  assert.deepEqual(await storeFolders(where), []);
});

test("a kept clone of a repository that gained files since is left as it was by the refused create", async (context) => {
  const { where, store, create } = await started(context);
  const clone = await keptClone(where, store);
  await pushToRemote(where, store.bare, { "src/theirs.js": "their work\n" }, "their first commit");
  const answer = await create();
  assert.deepEqual([answer.status, answer.json?.code], [409, "store_not_empty"], answer.body);
  assertUntouched(clone);
  assert.equal(git(store.bare, "log", "--format=%s", "main"), "their first commit");
});

test("a kept clone is left as it was when the first commit's push fails", async (context) => {
  const { where, store, create } = await started(context);
  const clone = await keptClone(where, store);
  git(store.bare, "config", "receive.maxInputSize", "1");
  const answer = await create();
  assert.deepEqual([answer.status, answer.json?.code], [502, "push_failed"], answer.body);
  assertUntouched(clone);
  assert.throws(() => git(store.bare, "rev-parse", "--verify", "main"), "the repository still holds no commit");
  assert.deepEqual(await storeFolders(where), [path.basename(clone)], "the kept clone stays and no other is left");
});

test("a kept clone of an empty repository takes the pushed first commit from the remote", async (context) => {
  const { where, store, prism, create } = await started(context);
  const clone = await keptClone(where, store);
  const answer = await create("Exports");
  assert.equal(answer.status, 200, answer.body);
  assert.equal(answer.json.created, true);
  assert.equal(git(store.bare, "rev-list", "--count", "main"), "1");
  assert.equal(git(clone, "rev-parse", "HEAD"), git(store.bare, "rev-parse", "main"));
  assert.equal((await prism.workspaces()).find((entry) => entry.id === answer.json.workspace.id)?.name, "Exports");
});

test("a kept empty clone of a repository that another machine has since made a workspace is added with created false, and Connect then adds it too", async (context) => {
  const { where, store, prism, create } = await started(context);
  const clone = await keptClone(where, store);
  await pushToRemote(where, store.bare, { "roadmap.json": `${JSON.stringify({ schemaVersion: 1, workspaceName: "Theirs", initiatives: [] }, null, 2)}\n` }, "their workspace");
  const tip = git(store.bare, "rev-parse", "main");
  const answer = await create();
  assert.equal(answer.status, 200, answer.body);
  assert.equal(answer.json.created, false);
  assert.equal(git(store.bare, "rev-parse", "main"), tip, "nothing is pushed");
  assert.equal(git(clone, "rev-parse", "HEAD"), tip, "the kept clone takes the remote's branch and makes no commit");
  assert.equal((await prism.workspaces()).find((entry) => entry.id === answer.json.workspace.id)?.name, "Theirs");
  const connect = await prism.post("/api/workspaces", { url: store.url });
  assert.equal(connect.status, 200, connect.body);
  assert.deepEqual(await storeFolders(where), [path.basename(clone)]);
});

test("Connect over a kept empty clone of a repository that has since gained a workspace adds it", async (context) => {
  const { where, store, prism } = await started(context);
  const clone = await keptClone(where, store);
  git(clone, "symbolic-ref", "HEAD", "refs/heads/master");
  await pushToRemote(where, store.bare, { "roadmap.json": `${JSON.stringify({ schemaVersion: 1, workspaceName: "Theirs", initiatives: [] }, null, 2)}\n` }, "their workspace");
  const connect = await prism.post("/api/workspaces", { url: store.url });
  assert.equal(connect.status, 200, connect.body);
  assert.equal(git(clone, "rev-parse", "HEAD"), git(store.bare, "rev-parse", "main"));
});

test("a kept empty clone on an unborn branch other than the pushed one takes the first commit, and a later write keeps one root", async (context) => {
  const { where, store, prism, create } = await started(context);
  const clone = await keptClone(where, store);
  git(clone, "symbolic-ref", "HEAD", "refs/heads/master");
  const answer = await create("Exports");
  assert.equal(answer.status, 200, answer.body);
  assert.equal(answer.json.created, true);
  assert.equal(git(store.bare, "rev-list", "--count", "main"), "1");
  assert.equal(git(clone, "symbolic-ref", "HEAD"), "refs/heads/main");
  assert.equal(git(clone, "rev-parse", "HEAD"), git(store.bare, "rev-parse", "main"));
  assert.equal((await prism.workspaces()).find((entry) => entry.id === answer.json.workspace.id)?.name, "Exports");
  const sync = await import("../../dist/server/workflow/record-store-sync.mjs");
  await writeFile(path.join(clone, "roadmap.json"), `${JSON.stringify({ schemaVersion: 1, workspaceName: "Later", initiatives: [] }, null, 2)}\n`);
  assert.equal((await sync.syncRecordStoreNow(clone)).state, "ok");
  assert.equal(git(store.bare, "rev-list", "--max-parents=0", "--all").split("\n").length, 1, "the repository keeps one root commit");
  assert.equal(git(store.bare, "for-each-ref", "--format=%(refname)", "refs/heads"), "refs/heads/main");
});
