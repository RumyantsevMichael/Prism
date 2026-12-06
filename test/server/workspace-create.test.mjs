import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, git, isolateGit, networkStore, place, startApp, workspaceId } from "./fixtures/workspace-view.mjs";

// Requirements: docs/requirements/project-settings.md §19, §31; docs/requirements/review-app-actions.md §19.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clause 52; each test names the clauses it checks at the start of its title.
// Adding a workspace can create one: Prism makes an empty repository the workspace's store with a first commit that names the workspace, and pushes it.

await isolateGit();

const NOT_EMPTY = "That repository already holds files, so Prism cannot keep a workspace in it. Give the address of an empty repository.";

async function started(context, files = null) {
  const where = await place(context);
  const store = await networkStore(where, "fresh", { files });
  const prism = await startApp(context, where);
  await prism.grant();
  const create = (name, url = store.url) => prism.post("/api/workspaces", { url, create: { name } });
  return { where, store, prism, create };
}

const storeFolders = async (where) => (await readdir(path.join(where.app, "stores")).catch(() => [])).sort();

test("clause 52: an empty repository becomes the workspace's store with a pushed first commit that names it", async (context) => {
  const { store, prism, create } = await started(context);
  const answer = await create("Exports");
  assert.equal(answer.status, 200, answer.body);
  assert.equal(answer.json.created, true);
  assert.equal(answer.json.workspace.id, workspaceId(store.identity));
  assert.equal(answer.json.workspace.added, true);
  assert.deepEqual((await prism.workspaces()).map((entry) => entry.id), [workspaceId(store.identity)]);
  assert.equal(git(store.bare, "rev-list", "--count", "main"), "1", "one first commit on main");
  assert.equal(JSON.parse(git(store.bare, "show", "main:roadmap.json")).workspaceName, "Exports");
  const settings = await prism.get(`/w/${workspaceId(store.identity)}/api/project-settings`);
  assert.equal(settings.json?.workspace?.name, "Exports", settings.body);
});

test("clause 52: a remote that names another default branch receives the first commit there", async (context) => {
  const { store, create } = await started(context);
  git(store.bare, "symbolic-ref", "HEAD", "refs/heads/trunk");
  const answer = await create("Exports");
  assert.equal(answer.status, 200, answer.body);
  assert.equal(git(store.bare, "rev-list", "--count", "trunk"), "1");
});

test("clause 52: a repository that already holds a workspace is joined as Connect would, and one with other files is refused and keeps no clone", async (context) => {
  const where = await place(context);
  const existing = await networkStore(where, "existing", { files: { "roadmap.json": `${JSON.stringify({ schemaVersion: 1, workspaceName: "Theirs" })}\n` } });
  const other = await bareRemote(where.parent, "other-code.git", { files: { "src/index.js": "export {};\n" } });
  const otherUrl = `https://example.invalid/${path.basename(where.parent)}/other-code.git`;
  alias(otherUrl, other);
  const prism = await startApp(context, where);
  await prism.grant();
  const joined = await prism.post("/api/workspaces", { url: existing.url, create: { name: "Mine" } });
  assert.equal(joined.status, 200, joined.body);
  assert.equal(joined.json.created, false);
  assert.equal(JSON.parse(git(existing.bare, "show", "main:roadmap.json")).workspaceName, "Theirs", "joining writes nothing");
  const before = await storeFolders(where);
  const refused = await prism.post("/api/workspaces", { url: otherUrl, create: { name: "Mine" } });
  assert.deepEqual([refused.status, refused.json?.code, refused.json?.message], [409, "store_not_empty", NOT_EMPTY]);
  assert.deepEqual(await storeFolders(where), before, "a refused create keeps no clone");
  assert.equal(git(other, "rev-list", "--count", "main"), "1", "the repository is untouched");
});

test("clause 52: a name that the workspace name rule refuses is refused before any Git command, and creating needs the write session", async (context) => {
  const { where, store, prism, create } = await started(context);
  for (const name of ["", " padded", "two\nlines", "x".repeat(65)]) {
    const answer = await create(name);
    assert.deepEqual([answer.status, answer.json?.code], [400, "name_invalid"], `${JSON.stringify(name)}: ${answer.body}`);
  }
  assert.deepEqual(await storeFolders(where), [], "no clone was made");
  assert.throws(() => git(store.bare, "rev-parse", "--verify", "main"), "the repository still holds no commit");
  const unsessioned = await prism.post("/api/workspaces", { url: store.url, create: { name: "Exports" } }, { "X-Prism-Write": "" });
  assert.equal(unsessioned.status, 403);
});
