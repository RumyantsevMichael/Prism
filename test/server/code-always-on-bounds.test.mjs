import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, exists, isolateGit, networkStore, place, pushToRemote, sha16, startApp, storeCheckout, workspaceId } from "./fixtures/workspace-view.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/workspace-view.md §40, §41.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clauses 1, 2, and 5; each test names the clauses it checks at the start of its title.
// The bounds of the clones that Prism keeps of every registered repository: a few clones and fetches at a time, a failed first clone tried again only after a wait,
// a removed registration that holds nothing up, a registration that cannot be read that keeps its clone, and a clone that no registration names any more deleted, also after a restart.

await isolateGit();

const TOTAL = "export const total = 1;\n";
const registration = (name, remotes, extra = {}) => `${JSON.stringify({ schemaVersion: 1, name, remotes, root: null, registeredAt: new Date().toISOString(), ...extra }, null, 2)}\n`;

// A smart-HTTP Git server over the bare repositories in root, which holds each request whose path held accepts until release is called, and counts the requests it took by path.
async function gitServer(context, root, { held = () => false } = {}) {
  const state = { requests: [], waiting: [], held };
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    state.requests.push(pathname);
    const answer = () => {
      const url = new URL(request.url, "http://127.0.0.1");
      const child = spawn("git", ["http-backend"], { env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers["content-type"] ?? "", HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "", GIT_PROTOCOL: request.headers["git-protocol"] ?? "", REMOTE_ADDR: "127.0.0.1" } });
      request.pipe(child.stdin);
      const chunks = [];
      child.stdout.on("data", (chunk) => chunks.push(chunk));
      child.on("close", () => {
        const output = Buffer.concat(chunks);
        const end = output.indexOf("\r\n\r\n");
        const headers = {};
        let status = 200;
        for (const line of output.subarray(0, end).toString("latin1").split("\r\n")) {
          const [name, ...value] = line.split(":");
          if (name.toLowerCase() === "status") status = Number.parseInt(value.join(":"), 10);
          else if (name) headers[name] = value.join(":").trim();
        }
        response.writeHead(status, headers);
        response.end(output.subarray(end + 4));
      });
    };
    if (state.held(pathname)) state.waiting.push(answer);
    else answer();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const release = () => {
    state.held = () => false;
    for (const answer of state.waiting.splice(0)) answer();
  };
  context.after(() => new Promise((resolve) => {
    release();
    server.closeAllConnections();
    server.close(resolve);
  }));
  return { url: `http://127.0.0.1:${server.address().port}`, state, release, reached: (name) => state.requests.filter((item) => item.startsWith(`/${name}.git/`)).length };
}

// A store workspace with a page open, whose store registers what the test pushes; repositories are the code remotes' bare folders.
// prepare, given the test's folders, may answer store files to push before the workspace is listed.
async function workspace(context, { prepare = null, ...options } = {}) {
  const where = await place(context);
  const store = await networkStore(where);
  const files = prepare ? await prepare(where) : null;
  if (files) await pushToRemote(where, store.bare, files, "register before listing");
  const prism = await startApp(context, where, { workspaceFetchMs: 300, ...options });
  await prism.grant();
  assert.equal((await prism.post("/api/workspaces", { url: store.url })).status, 200);
  const id = workspaceId(store.identity);
  const stream = http.get(`${prism.viewer}/w/${id}/api/events`);
  context.after(() => stream.destroy());
  const states = async (app = prism) => Object.fromEntries(((await app.get(`/w/${id}/api/index`)).json?.repositories ?? []).map((entry) => [entry.name, entry.code]));
  const stateOf = (name, expected, app = prism) => settled(async () => (await states(app))[name]?.state, expected, { timeout: 30000 });
  const clones = async () => (await readdir(path.join(where.app, "code")).catch(() => [])).filter((name) => /^[0-9a-f]{16}\.git$/.test(name)).sort();
  return { where, store, prism, id, states, stateOf, clones };
}

test("clause 1: no more than four clones reach their remotes at once, the others wait in turn, and every repository still reaches on", async (context) => {
  const { where, store, stateOf } = await workspace(context);
  const names = ["one", "two", "three", "four", "five", "six"];
  for (const name of names) await bareRemote(where.parent, `${name}.git`, { files: { "src/total.js": TOTAL } });
  const remote = await gitServer(context, where.parent, { held: () => true });
  await pushToRemote(where, store.bare, Object.fromEntries(names.map((name) => [`repositories/${name}.json`, registration(name, [`${remote.url}/${name}.git`])])), "register six repositories");
  assert.equal(await settled(() => remote.state.waiting.length, 4, { timeout: 30000 }), 4, "four clones reached their remotes");
  await pause(1000, "a fifth clone must not reach its remote while four wait on theirs, which no event can show");
  assert.equal(remote.state.waiting.length, 4, "the other two clones wait for a turn");
  assert.equal(new Set(remote.state.requests.map((item) => item.split("/")[1])).size, 4, "only four repositories' remotes were asked");
  remote.release();
  for (const name of names) assert.equal(await stateOf(name, "on"), "on", `${name} cloned once a turn was free`);
});

