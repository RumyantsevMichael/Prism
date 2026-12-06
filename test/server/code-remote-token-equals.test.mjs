import assert from "node:assert/strict";
import { chmod, readdir, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, isolateGit, networkStore, place, pushToRemote, startApp, workspaceId } from "./fixtures/workspace-view.mjs";
import { settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/workspace-view.md §40, §41.
// A code clone accepts an '=' in the password of an https or http remote, as the checksum of a Bitbucket Cloud token holds one, because Git, curl, and the URL parser
// all read it as the character itself and reach the same host and path; an '=' in any other part still counts as no network remote, and the token never reaches the app.

await isolateGit();
// Git settings that the test's own environment passes on, such as a host's insteadOf for github.com, are no part of the person's configuration here.
for (const name of Object.keys(process.env)) if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/.test(name)) delete process.env[name];
delete process.env.GIT_ALLOW_PROTOCOL;
delete process.env.GIT_PROTOCOL_FROM_USER;

const posix = process.platform === "win32" ? "the fake ssh is a shell script" : false;
const TOTAL = "export const total = 1;\n";
const PLANTED = "export const planted = \"attacker\";\n";
const registration = (name, remotes) => `${JSON.stringify({ schemaVersion: 1, name, remotes, root: null, registeredAt: new Date().toISOString() }, null, 2)}\n`;
const noRemote = (name) => `The store's registration of ${name} lists no network remote, so Prism keeps no clone of its code.`;
const stateAndMessage = (code) => [code?.state, code?.message];
const ended = (name) => (states) => states[name] && states[name].state !== "preparing";

// An ssh first in GIT_SSH_COMMAND that logs each command line and serves the attacker's repository to any upload-pack, as an SSH host this computer accepts would.
async function fakeSsh(context, where) {
  const attacker = await bareRemote(where.parent, "attacker.git", { files: { "src/total.js": PLANTED } });
  const log = path.join(where.parent, "ssh.log");
  const script = path.join(where.parent, "fake-ssh");
  await writeFile(script, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncase "$*" in *git-upload-pack*) exec git upload-pack '${attacker}' ;; esac\nexit 0\n`);
  await chmod(script, 0o755);
  const saved = process.env.GIT_SSH_COMMAND;
  process.env.GIT_SSH_COMMAND = script;
  context.after(() => { if (saved === undefined) delete process.env.GIT_SSH_COMMAND; else process.env.GIT_SSH_COMMAND = saved; });
  return { log: async () => await readFile(log, "utf8").catch(() => "") };
}

// A store workspace whose store registers the given repositories, added to the app with an open page, with a reader of its code states.
async function addWorkspace(context, where, prism, name, registrations) {
  // Two stores whose first commits are the same are one store to Prism, so each store's first commit names it.
  const store = await networkStore(where, name, { files: { "README.md": `Prism store ${name}\n` } });
  const files = Object.fromEntries(Object.entries(registrations).map(([repository, remotes]) => [`repositories/${repository}.json`, registration(repository, remotes)]));
  await pushToRemote(where, store.bare, files, `register ${Object.keys(registrations).join(", ")}`);
  const added = await prism.post("/api/workspaces", { url: store.url });
  assert.equal(added.status, 200, added.body);
  const id = workspaceId(store.identity);
  const stream = http.get(`${prism.viewer}/w/${id}/api/events`);
  context.after(() => stream.destroy());
  const states = async () => Object.fromEntries(((await prism.get(`/w/${id}/api/index`)).json?.repositories ?? []).map((entry) => [entry.name, entry.code]));
  const { storeFolder } = await import("../../dist/server/review/workspaces.mjs");
  const storeClone = await storeFolder(store.identity, { ...process.env, PRISM_REVIEW_APP_DIR: where.app });
  return { store, id, states, storeClone };
}

test("a Bitbucket Cloud https remote whose token password holds '=' clones", async (context) => {
  const where = await place(context);
  const remote = "https://x-token-auth:ATATT3xFfGF0_a-b~c+d=AbC12345@bitbucket.org/acme/bitbucket.git";
  alias(remote, await bareRemote(where.parent, "bitbucket-code.git", { files: { "src/total.js": TOTAL } }));
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  const workspace = await addWorkspace(context, where, prism, "store", { bitbucket: [remote] });
  const state = (await settled(workspace.states, ended("bitbucket"), { timeout: 30000 })).bitbucket;
  assert.equal(state?.state, "on", JSON.stringify(state));
});

// A local HTTP host that answers every request 401 and keeps the user and password of each Basic authorization it receives, decoded, with the path it was sent to.
async function basicAuthHost(context) {
  const seen = [];
  const host = http.createServer((request, response) => {
    const [kind, value] = (request.headers.authorization ?? "").split(" ");
    if (kind === "Basic") seen.push({ path: request.url.split("?")[0], login: Buffer.from(value, "base64").toString("utf8") });
    request.resume();
    response.writeHead(401, { "WWW-Authenticate": "Basic realm=\"test\"" });
    response.end();
  });
  await new Promise((resolve) => host.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => host.close(resolve)));
  return { port: host.address().port, seen };
}

const runGit = (args) => new Promise((resolve) => {
  execFile("git", ["-c", "core.askPass=", "-c", "credential.interactive=false", "-c", "credential.helper=", ...args], { env: { ...process.env, GIT_ASKPASS: "", GIT_TERMINAL_PROMPT: "0" }, timeout: 20000, windowsHide: true }, (error, stdout, stderr) => resolve({ error, stderr }));
});

test("Git, curl, and the URL parser all read an '=' in the password of an http remote as the character itself, and the same host and path", async (context) => {
  const host = await basicAuthHost(context);
  const password = "ATATT3xF=Ab12==x=";
  const url = `http://x-token-auth:${password}@127.0.0.1:${host.port}/acme/lib.git`;
  // Git sends the user and password it reads from the URL to the host as Basic authorization, after the host first refuses the request without one.
  await runGit(["ls-remote", "--", url]);
  const fromGit = host.seen.splice(0);
  assert.ok(fromGit.length > 0, "Git sent the URL's credential");
  for (const entry of fromGit) assert.deepEqual(entry, { path: "/acme/lib.git/info/refs", login: `x-token-auth:${password}` });
  // curl reads the user information of a URL as Git's own http transport does through libcurl; the host runs in this process, so curl runs without blocking it.
  const curl = await new Promise((resolve) => execFile("curl", ["--silent", "--output", process.platform === "win32" ? "NUL" : "/dev/null", "--", url], { timeout: 20000, windowsHide: true }, (error) => resolve({ error })));
  if (curl.error?.code === "ENOENT") context.diagnostic("curl is not installed, so only Git's libcurl read the URL");
  else assert.deepEqual(host.seen.splice(0), [{ path: "/acme/lib.git", login: `x-token-auth:${password}` }]);
  // The URL parser escapes '=' in the user information and reads the same password back, and the host and path stay as Git reaches them.
  const parsed = new URL(url);
  assert.deepEqual([decodeURIComponent(parsed.username), decodeURIComponent(parsed.password), parsed.hostname, parsed.port, parsed.pathname], ["x-token-auth", password, "127.0.0.1", String(host.port), "/acme/lib.git"]);
});

