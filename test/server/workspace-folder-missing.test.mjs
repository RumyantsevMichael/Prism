import assert from "node:assert/strict";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { exists, isolateGit, networkStore, place, projectWorkspaceId, startApp, storeCheckout, storeFolderId, workspaceId } from "./fixtures/workspace-view.mjs";

// A registered project whose folder is gone stays listed as missing until its folder comes back or the person removes it, and removing it drops only its registration.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));

async function started(context) {
  const where = await place(context);
  const prism = await startApp(context, where);
  await prism.grant();
  return { where, prism };
}

async function projectFolder(where, name) {
  const root = path.join(where.parent, name);
  await mkdir(path.join(root, "docs"), { recursive: true });
  return root;
}

const entryOf = async (prism, id) => (await prism.workspaces()).find((entry) => entry.id === id);
const savedRoots = async (where) => JSON.parse(await readFile(path.join(where.app, "review-app-projects.json"), "utf8")).projects;

test("a project whose folder is gone is listed as missing, and as before once the folder is back", async (context) => {
  const { where, prism } = await started(context);
  const kept = await projectFolder(where, "kept");
  const gone = await projectFolder(where, "gone");
  await prism.register(kept);
  await prism.register(gone);
  const id = projectWorkspaceId(gone);
  assert.equal((await entryOf(prism, id)).missing, false);
  assert.deepEqual((await entryOf(prism, id)).missingCheckouts, []);
  await rename(gone, `${gone}.away`);
  const missing = await entryOf(prism, id);
  assert.equal(missing.missing, true, "the entry says its folder is missing");
  assert.deepEqual(missing.missingCheckouts, [gone]);
  assert.equal((await entryOf(prism, projectWorkspaceId(kept))).missing, false, "another project is not marked");
  await rename(`${gone}.away`, gone);
  const back = await entryOf(prism, id);
  assert.equal(back.missing, false, "a folder that comes back lists as before, with no action");
  assert.deepEqual(back.missingCheckouts, []);
});

test("a restarted app keeps a project whose folder is gone, listed as missing, and lists it as before once the folder is back", async (context) => {
  const { where, prism } = await started(context);
  const gone = await projectFolder(where, "away-drive");
  await prism.register(gone);
  await rename(gone, `${gone}.away`);
  await prism.app.close();
  const again = await startApp(context, where);
  const entry = await entryOf(again, projectWorkspaceId(gone));
  assert.ok(entry, "the registration survives a restart while its folder is gone");
  assert.equal(entry.missing, true);
  assert.ok((await savedRoots(where)).includes(gone), "the saved list keeps it");
  await rename(`${gone}.away`, gone);
  assert.equal((await entryOf(again, projectWorkspaceId(gone))).missing, false);
});

test("removing a missing project drops only its registration, and needs the page's write session", async (context) => {
  const { where, prism } = await started(context);
  const gone = await projectFolder(where, "throwaway");
  const kept = await projectFolder(where, "kept");
  await prism.register(gone);
  await prism.register(kept);
  const id = projectWorkspaceId(gone);
  await rm(gone, { recursive: true, force: true });
  const refused = await prism.del(`/api/workspaces/${id}`, { "X-Prism-Write": "" });
  assert.equal(refused.status, 403);
  const removed = await prism.del(`/api/workspaces/${id}`);
  assert.equal(removed.status, 200, removed.body);
  assert.equal(removed.json.removed, true);
  assert.equal(await entryOf(prism, id), undefined, "the project leaves the list");
  assert.ok(!(await savedRoots(where)).includes(gone), "and the saved list");
  assert.ok((await entryOf(prism, projectWorkspaceId(kept))), "another project stays");
  await prism.app.close();
  const again = await startApp(context, where);
  assert.equal(await entryOf(again, id), undefined, "a restart does not bring it back");
});

test("a project whose folder is there cannot be removed, since its sessions list it again", async (context) => {
  const { where, prism } = await started(context);
  const present = await projectFolder(where, "present");
  await prism.register(present);
  const refused = await prism.del(`/api/workspaces/${projectWorkspaceId(present)}`);
  assert.equal(refused.status, 409);
  assert.equal(refused.json.code, "workspace_not_added");
  assert.ok(await entryOf(prism, projectWorkspaceId(present)));
});

test("a store workspace is missing only once every checkout of it is gone, and removing it leaves the store and its clone alone", async (context) => {
  const { where, prism } = await started(context);
  const store = await networkStore(where, "store");
  const api = await storeCheckout(context, where, "api", store.url);
  const web = await storeCheckout(context, where, "web", store.url);
  await prism.register(api);
  await prism.register(web);
  const id = workspaceId(store.identity);
  const clone = path.join(where.app, "stores", storeFolderId(store.identity));
  await rm(api, { recursive: true, force: true });
  const partly = await entryOf(prism, id);
  assert.equal(partly.missing, false, "a checkout that is left keeps the workspace readable");
  assert.deepEqual(partly.missingCheckouts, [api]);
  assert.equal((await prism.del(`/api/workspaces/${id}`)).status, 409, "a workspace with a checkout left is not removed");
  await rm(web, { recursive: true, force: true });
  assert.equal((await entryOf(prism, id)).missing, true);
  const cloned = await exists(clone);
  const removed = await prism.del(`/api/workspaces/${id}`);
  assert.equal(removed.status, 200, removed.body);
  assert.equal(await entryOf(prism, id), undefined);
  assert.equal(await exists(clone), cloned, "the store's clone is not touched");
  assert.ok(await exists(store.bare), "nor the store");
});

test("removing an added workspace also drops the registrations of its checkouts whose folders are gone", async (context) => {
  const { where, prism } = await started(context);
  const store = await networkStore(where, "store");
  const api = await storeCheckout(context, where, "api", store.url);
  await prism.register(api);
  const id = workspaceId(store.identity);
  assert.equal((await prism.post("/api/workspaces", { url: store.url })).status, 200);
  await rm(api, { recursive: true, force: true });
  const entry = await entryOf(prism, id);
  assert.equal(entry.missing, false, "an added workspace reads through its store's clone, so it is never missing");
  assert.deepEqual(entry.missingCheckouts, [api]);
  assert.equal((await prism.del(`/api/workspaces/${id}`)).status, 200);
  assert.equal(await entryOf(prism, id), undefined);
  assert.ok(!(await savedRoots(where)).includes(api));
});

test("a store checkout restored while its folder is gone rejoins its store's workspace once the folder is back", async (context) => {
  const { where, prism } = await started(context);
  const store = await networkStore(where, "store");
  const api = await storeCheckout(context, where, "api", store.url);
  await prism.register(api);
  const id = workspaceId(store.identity);
  await rename(api, `${api}.away`);
  await prism.app.close();
  const again = await startApp(context, where);
  assert.equal((await again.workspaces()).find((entry) => entry.checkouts.includes(api))?.missing, true);
  await rename(`${api}.away`, api);
  const back = await entryOf(again, id);
  assert.ok(back?.checkouts.includes(api), "the checkout is listed in its store's workspace again");
  assert.equal(back.missing, false);
  assert.equal(await entryOf(again, projectWorkspaceId(api)), undefined, "and in no workspace of its own");
});