test("clause 1: a first clone that failed is not tried again at the next workspace fetches or Code requests, and turning code content on tries it at once", async (context) => {
  const { where, store, prism, id, stateOf } = await workspace(context);
  const remote = await gitServer(context, where.parent);
  await pushToRemote(where, store.bare, { "repositories/missing.json": registration("missing", [`${remote.url}/missing.git`]) }, "register missing");
  assert.equal(await stateOf("missing", "unreachable"), "unreachable");
  const counted = remote.reached("missing");
  assert.ok(counted > 0, "the first clone reached the remote");
  const branches = await prism.get(`/w/${id}/api/code/branches?repository=missing`);
  assert.deepEqual([branches.status, branches.json?.code], [404, "code_unreachable"], branches.body);
  await pause(2000, "the workspace fetches every 300 ms, and this checks that none of those fetches clones again, which no event can show");
  assert.equal(remote.reached("missing"), counted, "no workspace fetch or Code request within 60 seconds of the failure cloned again");
  const turnedOn = await prism.put(`/w/${id}/api/code/missing`, { enabled: true });
  assert.equal(turnedOn.status, 200, turnedOn.body);
  assert.deepEqual([turnedOn.json.repository, turnedOn.json.code.state], ["missing", "unreachable"]);
  assert.ok(remote.reached("missing") > counted, "turning code content on cloned again at once");
});

test("clauses 1 and 2: a registration that leaves while its first clone waits on its remote holds up no other repository, and its clone never stays", async (context) => {
  const { where, store, prism, id, stateOf, clones } = await workspace(context);
  await bareRemote(where.parent, "slow.git", { files: { "src/total.js": TOTAL } });
  await bareRemote(where.parent, "fast.git", { files: { "src/total.js": TOTAL } });
  const remote = await gitServer(context, where.parent, { held: (pathname) => pathname.startsWith("/slow.git/") });
  await pushToRemote(where, store.bare, { "repositories/slow.json": registration("slow", [`${remote.url}/slow.git`]) }, "register slow");
  assert.ok(await settled(() => remote.state.waiting.length > 0, true, { timeout: 30000 }), "slow's first clone reached its remote, which holds it");
  await pushToRemote(where, store.bare, {
    "repositories/slow.json": registration("slow", [`${remote.url}/slow.git`], { removedAt: new Date().toISOString() }),
    "repositories/fast.json": registration("fast", [`${remote.url}/fast.git`])
  }, "remove slow and register fast");
  assert.equal(await stateOf("fast", "on"), "on", "fast cloned while slow's clone still waits");
  const tree = await prism.get(`/w/${id}/api/code/tree?repository=fast&folder=src`);
  assert.equal(tree.status, 200, tree.body);
  assert.ok(remote.state.waiting.length > 0, "slow's clone still waits on its remote");
  remote.release();
  // A clone folder keeps a remote's non-default port, so remotes that differ only by port never share a clone.
  const fast = `${sha16(`${remote.url.replace(/:\d+$/, "")}/fast\0port ${new URL(remote.url).port}`)}.git`;
  assert.deepEqual(await settled(clones, [fast]), [fast], "slow's clone is deleted once its Git command ended, and fast's stays");
});

test("clause 2: a registration that cannot be read keeps its repository's state and clone", async (context) => {
  // A long fetch interval leaves the registrations to the follow that turning code content on starts.
  let remote;
  const { where, store, prism, id, stateOf } = await workspace(context, { workspaceFetchMs: 60000, prepare: async (where) => {
    await bareRemote(where.parent, "api.git", { files: { "src/total.js": TOTAL } });
    await bareRemote(where.parent, "lib.git", { files: { "src/lib.js": TOTAL } });
    remote = await gitServer(context, where.parent);
    return { "repositories/api.json": registration("api", [`${remote.url}/api.git`]), "repositories/lib.json": registration("lib", [`${remote.url}/lib.git`]) };
  } });
  assert.equal(await stateOf("api", "on"), "on");
  const { storeFolder } = await import("../../dist/server/review/workspaces.mjs");
  const storeClone = await storeFolder(store.identity, { ...process.env, PRISM_REVIEW_APP_DIR: where.app });
  // A folder where the registration's file was cannot be read as a registration.
  const file = path.join(storeClone, "repositories", "api.json");
  await rm(file);
  await mkdir(file);
  const followed = await prism.put(`/w/${id}/api/code/lib`, { enabled: true });
  assert.equal(followed.status, 200, followed.body);
  assert.equal((await prism.get(`/w/${id}/api/index`)).json.repositories.find((entry) => entry.name === "api")?.code?.state, "on", "the unreadable registration keeps its state");
  const tree = await prism.get(`/w/${id}/api/code/tree?repository=api&folder=src`);
  assert.equal(tree.status, 200, `the unreadable registration keeps its clone: ${tree.body}`);
});

