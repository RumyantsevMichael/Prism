import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, eventually, exists, git, isolateGit, networkStore, place, pushToRemote, sha16, startApp, storeCheckout, workspaceId } from "./fixtures/workspace-view.mjs";

// Requirements: docs/requirements/workspace-view.md §40, §41.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 1 to 6, and code-always-on-browser.test.mjs checks clauses 1 and 7 in a browser; each test names the clauses it checks at the start of its title.
// Prism keeps a blobless clone of every repository that a listed workspace's store registers, without anyone turning code content on.

await isolateGit();

const TOTAL = "export const total = 1;\n";

// A store workspace that registers api, whose code remote holds main, and web, whose code remote cannot be reached, with a page open; nothing turns code content on.
async function workspace(context) {
  const where = await place(context);
  const store = await networkStore(where);
  const code = await bareRemote(where.parent, "api-code.git", { files: { "src/total.js": TOTAL } });
  alias("https://github.com/acme/api.git", code);
  alias("https://github.com/acme/web.git", path.join(where.parent, "missing.git"));
  await storeCheckout(context, where, "api", store.url);
  await storeCheckout(context, where, "web", store.url);
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  assert.equal((await prism.post("/api/workspaces", { url: store.url })).status, 200);
  const id = workspaceId(store.identity);
  // An open page's events stream drives the workspace's fetches, as a person's open tab does.
  const stream = http.get(`${prism.viewer}/w/${id}/api/events`);
  context.after(() => stream.destroy());
  const clone = path.join(where.app, "code", `${sha16("github.com/acme/api")}.git`);
  const states = async () => Object.fromEntries(((await prism.get(`/w/${id}/api/index`)).json?.repositories ?? []).map((entry) => [entry.name, entry.code]));
  return { where, store, code, prism, id, clone, states };
}

test("clauses 1 and 3: every registered repository is cloned without a request, and its state is on or unreachable, never off", async (context) => {
  const { prism, id, clone, states } = await workspace(context);
  const seen = new Set();
  const settledStates = await eventually(async () => {
    const now = await states();
    for (const code of Object.values(now)) seen.add(code?.state);
    return now.api?.state === "on" && now.web?.state === "unreachable" ? now : null;
  }, 30000, "api cloned and web unreachable without any request");
  assert.equal(await exists(clone), true, "api's clone is in the app folder's code folder");
  assert.equal(git(clone, "rev-parse", "--is-bare-repository"), "true");
  assert.equal(git(clone, "config", "--get", "remote.origin.partialclonefilter"), "blob:none");
  assert.equal(typeof settledStates.web.message, "string");
  assert.equal(seen.has("off"), false, `no state is off: ${[...seen].join(", ")}`);
  const file = await prism.get(`/w/${id}/api/code/file?repository=api&branch=main&path=src/total.js`);
  assert.equal(file.status, 200, file.body);
  assert.equal(file.json.content, TOTAL);
});

test("clause 4: a repository whose clone never succeeded answers code_unreachable, and none answers code_off", async (context) => {
  const { prism, id, states } = await workspace(context);
  await eventually(async () => (await states()).web?.state === "unreachable", 30000, "web unreachable");
  for (const route of ["branches?repository=web", "tree?repository=web&folder=", "components?repository=web"]) {
    const answer = await prism.get(`/w/${id}/api/code/${route}`);
    assert.deepEqual([answer.status, answer.json?.code], [404, "code_unreachable"], `${route}: ${answer.body}`);
    assert.equal(answer.json.message, (await states()).web.message, "the refusal gives the state's message");
  }
});

test("clause 3: a registration that lists no network remote is unreachable with its own message", async (context) => {
  const { where, store, prism, id, states } = await workspace(context);
  await pushToRemote(where, store.bare, { "repositories/local.json": `${JSON.stringify({ schemaVersion: 1, name: "local", remotes: [], root: null, registeredAt: new Date().toISOString() }, null, 2)}\n` }, "register local");
  const local = await eventually(async () => (await states()).local ?? null, 30000, "the local registration");
  assert.equal(local.state, "unreachable");
  assert.equal(local.message, "The store's registration of local lists no network remote, so Prism keeps no clone of its code.");
  const answer = await prism.get(`/w/${id}/api/code/branches?repository=local`);
  assert.deepEqual([answer.status, answer.json?.code], [404, "code_unreachable"], answer.body);
});

test("clause 2: a registration that gains removedAt deletes its clone", async (context) => {
  const { where, store, clone, states } = await workspace(context);
  await eventually(async () => (await states()).api?.state === "on", 30000, "api cloned");
  const registration = JSON.parse(git(store.bare, "show", "main:repositories/api.json"));
  await pushToRemote(where, store.bare, { "repositories/api.json": `${JSON.stringify({ ...registration, removedAt: new Date().toISOString() }, null, 2)}\n` }, "remove api");
  await eventually(async () => !(await exists(clone)), 30000, "api's clone deleted");
  assert.equal(Object.hasOwn(await states(), "api"), false, "a removed repository leaves the workspace's repositories");
});

test("clauses 5 and 6: turning code content on fetches now, turning it off is refused, and the clone survives a restart without a saved choice", async (context) => {
  const { where, prism, id, clone, states } = await workspace(context);
  // The first clone runs on its own, and a PUT during it may answer preparing, so the PUT comes once the clone ended.
  await eventually(async () => (await states()).api?.state === "on", 30000, "api cloned");
  const fetched = await prism.put(`/w/${id}/api/code/api`, { enabled: true });
  assert.equal(fetched.status, 200, fetched.body);
  assert.equal(fetched.json.code.state, "on");
  const off = await prism.put(`/w/${id}/api/code/api`, { enabled: false });
  assert.deepEqual([off.status, off.json?.code], [409, "code_always_on"], off.body);
  assert.equal(await exists(clone), true);
  assert.equal(await exists(path.join(where.app, "code-content.json")), false, "Prism saves no choice of code content");
  await prism.app.close();
  const again = await startApp(context, where, { workspaceFetchMs: 300 });
  const reopened = http.get(`${again.viewer}/w/${id}/api/events`);
  context.after(() => reopened.destroy());
  const state = await eventually(async () => ((await again.get(`/w/${id}/api/index`)).json?.repositories ?? []).find((entry) => entry.name === "api")?.code?.state === "on", 30000, "api on after the restart");
  assert.equal(state, true);
  assert.equal(await exists(clone), true);
});
