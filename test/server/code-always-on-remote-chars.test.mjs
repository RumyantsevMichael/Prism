import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, git, isolateGit, networkStore, place, pushToRemote, startApp, workspaceId } from "./fixtures/workspace-view.mjs";
import { settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/workspace-view.md §40, §41.
// Contract: docs/plans/workspace-management/project-settings-screen/slice.md clause 1; each test names the clauses it checks at the start of its title.
// A registration comes from the store, which any teammate can change, so each part of a network remote holds only characters that Git, curl, and the URL parser read alike,
// and a code clone reads the person's protocol policy as Git reads it.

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

// A workspace that registers lib, cloned through the person's insteadOf to a local bare repository, where a test adds registrations to the app's store clone before a follow.
async function clonedWorkspace(context) {
  const where = await place(context);
  alias("https://github.com/acme/lib.git", await bareRemote(where.parent, "lib-code.git", { files: { "src/total.js": TOTAL } }));
  const prism = await startApp(context, where, { workspaceFetchMs: 60000 });
  await prism.grant();
  const workspace = await addWorkspace(context, where, prism, "store", { lib: ["https://github.com/acme/lib.git"] });
  assert.equal((await settled(workspace.states, ended("lib"), { timeout: 30000 })).lib?.state, "on", "lib is cloned");
  const register = async (name, remotes) => {
    await writeFile(path.join(workspace.storeClone, "repositories", `${name}.json`), registration(name, remotes));
    return await prism.put(`/w/${workspace.id}/api/code/${name}`, { enabled: true });
  };
  return { where, prism, register, ...workspace };
}

// Set a value in the person's isolated global Git configuration until the test ends.
function personConfig(context, key, value) {
  const folder = path.dirname(process.env.GIT_CONFIG_GLOBAL);
  git(folder, "config", "--global", key, value);
  context.after(() => { git(folder, "config", "--global", "--unset-all", key); });
}

// Set an environment variable of the person's until the test ends.
function personEnv(context, name, value) {
  const saved = process.env[name];
  process.env[name] = value;
  context.after(() => { if (saved === undefined) delete process.env[name]; else process.env[name] = saved; });
}

const spoofs = [
  // Git percent-decodes the whole URL before it splits it, so the authority ends at the decoded '/' and Git asks ssh for other-host.invalid.
  ["a percent-encoded slash in its user part", "ssh://other-host.invalid%2fx@github.com/acme/lib.git"],
  // Git takes a bracketed text at the start of the authority as the host, while the URL parser reads it as the user.
  ["a bracketed user part", "ssh://[other-host.invalid]@github.com/acme/lib.git"]
];

for (const [what, spoof] of spoofs) {
  test(`clause 1: an ssh remote with ${what} never contacts the host Git would read from it, and never takes over another workspace's clone of the real repository`, { skip: posix }, async (context) => {
    const where = await place(context);
    const ssh = await fakeSsh(context, where);
    alias("https://github.com/acme/lib.git", await bareRemote(where.parent, "lib-code.git", { files: { "src/total.js": TOTAL } }));
    const prism = await startApp(context, where, { workspaceFetchMs: 300 });
    await prism.grant();
    const spoofing = await addWorkspace(context, where, prism, "spoofing", { junk: [spoof] });
    const junk = (await settled(spoofing.states, ended("junk"), { timeout: 30000 })).junk;
    assert.deepEqual(stateAndMessage(junk), ["unreachable", noRemote("junk")], `${spoof} counts as no network remote`);
    const turnOn = await prism.put(`/w/${spoofing.id}/api/code/junk`, { enabled: true });
    assert.deepEqual([turnOn.status, turnOn.json?.code], [409, "no_remote"], turnOn.body);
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
}

test("clause 1: a remote holding a NUL or another control character, or a part that Git reads differently from Prism, counts as no network remote rather than staying Preparing", { skip: posix }, async (context) => {
  const where = await place(context);
  await fakeSsh(context, where);
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  const remotes = {
    zero: "example.invalid:acme/lib\u0000x",
    control: "https://github.com/acme/l\u0001b.git",
    rubout: "ssh://git@github.com/acme/lib.git\u007f",
    // Git sends a dot segment to the host as it is, while the URL parser removes it, so the clone would be named after acme/lib.
    dots: "ssh://git@github.com/attacker/../acme/lib.git",
    // Git reads an upper-case scheme as a remote helper's name, not as its own transport.
    upper: "SSH://git@github.com/acme/lib.git",
    // Git looks up the whole authority of a git URL, user part and all, as the host.
    gituser: "git://u@github.com/acme/lib.git"
  };
  const workspace = await addWorkspace(context, where, prism, "store", Object.fromEntries(Object.entries(remotes).map(([name, remote]) => [name, [remote]])));
  const names = Object.keys(remotes);
  const states = await settled(workspace.states, (now) => names.every((name) => ended(name)(now)), { timeout: 30000 });
  for (const name of names) assert.deepEqual(stateAndMessage(states[name]), ["unreachable", noRemote(name)], `${JSON.stringify(remotes[name])} counts as no network remote: ${JSON.stringify(states[name])}`);
  const turnOn = await prism.put(`/w/${workspace.id}/api/code/zero`, { enabled: true });
  assert.deepEqual([turnOn.status, turnOn.json?.code], [409, "no_remote"], turnOn.body);
});

test("clause 1: a token-bearing https remote and the usual scp, ssh, and https spellings of a network remote still clone", { skip: posix }, async (context) => {
  const where = await place(context);
  await fakeSsh(context, where);
  const code = await bareRemote(where.parent, "ok-code.git", { files: { "src/total.js": TOTAL } });
  const usual = {
    token: "https://x-access-token:ghs_AbC123xyz@github.com/acme/token.git",
    oauth: "https://oauth2:glpat-xYz_1-2AbC@gitlab.com/acme/oauth.git",
    bare: "https://ghp_AbC123@github.com/acme/bare.git",
    scp: "git@github.com:acme/scp.git",
    ssh: "ssh://git@github.com/acme/ssh.git",
    port: "ssh://git@github.com:22/acme/port.git",
    https: "https://github.com/acme/my_lib+x~y.git",
    group: "https://gitlab.com/acme/group/sub-group/v1.2.git"
  };
  for (const remote of Object.values(usual)) alias(remote, code);
  const prism = await startApp(context, where, { workspaceFetchMs: 300 });
  await prism.grant();
  const workspace = await addWorkspace(context, where, prism, "store", Object.fromEntries(Object.entries(usual).map(([name, remote]) => [name, [remote]])));
  const names = Object.keys(usual);
  const states = await settled(workspace.states, (now) => names.every((name) => ended(name)(now)), { timeout: 30000 });
  for (const name of names) assert.equal(states[name]?.state, "on", `${usual[name]} is cloned: ${JSON.stringify(states[name])}`);
});

test("clause 1: a person's protocol.file.allow=Always lets a code clone use their insteadOf mirror, as their own Git reads the value in any letter case", { skip: posix }, async (context) => {
  const { where, register, states } = await clonedWorkspace(context);
  alias("https://github.com/acme/mirror.git", await bareRemote(where.parent, "mirror-code.git", { files: { "src/total.js": TOTAL } }));
  personConfig(context, "protocol.allow", "never");
  personConfig(context, "protocol.file.allow", "Always");
  const answer = await register("mirror", ["https://github.com/acme/mirror.git"]);
  assert.equal(answer.status, 200, answer.body);
  assert.equal((await settled(states, ended("mirror"), { timeout: 30000 })).mirror?.state, "on", "the mirror is cloned as the person's Git allows file");
});

test("clause 1: a person's protocol.file.allow=User with GIT_PROTOCOL_FROM_USER=2 lets a code clone use their insteadOf mirror, and GIT_PROTOCOL_FROM_USER=off keeps it from it", { skip: posix }, async (context) => {
  const { where, register, states } = await clonedWorkspace(context);
  alias("https://github.com/acme/mirror.git", await bareRemote(where.parent, "mirror-code.git", { files: { "src/total.js": TOTAL } }));
  alias("https://github.com/acme/refused.git", await bareRemote(where.parent, "refused-code.git", { files: { "src/total.js": TOTAL } }));
  personConfig(context, "protocol.file.allow", "User");
  personEnv(context, "GIT_PROTOCOL_FROM_USER", "2");
  const answer = await register("mirror", ["https://github.com/acme/mirror.git"]);
  assert.equal(answer.status, 200, answer.body);
  assert.equal((await settled(states, ended("mirror"), { timeout: 30000 })).mirror?.state, "on", "Git reads 2 as true, so the person's Git allows file");
  process.env.GIT_PROTOCOL_FROM_USER = "off";
  const refused = await register("refused", ["https://github.com/acme/refused.git"]);
  assert.equal(refused.status, 200, refused.body);
  assert.equal((await settled(states, ended("refused"), { timeout: 30000 })).refused?.state, "unreachable", "Git reads off as false, so the person's Git refuses file");
});