test("clause 2: after a restart, a clone folder that no registration names is deleted, while a registered clone and any other folder under code stay", async (context) => {
  const where = await place(context);
  const store = await networkStore(where);
  const code = await bareRemote(where.parent, "api-code.git", { files: { "src/total.js": TOTAL } });
  alias("https://github.com/acme/api.git", code);
  await storeCheckout(context, where, "api", store.url);
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  assert.equal((await prism.post("/api/workspaces", { url: store.url })).status, 200);
  const id = workspaceId(store.identity);
  const states = async (app) => Object.fromEntries(((await app.get(`/w/${id}/api/index`)).json?.repositories ?? []).map((entry) => [entry.name, entry.code]));
  const stream = http.get(`${prism.viewer}/w/${id}/api/events`);
  context.after(() => stream.destroy());
  const clone = path.join(where.app, "code", `${sha16("github.com/acme/api")}.git`);
  assert.equal(await settled(async () => (await states(prism)).api?.state, "on", { timeout: 30000 }), "on");
  stream.destroy();
  await prism.app.close();
  // A clone whose registration left the store while the app was stopped, and a folder that is no clone.
  const orphan = path.join(where.app, "code", `${sha16("github.com/acme/gone")}.git`);
  const other = path.join(where.app, "code", "notes");
  await cp(clone, orphan, { recursive: true });
  await mkdir(other);
  await writeFile(path.join(other, "kept.txt"), "kept\n");
  const again = await startApp(context, where, { workspaceFetchMs: 300 });
  const reopened = http.get(`${again.viewer}/w/${id}/api/events`);
  context.after(() => reopened.destroy());
  assert.equal(await settled(async () => !(await exists(orphan)), true, { timeout: 30000 }), true, "the clone that no registration names is deleted");
  assert.equal(await exists(clone), true, "the registered clone stays");
  assert.equal(await exists(path.join(other, "kept.txt")), true, "a folder that is no clone stays");
  assert.equal(await settled(async () => (await states(again)).api?.state, "on", { timeout: 30000 }), "on");
});

test("clause 2: a registration that cannot be read when the app starts again keeps its clone", async (context) => {
  const where = await place(context);
  const store = await networkStore(where);
  const code = await bareRemote(where.parent, "api-code.git", { files: { "src/total.js": TOTAL } });
  alias("https://github.com/acme/api.git", code);
  await storeCheckout(context, where, "api", store.url);
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  assert.equal((await prism.post("/api/workspaces", { url: store.url })).status, 200);
  const id = workspaceId(store.identity);
  const states = async (app) => Object.fromEntries(((await app.get(`/w/${id}/api/index`)).json?.repositories ?? []).map((entry) => [entry.name, entry.code]));
  const stream = http.get(`${prism.viewer}/w/${id}/api/events`);
  context.after(() => stream.destroy());
  const clone = path.join(where.app, "code", `${sha16("github.com/acme/api")}.git`);
  assert.equal(await settled(async () => (await states(prism)).api?.state, "on", { timeout: 30000 }), "on");
  stream.destroy();
  await prism.app.close();
  const { storeFolder } = await import("../../dist/server/review/workspaces.mjs");
  const storeClone = await storeFolder(store.identity, { ...process.env, PRISM_REVIEW_APP_DIR: where.app });
  // A folder where the registration's file was cannot be read as a registration.
  const file = path.join(storeClone, "repositories", "api.json");
  await rm(file);
  await mkdir(file);
  const again = await startApp(context, where, { workspaceFetchMs: 300 });
  const reopened = http.get(`${again.viewer}/w/${id}/api/events`);
  context.after(() => reopened.destroy());
  assert.equal(await settled(async () => (await again.get(`/w/${id}/api/index`)).status, 200, { timeout: 30000 }), 200);
  await pause(3000, "the workspace follows its registrations every 300 ms, and this checks that none of those follows deletes the clone, which no event can show");
  assert.equal(await exists(clone), true, "the clone of a registration that cannot be read stays");
});

test("clause 5: turning code content on for a repository registered since the latest follow reads the registrations again and clones it", async (context) => {
  // A long fetch interval keeps the registrations that the workspace read when it was listed.
  const { where, store, prism, id } = await workspace(context, { workspaceFetchMs: 60000 });
  await bareRemote(where.parent, "lib.git", { files: { "src/lib.js": TOTAL } });
  const remote = await gitServer(context, where.parent);
  const { storeFolder } = await import("../../dist/server/review/workspaces.mjs");
  const storeClone = await storeFolder(store.identity, { ...process.env, PRISM_REVIEW_APP_DIR: where.app });
  await settled(() => exists(path.join(storeClone, ".git")), true, { timeout: 30000 });
  // The registration reaches the app's own clone of the store, as the store's sync brings it, without a workspace fetch following it.
  await mkdir(path.join(storeClone, "repositories"), { recursive: true });
  await writeFile(path.join(storeClone, "repositories", "lib.json"), registration("lib", [`${remote.url}/lib.git`]));
  const answer = await prism.put(`/w/${id}/api/code/lib`, { enabled: true });
  assert.equal(answer.status, 200, answer.body);
  assert.deepEqual([answer.json.repository, answer.json.code.state], ["lib", "on"]);
});
