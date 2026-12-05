import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, git, isolateGit, networkStore, place, pushToRemote, startApp, workspaceId } from "./fixtures/workspace-view.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/workspace-view.md §40, §41.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clause 1; each test names the clauses it checks at the start of its title.
// A registration comes from the store, which any teammate can change, and Prism clones every registered repository unasked,
// so a code clone is named after the host Git contacts, reaches no transport that the person's own Git configuration refuses, and starts no remote helper.

await isolateGit();
// Git settings that the test's own environment passes on, such as a host's insteadOf for github.com, are no part of the person's configuration here.
for (const name of Object.keys(process.env)) if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/.test(name)) delete process.env[name];
delete process.env.GIT_ALLOW_PROTOCOL;

const posix = process.platform === "win32" ? "the fake ssh and the fake remote helper are shell scripts" : false;
const TOTAL = "export const total = 1;\n";
const PLANTED = "export const planted = \"attacker\";\n";
const registration = (name, remotes) => `${JSON.stringify({ schemaVersion: 1, name, remotes, root: null, registeredAt: new Date().toISOString() }, null, 2)}\n`;
const noRemote = (name) => `The store's registration of ${name} lists no network remote, so Prism keeps no clone of its code.`;
const stateAndMessage = (code) => [code?.state, code?.message];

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

