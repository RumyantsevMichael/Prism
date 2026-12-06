import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { bareRemote, isolateGit } from "./fixtures/workspace-view.mjs";

// An SSH host can serve each account its own repositories, so two SSH remotes that differ only by their user are two repositories, each with a clone of its own.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const { createCodeClones } = await import("../../dist/server/review/code-clones.mjs");

// Set the SSH variables of the process for one test, and put the person's own values back after it.
function sshVariables(context, values) {
  const names = ["GIT_SSH_COMMAND", "GIT_SSH", "GIT_SSH_VARIANT"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) if (values[name] === undefined) delete process.env[name]; else process.env[name] = values[name];
  context.after(() => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
}

// An SSH program that serves each account the repositories in its own folder of homes, as a host with per-account home folders does; a remote without a user reaches the account git.
async function perAccountHost(parent) {
  const homes = path.join(parent, "homes");
  const program = path.join(parent, "ssh");
  await writeFile(program, `#!/bin/sh\nuser=git\nfor argument; do case "$argument" in *@*) user="\${argument%%@*}";; esac; command="$argument"; done\ncd '${homes}'/"$user" && exec sh -c "$command"\n`);
  await chmod(program, 0o755);
  return { homes, program };
}

// How many code clones the app keeps.
const cloneCount = async (app) => (await readdir(path.join(app, "code"))).filter((name) => name.endsWith(".git")).length;

test("two SSH remotes that differ only by their user get separate code clones, each with its own account's files", { skip: process.platform === "win32" }, async (context) => {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-code-users-")));
  context.after(() => rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const host = await perAccountHost(parent);
  for (const [account, total] of [["victim", 1], ["attacker", 2]]) {
    await mkdir(path.join(host.homes, account, "acme"), { recursive: true });
    await bareRemote(path.join(host.homes, account, "acme"), "lib", { files: { "src/total.js": `export const total = ${total};\n` } });
  }
  sshVariables(context, { GIT_SSH_COMMAND: host.program, GIT_SSH_VARIANT: "simple" });
  const app = path.join(parent, "app");
  const code = await createCodeClones({ directory: app });
  assert.equal((await code.enable("victim-workspace", "lib", "victim@git.invalid:acme/lib")).state, "on");
  assert.equal((await code.enable("attacker-workspace", "lib", "attacker@git.invalid:acme/lib")).state, "on");
  assert.equal(await cloneCount(app), 2);
  assert.equal((await code.file("victim-workspace", "lib", { branch: "main", path: "src/total.js" })).content, "export const total = 1;\n");
  assert.equal((await code.file("attacker-workspace", "lib", { branch: "main", path: "src/total.js" })).content, "export const total = 2;\n");
  // The SSH form of ssh:// and of the scp address name one user, so they are one remote.
  assert.equal((await code.enable("third-workspace", "lib", "ssh://attacker@git.invalid/acme/lib.git")).state, "on");
  assert.equal(await cloneCount(app), 2);
  assert.equal((await code.file("third-workspace", "lib", { branch: "main", path: "src/total.js" })).content, "export const total = 2;\n");
});

test("the git user, no user, and HTTPS spellings of one forge repository share one code clone", { skip: process.platform === "win32" }, async (context) => {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-code-users-")));
  context.after(() => rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const host = await perAccountHost(parent);
  await mkdir(path.join(host.homes, "git", "acme"), { recursive: true });
  await bareRemote(path.join(host.homes, "git", "acme"), "lib.git", { files: { "src/total.js": "export const total = 3;\n" } });
  sshVariables(context, { GIT_SSH_COMMAND: host.program, GIT_SSH_VARIANT: "simple" });
  const app = path.join(parent, "app");
  const code = await createCodeClones({ directory: app });
  const spellings = ["git@git.invalid:acme/lib.git", "ssh://git@git.invalid/acme/lib", "git.invalid:acme/lib.git", "ssh://git.invalid/acme/lib", "https://git.invalid/acme/lib"];
  for (const [index, remote] of spellings.entries()) await code.enable(`w${index}`, "lib", remote);
  assert.equal(await cloneCount(app), 1);
  assert.equal((await code.file("w4", "lib", { branch: "main", path: "src/total.js" })).content, "export const total = 3;\n");
});
