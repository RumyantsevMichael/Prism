import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, exists, isolateGit, networkStore, place, pushToRemote, sha16, startApp, storeCheckout, workspaceId } from "./fixtures/workspace-view.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// The bounds of Prism's code clones: a clone that waits on its remote holds no change to the list of clones and no other repository's answer,
// the clones and fetches of one app run a few at a time, a first clone that failed is not tried again at every fetch,
// a registration that cannot be read keeps its clone, and a clone that no listed workspace's registration names any more goes, also after a restart;
// a file request about a repository without a clone answers as its code state says, and many registrations are read with few files open at once.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const { createCodeClones, readRegistrations } = await import("../../dist/server/review/code-clones.mjs");

const TOTAL = "export const total = 1;\n";

// A smart-HTTP Git server over the bare repositories in root that holds each request for a path that held accepts, until release is called, and counts the requests it took.
async function gitServer(context, root, { held = () => false } = {}) {
  const state = { requests: 0, waiting: [], held };
  const server = http.createServer((request, response) => {
    state.requests += 1;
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
          else headers[name] = value.join(":").trim();
        }
        response.writeHead(status, headers);
        response.end(output.subarray(end + 4));
      });
    };
    if (state.held(new URL(request.url, "http://127.0.0.1").pathname)) state.waiting.push(answer);
    else answer();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    state,
    release() {
      state.held = () => false;
      for (const answer of state.waiting.splice(0)) answer();
    }
  };
}

