import assert from "node:assert/strict";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, exists, isolateGit, networkStore, place, pushToRemote, sha16, startApp, workspaceId } from "./fixtures/workspace-view.mjs";
import { settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/workspace-view.md §40, §41.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 2, 3, 4, and 5; each test names the clauses it checks at the start of its title.
// How the clones read a store's registrations that Prism cannot read: a registration that is no regular file and has no entry yet says so,
// and a repositories/ folder that is a link is never followed, as the store's own reader refuses it.

await isolateGit();

const TOTAL = "export const total = 1;\n";
const registration = (name, remotes) => `${JSON.stringify({ schemaVersion: 1, name, remotes, root: null, registeredAt: new Date().toISOString() }, null, 2)}\n`;
const unreadableMessage = (name) => `Prism cannot read the store's registration of ${name} in repositories/${name}.json, so it keeps no clone of its code.`;
// Prism refuses to add a store whose branch holds a link or a folder where a registration belongs, so such an entry reaches only the app's own store clone on this machine,
// where these tests put it; making a link on Windows needs a privilege that a test run may not hold, so the link cases run elsewhere.
const links = process.platform === "win32" ? "making a link on Windows needs a privilege" : false;

// A code remote that holds main, reached by https://github.com/acme/<name>.git, and the clone folder Prism would keep of it.
async function codeRemote(where, name) {
  alias(`https://github.com/acme/${name}.git`, await bareRemote(where.parent, `${name}-code.git`, { files: { "src/total.js": TOTAL } }));
  return { url: `https://github.com/acme/${name}.git`, clone: path.join(where.app, "code", `${sha16(`github.com/acme/${name}`)}.git`) };
}

// A store workspace that registers lib, and api too when api is true, with a page open and both cloned; storeClone is the app's own clone of the store.
// A long fetch interval leaves the registrations to the follow that turning code content on starts, so a test changes the store clone between follows.
async function workspace(context, { api: withApi = false } = {}) {
  const where = await place(context);
  const store = await networkStore(where);
  const lib = await codeRemote(where, "lib");
  const api = await codeRemote(where, "api");
  const evil = await codeRemote(where, "evil");
  await pushToRemote(where, store.bare, { "repositories/lib.json": registration("lib", [lib.url]), ...(withApi ? { "repositories/api.json": registration("api", [api.url]) } : {}) }, "register before listing");
  const prism = await startApp(context, where, { workspaceFetchMs: 60000 });
  await prism.grant();
  const added = await prism.post("/api/workspaces", { url: store.url });
  assert.equal(added.status, 200, added.body);
  const id = workspaceId(store.identity);
  const stream = http.get(`${prism.viewer}/w/${id}/api/events`);
  context.after(() => stream.destroy());
  const states = async () => Object.fromEntries(((await prism.get(`/w/${id}/api/index`)).json?.repositories ?? []).map((entry) => [entry.name, entry.code]));
  for (const name of withApi ? ["lib", "api"] : ["lib"]) assert.equal(await settled(async () => (await states())[name]?.state, "on", { timeout: 30000 }), "on", `${name} is cloned`);
  const { storeFolder } = await import("../../dist/server/review/workspaces.mjs");
  const storeClone = await storeFolder(store.identity, { ...process.env, PRISM_REVIEW_APP_DIR: where.app });
  // Turning lib's code content on reads the registrations again, as clause 5 says, which follows what the test changed.
  const follow = () => prism.put(`/w/${id}/api/code/lib`, { enabled: true });
  return { where, prism, id, states, storeClone, follow, api, evil };
}

test("clauses 3 and 4: a registration that is a link and has no entry yet is unreachable, saying Prism cannot read its registration, in the index, the files entries, and every Code route", { skip: links }, async (context) => {
  const { prism, id, states, storeClone, follow, api } = await workspace(context);
  // A link to a regular registration elsewhere in the store, which the store's own reader never follows.
  await mkdir(path.join(storeClone, "real"), { recursive: true });
  await writeFile(path.join(storeClone, "real", "api.json"), registration("api", [api.url]));
  await symlink(path.join("..", "real", "api.json"), path.join(storeClone, "repositories", "api.json"));
  const followed = await follow();
  assert.equal(followed.status, 200, followed.body);
  assert.deepEqual((await states()).api, { state: "unreachable", message: unreadableMessage("api") }, "the linked registration says that Prism cannot read it, never preparing");
  const files = await prism.get(`/w/${id}/api/code/files?scope=all`);
  assert.equal(files.status, 200, files.body);
  const entry = files.json.entries.find((item) => item.path === "api");
  assert.deepEqual([entry?.state, entry?.message], ["unreachable", unreadableMessage("api")], files.body);
  for (const route of ["branches?repository=api", "tree?repository=api&folder=", "components?repository=api", "file?repository=api&branch=main&path=src/total.js", "versions?repository=api&path=src/total.js&scope=all"]) {
    const answer = await prism.get(`/w/${id}/api/code/${route}`);
    assert.deepEqual([answer.status, answer.json?.code, answer.json?.message], [404, "code_unreachable", unreadableMessage("api")], `${route}: ${answer.body}`);
  }
  assert.equal(await exists(api.clone), false, "nothing is cloned through the link");
});

test("clauses 3 and 5: a registration that is a folder and has no entry yet is unreachable, and turning its code content on answers that its registration cannot be read, never no_remote", async (context) => {
  const { prism, id, states, storeClone, follow } = await workspace(context);
  // A folder where a registration's file belongs.
  await mkdir(path.join(storeClone, "repositories", "web.json"));
  const followed = await follow();
  assert.equal(followed.status, 200, followed.body);
  assert.deepEqual((await states()).web, { state: "unreachable", message: unreadableMessage("web") });
  const turnedOn = await prism.put(`/w/${id}/api/code/web`, { enabled: true });
  assert.deepEqual([turnedOn.status, turnedOn.json?.code, turnedOn.json?.message], [409, "registration_unreadable", unreadableMessage("web")], turnedOn.body);
  const off = await prism.put(`/w/${id}/api/code/web`, { enabled: false });
  assert.deepEqual([off.status, off.json?.code], [409, "code_always_on"], off.body);
});

test("clause 2: a repositories folder that becomes a link is not followed: the earlier registrations, entries, and clones stay, and nothing is listed or cloned through it", { skip: links }, async (context) => {
  const { where, prism, id, states, storeClone, follow, api, evil } = await workspace(context, { api: true });
  // A folder of this machine outside the store, holding a registration that the store does not hold.
  const outside = path.join(where.parent, "outside");
  await mkdir(outside);
  await writeFile(path.join(outside, "evil.json"), registration("evil", [evil.url]));
  await rm(path.join(storeClone, "repositories"), { recursive: true, force: true });
  await symlink(outside, path.join(storeClone, "repositories"));
  const followed = await follow();
  assert.equal(followed.status, 200, `lib keeps its earlier registration: ${followed.body}`);
  const now = await states();
  assert.deepEqual([now.lib?.state, now.api?.state], ["on", "on"], "the earlier registrations keep their states");
  assert.equal(Object.hasOwn(now, "evil"), false, `no repository is listed through the link: ${JSON.stringify(now)}`);
  const turnedOn = await prism.put(`/w/${id}/api/code/evil`, { enabled: true });
  assert.deepEqual([turnedOn.status, turnedOn.json?.code], [404, "repository_unknown"], turnedOn.body);
  assert.equal(await exists(api.clone), true, "the earlier clone stays");
  const tree = await prism.get(`/w/${id}/api/code/tree?repository=api&folder=src`);
  assert.equal(tree.status, 200, `the earlier clone still answers: ${tree.body}`);
  assert.equal(await exists(evil.clone), false, "nothing is cloned through the link");
});