// A git-remote-evil and a git-remote-ext first on PATH that record each start in a log, which the test reads.
async function fakeHelpers(context, where) {
  const bin = path.join(where.parent, "helper-bin");
  const log = path.join(where.parent, "helper.log");
  await mkdir(bin, { recursive: true });
  for (const name of ["git-remote-evil", "git-remote-ext"]) {
    await writeFile(path.join(bin, name), `#!/bin/sh\necho "${name} ran: $*" >> '${log}'\nexit 1\n`);
    await chmod(path.join(bin, name), 0o755);
  }
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  context.after(() => { process.env.PATH = saved; });
  return { ran: async () => await readFile(log, "utf8").catch(() => "") };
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

const ended = (name) => (states) => states[name] && states[name].state !== "preparing";

// A workspace that registers lib, cloned through the person's insteadOf to a local bare repository, where a test adds registrations to the app's store clone before a follow.
async function clonedWorkspace(context) {
  const where = await place(context);
  const helpers = await fakeHelpers(context, where);
  alias("https://github.com/acme/lib.git", await bareRemote(where.parent, "lib-code.git", { files: { "src/total.js": TOTAL } }));
  const prism = await startApp(context, where, { workspaceFetchMs: 60000 });
  await prism.grant();
  const workspace = await addWorkspace(context, where, prism, "store", { lib: ["https://github.com/acme/lib.git"] });
  assert.equal((await settled(workspace.states, ended("lib"), { timeout: 30000 })).lib?.state, "on", "lib is cloned");
  const register = async (name, remotes) => {
    await writeFile(path.join(workspace.storeClone, "repositories", `${name}.json`), registration(name, remotes));
    return await prism.put(`/w/${workspace.id}/api/code/${name}`, { enabled: true });
  };
  return { where, prism, helpers, register, ...workspace };
}

test("clause 1: a scp remote with a colon before its @ never clones or fetches from the host Git would contact, and never takes over another workspace's clone of the real repository", { skip: posix }, async (context) => {
  const where = await place(context);
  const ssh = await fakeSsh(context, where);
  alias("https://github.com/acme/lib.git", await bareRemote(where.parent, "lib-code.git", { files: { "src/total.js": TOTAL } }));
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  // Git splits the scp form at its first ':', so it asks ssh for other-host.invalid, while the text after the '@' reads as github.com:acme/lib.
  const spoofing = await addWorkspace(context, where, prism, "spoofing", { junk: ["other-host.invalid:x@github.com:acme/lib"] });
  const junk = (await settled(spoofing.states, ended("junk"), { timeout: 30000 })).junk;
  assert.deepEqual(stateAndMessage(junk), ["unreachable", noRemote("junk")], "the spoof counts as no network remote");
  const real = await addWorkspace(context, where, prism, "real", { lib: ["https://github.com/acme/lib.git"] });
  assert.equal((await settled(real.states, ended("lib"), { timeout: 30000 })).lib?.state, "on", "the real repository is cloned");
  const fetched = await prism.put(`/w/${real.id}/api/code/lib`, { enabled: true });
  assert.equal(fetched.status, 200, fetched.body);
  const file = await prism.get(`/w/${real.id}/api/code/file?repository=lib&branch=main&path=src/total.js`);
  assert.equal(file.status, 200, file.body);
  assert.equal(file.json.content, TOTAL, "the real workspace shows the real repository's code");
  assert.equal((await ssh.log()).includes("other-host.invalid"), false, `no Git command asked ssh for other-host.invalid: ${await ssh.log()}`);
  assert.deepEqual(stateAndMessage((await spoofing.states()).junk), ["unreachable", noRemote("junk")]);
});

test("clause 1: a remote whose host Prism and Git read differently counts as no network remote, while the usual spellings of a network remote still clone", { skip: posix }, async (context) => {
  const where = await place(context);
  await fakeSsh(context, where);
  const code = await bareRemote(where.parent, "ok-code.git", { files: { "src/total.js": TOTAL } });
  alias("git@github.com:acme/scp.git", code);
  alias("ssh://git@github.com/acme/ssh.git", code);
  alias("https://github.com/acme/https.git", code);
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  const spoofs = {
    colon: "other-host.invalid:x@github.com:acme/lib",
    twoats: "https://a@other-host.invalid@github.com/acme/lib.git",
    backslash: "https://github.com\\@other-host.invalid/acme/lib.git",
    gitats: "git://a@other-host.invalid@github.com/acme/lib"
  };
  const usual = { scp: ["git@github.com:acme/scp.git"], ssh: ["ssh://git@github.com/acme/ssh.git"], https: ["https://github.com/acme/https.git"] };
  const workspace = await addWorkspace(context, where, prism, "store", { ...Object.fromEntries(Object.entries(spoofs).map(([name, remote]) => [name, [remote]])), ...usual });
  const names = [...Object.keys(spoofs), ...Object.keys(usual)];
  const states = await settled(workspace.states, (now) => names.every((name) => ended(name)(now)), { timeout: 30000 });
  for (const name of Object.keys(spoofs)) assert.deepEqual(stateAndMessage(states[name]), ["unreachable", noRemote(name)], `${spoofs[name]} counts as no network remote`);
  for (const name of Object.keys(usual)) assert.equal(states[name]?.state, "on", `${usual[name][0]} is cloned: ${JSON.stringify(states[name])}`);
});

test("clause 1: a person's protocol.http.allow=never keeps every code clone from reaching an http remote", { skip: posix }, async (context) => {
  const { register, states } = await clonedWorkspace(context);
  const requests = [];
  const server = http.createServer((request, response) => { requests.push(request.url); response.writeHead(404).end(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => server.close());
  personConfig(context, "protocol.http.allow", "never");
  const answer = await register("plain", [`http://127.0.0.1:${server.address().port}/acme/plain.git`]);
  assert.equal(answer.status, 200, answer.body);
  assert.equal((await settled(states, ended("plain"), { timeout: 30000 })).plain?.state, "unreachable", "the clone fails as the person's Git refuses http");
  assert.deepEqual(requests, [], "no request reached the http remote");
});

test("clause 1: a person's protocol.file.allow=never keeps a code clone from their insteadOf mirror, which works without it", { skip: posix }, async (context) => {
  const { where, register, states, prism, id } = await clonedWorkspace(context);
  const file = await prism.get(`/w/${id}/api/code/file?repository=lib&branch=main&path=src/total.js`);
  assert.equal(file.json?.content, TOTAL, "a mirror that the person's insteadOf names is cloned while their Git allows file");
  alias("https://github.com/acme/mirror.git", await bareRemote(where.parent, "mirror-code.git", { files: { "src/total.js": TOTAL } }));
  personConfig(context, "protocol.file.allow", "never");
  const answer = await register("mirror", ["https://github.com/acme/mirror.git"]);
  assert.equal(answer.status, 200, answer.body);
  assert.equal((await settled(states, ended("mirror"), { timeout: 30000 })).mirror?.state, "unreachable", "the clone fails as the person's Git refuses file");
});

test("clause 1: a person's GIT_ALLOW_PROTOCOL without file keeps a code clone from their insteadOf mirror", { skip: posix }, async (context) => {
  const { where, register, states } = await clonedWorkspace(context);
  alias("https://github.com/acme/mirror.git", await bareRemote(where.parent, "mirror-code.git", { files: { "src/total.js": TOTAL } }));
  process.env.GIT_ALLOW_PROTOCOL = "https:ssh";
  context.after(() => { delete process.env.GIT_ALLOW_PROTOCOL; });
  const answer = await register("mirror", ["https://github.com/acme/mirror.git"]);
  assert.equal(answer.status, 200, answer.body);
  assert.equal((await settled(states, ended("mirror"), { timeout: 30000 })).mirror?.state, "unreachable", "the clone fails as the person's GIT_ALLOW_PROTOCOL leaves out file");
});

test("clause 1: no remote helper runs for a registered remote or the person's insteadOf, even for a transport the person's configuration allows", { skip: posix }, async (context) => {
  const { register, states, helpers } = await clonedWorkspace(context);
  personConfig(context, "protocol.evil.allow", "always");
  personConfig(context, "protocol.ext.allow", "always");
  alias("https://github.com/acme/web.git", "evil://attacker.invalid/x");
  for (const [name, remote] of [["evil", "evil://attacker.invalid/x"], ["ext", "ext::sh -c true"]]) {
    const answer = await register(name, [remote]);
    assert.deepEqual([answer.status, answer.json?.code], [409, "no_remote"], `${remote}: ${answer.body}`);
    assert.deepEqual(stateAndMessage((await states())[name]), ["unreachable", noRemote(name)], `${remote} counts as no network remote`);
  }
  const web = await register("web", ["https://github.com/acme/web.git"]);
  assert.equal(web.status, 200, web.body);
  assert.equal((await settled(states, ended("web"), { timeout: 30000 })).web?.state, "unreachable", "the clone fails without the helper");
  await pause(1000, "a clone that a refused turn-on would start has no state to await, so give it time to start a helper");
  assert.equal(await helpers.ran(), "", "no remote helper ran");
});

// Set a value in the person's isolated global Git configuration until the test ends.
function personConfig(context, key, value) {
  const folder = path.dirname(process.env.GIT_CONFIG_GLOBAL);
  git(folder, "config", "--global", key, value);
  context.after(() => { git(folder, "config", "--global", "--unset-all", key); });
}