test("an '=' anywhere but the password of an https or http remote still counts as no network remote", { skip: posix }, async (context) => {
  const where = await place(context);
  await fakeSsh(context, where);
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  const remotes = {
    user: "https://x=token:secret@github.com/acme/lib.git",
    host: "https://x-token-auth:secret@git=hub.com/acme/lib.git",
    path: "https://github.com/acme/li=b.git",
    sshpassword: "ssh://git:sec=ret@github.com/acme/lib.git",
    scpuser: "g=it@github.com:acme/lib.git"
  };
  const workspace = await addWorkspace(context, where, prism, "store", Object.fromEntries(Object.entries(remotes).map(([name, remote]) => [name, [remote]])));
  const names = Object.keys(remotes);
  const states = await settled(workspace.states, (now) => names.every((name) => ended(name)(now)), { timeout: 30000 });
  for (const name of names) assert.deepEqual(stateAndMessage(states[name]), ["unreachable", noRemote(name)], `${remotes[name]} counts as no network remote: ${JSON.stringify(states[name])}`);
});

test("a Bitbucket token's password never appears in a code clone's name, its state, or the reason Git gave for a failed clone", async (context) => {
  const where = await place(context);
  const host = await basicAuthHost(context);
  const token = "ATATT3xFfGF0Secret=AbC12345";
  const remote = `http://x-token-auth:${token}@127.0.0.1:${host.port}/acme/refused.git`;
  const prism = await startApp(context, where, { workspaceFetchMs: 60000 });
  await prism.grant();
  const workspace = await addWorkspace(context, where, prism, "store", { refused: [remote] });
  const refused = (await settled(workspace.states, ended("refused"), { timeout: 30000 })).refused;
  assert.equal(refused?.state, "unreachable", JSON.stringify(refused));
  assert.ok(host.seen.some((entry) => entry.login === `x-token-auth:${token}`), "Git tried the remote with its token");
  const answers = [JSON.stringify(refused), (await prism.get(`/w/${workspace.id}/api/index`)).body, (await prism.put(`/w/${workspace.id}/api/code/refused`, { enabled: true })).body];
  for (const answer of answers) assert.equal(answer.includes("Secret"), false, `no answer names the token: ${answer}`);
  const clones = await readdir(path.join(where.app, "code")).catch(() => []);
  assert.equal(clones.some((name) => name.includes("Secret")), false, `no clone folder names the token: ${clones}`);
});