async function folder(context) {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-code-bounds-")));
  context.after(() => rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return parent;
}

const remotes = (entries) => new Map(Object.entries(entries).map(([name, url]) => [name, [url]]));

test("removing a registration whose first clone waits on its remote holds no other workspace's sync and no answer about another repository", async (context) => {
  const parent = await folder(context);
  await bareRemote(parent, "fast.git", { files: { "src/total.js": TOTAL } });
  const remote = await gitServer(context, parent, { held: (pathname) => pathname.startsWith("/slow.git") });
  const code = await createCodeClones({ directory: path.join(parent, "app") });
  context.after(async () => {
    remote.release();
    await code.close();
  });
  await code.sync("A", remotes({ slow: `${remote.url}/slow.git` }));
  assert.ok(await settled(() => remote.state.waiting.length > 0), "slow's first clone reached its remote, which holds it");
  const started = Date.now();
  await code.sync("A", new Map());
  await code.sync("B", remotes({ fast: `${remote.url}/fast.git` }));
  assert.ok(Date.now() - started < 5000, "neither sync waited for slow's clone");
  assert.equal((await settled(async () => (await code.state("B", "fast")).state, "on")), "on", "fast cloned while slow's clone still waits");
  assert.deepEqual((await code.tree("B", "fast", "src")).map((entry) => entry.path), ["src/total.js"]);
  assert.equal(remote.state.waiting.length > 0, true, "slow's clone still waits on its remote");
  remote.release();
  assert.deepEqual(await settled(async () => (await code.state("A", "slow")).state, "preparing"), "preparing", "slow has no entry once its registration left");
});

test("no more than four clones of one app's code folder reach their remotes at once, and every repository still reaches on", async (context) => {
  const parent = await folder(context);
  const names = ["one", "two", "three", "four", "five", "six"];
  for (const name of names) await bareRemote(parent, `${name}.git`, { files: { "src/total.js": TOTAL } });
  const remote = await gitServer(context, parent, { held: () => true });
  const code = await createCodeClones({ directory: path.join(parent, "app") });
  context.after(async () => {
    remote.release();
    await code.close();
  });
  await code.sync("w1", remotes(Object.fromEntries(names.map((name) => [name, `${remote.url}/${name}.git`]))));
  assert.equal(await settled(() => remote.state.waiting.length, 4), 4, "four clones reached their remotes");
  await pause(500, "a fifth clone must not reach its remote while four wait, which no event can show");
  assert.equal(remote.state.waiting.length, 4, "the other clones wait for a turn");
  remote.release();
  for (const name of names) assert.equal(await settled(async () => (await code.state("w1", name)).state, "on"), "on", `${name} cloned`);
});

test("a first clone that failed is not tried again at every workspace fetch", async (context) => {
  const parent = await folder(context);
  const remote = await gitServer(context, parent);
  const code = await createCodeClones({ directory: path.join(parent, "app") });
  context.after(() => code.close());
  assert.equal((await code.enable("w1", "missing", `${remote.url}/missing.git`)).state, "unreachable");
  const counted = remote.state.requests;
  assert.ok(counted > 0);
  await code.fetchAll("w1");
  await code.fetchAll("w1");
  assert.equal(remote.state.requests, counted, "the fetches left out the clone that just failed");
  assert.equal((await code.state("w1", "missing")).state, "unreachable");
});

test("a registration that cannot be read keeps its entry and its clone", async (context) => {
  const parent = await folder(context);
  await bareRemote(parent, "api.git", { files: { "src/total.js": TOTAL } });
  const remote = await gitServer(context, parent);
  const store = path.join(parent, "store");
  const registration = path.join(store, "repositories", "api.json");
  await mkdir(path.dirname(registration), { recursive: true });
  await writeFile(registration, `${JSON.stringify({ schemaVersion: 1, name: "api", remotes: [`${remote.url}/api.git`] })}\n`);
  const code = await createCodeClones({ directory: path.join(parent, "app") });
  context.after(() => code.close());
  const first = await readRegistrations(store);
  await code.sync("w1", first.remotes, { keep: first.unreadable });
  assert.equal(await settled(async () => (await code.state("w1", "api")).state, "on"), "on");
  // A folder where the registration's file was cannot be read as one.
  await rm(registration);
  await mkdir(registration);
  const again = await readRegistrations(store);
  assert.deepEqual([[...again.remotes.keys()], [...again.unreadable]], [[], ["api"]]);
  await code.sync("w1", again.remotes, { keep: again.unreadable });
  assert.equal((await code.state("w1", "api")).state, "on", "the unreadable registration keeps its state");
  assert.notEqual(await code.tree("w1", "api", ""), null, "the unreadable registration keeps its clone");
});

test("sweep deletes each clone folder that no entry names and nothing else under code", async (context) => {
  const parent = await folder(context);
  await bareRemote(parent, "api.git", { files: { "src/total.js": TOTAL } });
  const remote = await gitServer(context, parent);
  const codeFolder = path.join(parent, "app", "code");
  const orphan = path.join(codeFolder, "0123456789abcdef.git");
  const other = path.join(codeFolder, "notes");
  await mkdir(orphan, { recursive: true });
  await mkdir(other, { recursive: true });
  const code = await createCodeClones({ directory: path.join(parent, "app") });
  context.after(() => code.close());
  await code.sync("w1", remotes({ api: `${remote.url}/api.git` }));
  assert.equal(await settled(async () => (await code.state("w1", "api")).state, "on"), "on");
  await code.sweep();
  assert.equal(await settled(async () => !(await exists(orphan))), true, "the clone that no entry names is deleted");
  assert.equal(await exists(other), true, "a folder that is no clone stays");
  assert.notEqual(await code.tree("w1", "api", ""), null, "a named clone stays");
});

// A store workspace that registers api, whose code remote holds main, with a page open.
async function appWorkspace(context, options = {}) {
  const where = await place(context);
  const store = await networkStore(where);
  const remote = await bareRemote(where.parent, "api-code.git", { files: { "src/total.js": TOTAL } });
  alias("https://github.com/acme/api.git", remote);
  await storeCheckout(context, where, "api", store.url);
  const prism = await startApp(context, where, { workspaceFetchMs: 300, ...options });
  await prism.grant();
  assert.equal((await prism.post("/api/workspaces", { url: store.url })).status, 200);
  const id = workspaceId(store.identity);
  const stream = http.get(`${prism.viewer}/w/${id}/api/events`);
  context.after(() => stream.destroy());
  const clone = path.join(where.app, "code", `${sha16("github.com/acme/api")}.git`);
  const states = async (app = prism) => Object.fromEntries(((await app.get(`/w/${id}/api/index`)).json?.repositories ?? []).map((entry) => [entry.name, entry.code]));
  return { where, store, prism, id, clone, states };
}

test("a clone that no listed workspace registers when the app starts again is deleted, while a registered one stays", async (context) => {
  const { where, prism, id, clone, states } = await appWorkspace(context);
  assert.equal(await settled(async () => (await states()).api?.state, "on", { timeout: 30000 }), "on");
  await prism.app.close();
  // A clone whose registration left the store while the app was stopped, as an earlier version's or another store's clone would be.
  const orphan = path.join(where.app, "code", `${sha16("github.com/acme/gone")}.git`);
  await cp(clone, orphan, { recursive: true });
  const again = await startApp(context, where, { workspaceFetchMs: 300 });
  const reopened = http.get(`${again.viewer}/w/${id}/api/events`);
  context.after(() => reopened.destroy());
  assert.equal(await settled(async () => !(await exists(orphan)), true, { timeout: 30000 }), true, "the unregistered clone is deleted");
  assert.equal(await exists(clone), true, "the registered clone stays");
  assert.equal((await states(again)).api?.state, "on");
});

test("turning code content on for a repository registered since the latest follow clones it rather than refusing it", async (context) => {
  // A long fetch interval keeps the registrations that the workspace read when it was listed.
  const { where, store, prism, id, states } = await appWorkspace(context, { workspaceFetchMs: 60000 });
  assert.equal(await settled(async () => (await states()).api?.state, "on", { timeout: 30000 }), "on");
  const lib = await bareRemote(where.parent, "lib-code.git", { files: { "src/lib.js": TOTAL } });
  alias("https://github.com/acme/lib.git", lib);
  // The registration reaches the app's own clone of the store, as the store's sync brings it, without a workspace fetch following it.
  const { storeFolder } = await import("../../dist/server/review/workspaces.mjs");
  const storeClone = await storeFolder(store.identity, { ...process.env, PRISM_REVIEW_APP_DIR: where.app });
  await writeFile(path.join(storeClone, "repositories", "lib.json"), `${JSON.stringify({ schemaVersion: 1, name: "lib", remotes: ["https://github.com/acme/lib.git"], root: null, registeredAt: new Date().toISOString() }, null, 2)}\n`);
  const answer = await prism.put(`/w/${id}/api/code/lib`, { enabled: true });
  assert.equal(answer.status, 200, answer.body);
  assert.deepEqual([answer.json.repository, answer.json.code.state], ["lib", "on"]);
});

test("the file, versions, and difference routes answer preparing during a first clone and code_unreachable once it failed, and a clone without the file answers file_unavailable", async (context) => {
  const { where, store, prism, id, states } = await appWorkspace(context);
  assert.equal(await settled(async () => (await states()).api?.state, "on", { timeout: 30000 }), "on");
  await bareRemote(where.parent, "slow.git", { files: { "src/total.js": TOTAL } });
  const remote = await gitServer(context, where.parent, { held: (pathname) => pathname.startsWith("/slow.git") });
  context.after(() => remote.release());
  const registration = (name) => `${JSON.stringify({ schemaVersion: 1, name, remotes: [`${remote.url}/${name}.git`], root: null, registeredAt: new Date().toISOString() }, null, 2)}\n`;
  await pushToRemote(where, store.bare, { "repositories/slow.json": registration("slow"), "repositories/missing.json": registration("missing") }, "register slow and missing");
  const routes = (name) => [`file?repository=${name}&branch=main&path=src/total.js`, `versions?repository=${name}&path=src/total.js`, `diff?repository=${name}&branch=main&path=src/total.js`];
  assert.ok(await settled(() => remote.state.waiting.length > 0, true, { timeout: 30000 }), "slow's first clone reached its remote, which holds it");
  for (const route of routes("slow")) {
    const answer = await prism.get(`/w/${id}/api/code/${route}`);
    assert.deepEqual([answer.status, answer.json?.state], [202, "preparing"], `${route}: ${answer.body}`);
  }
  assert.equal(await settled(async () => (await states()).missing?.state, "unreachable", { timeout: 30000 }), "unreachable");
  const { message } = (await states()).missing;
  for (const route of routes("missing")) {
    const answer = await prism.get(`/w/${id}/api/code/${route}`);
    assert.deepEqual([answer.status, answer.json?.code, answer.json?.message], [404, "code_unreachable", message], `${route}: ${answer.body}`);
  }
  const lacking = await prism.get(`/w/${id}/api/code/file?repository=api&branch=main&path=src/none.js`);
  assert.deepEqual([lacking.status, lacking.json?.code], [404, "file_unavailable"], lacking.body);
  remote.release();
  assert.equal(await settled(async () => (await states()).slow?.state, "on", { timeout: 30000 }), "on");
  const read = await prism.get(`/w/${id}/api/code/file?repository=slow&branch=main&path=src/total.js`);
  assert.equal(read.status, 200, read.body);
  assert.equal(read.json.content, TOTAL);
});

test("a store's registrations are read with few files open at once, so more of them than the process may open all land in remotes", { skip: process.platform === "win32" && "the descriptor limit is set with a POSIX shell's ulimit" }, async (context) => {
  const store = path.join(await folder(context), "store");
  await mkdir(path.join(store, "repositories"), { recursive: true });
  const count = 600;
  for (let index = 0; index < count; index += 1) {
    await writeFile(path.join(store, "repositories", `r${index}.json`), `${JSON.stringify({ schemaVersion: 1, name: `r${index}`, remotes: [`https://example.invalid/r${index}.git`], root: null, registeredAt: "2026-01-01T00:00:00Z" })}\n`);
  }
  const module = new URL("../../dist/server/review/workspaces.mjs", import.meta.url).href;
  const script = `const { readRegistrations } = await import(${JSON.stringify(module)}); const read = await readRegistrations(${JSON.stringify(store)}); console.log(JSON.stringify({ remotes: read.remotes.size, unreadable: read.unreadable.size }));`;
  const child = spawn("sh", ["-c", 'ulimit -n 256 && exec "$0" --input-type=module -e "$1"', process.execPath, script], { stdio: ["ignore", "pipe", "pipe"] });
  const output = { stdout: "", stderr: "" };
  child.stdout.on("data", (chunk) => { output.stdout += chunk; });
  child.stderr.on("data", (chunk) => { output.stderr += chunk; });
  const status = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(status, 0, output.stderr);
  assert.deepEqual(JSON.parse(output.stdout.trim().split("\n").at(-1)), { remotes: count, unreadable: 0 }, output.stderr);
});
