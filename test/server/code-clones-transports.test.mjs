import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { alias, bareRemote, isolateGit, networkStore, place, pushToRemote, startApp, workspaceId } from "./fixtures/workspace-view.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Requirements: docs/requirements/workspace-view.md §40, §41.
// A registration comes from the store, which any teammate can change, and Prism clones every registered repository unasked,
// so a remote that Git would reach through a remote helper of an unknown or local transport, such as evil:// or ext::, never starts that helper:
// it counts as no network remote, and every Git command of a code clone allows only the network transports, so a person's insteadOf cannot reach one either.

await isolateGit();

// A shell script stands in for the helper, which Git for Windows may not start as a program on PATH.
const posix = process.platform === "win32" ? "the fake remote helper is a shell script" : false;
const TOTAL = "export const total = 1;\n";
const registration = (name, remotes) => `${JSON.stringify({ schemaVersion: 1, name, remotes, root: null, registeredAt: new Date().toISOString() }, null, 2)}\n`;
const stateAndMessage = (code) => [code?.state, code?.message];
const noRemote = (name) => `The store's registration of ${name} lists no network remote, so Prism keeps no clone of its code.`;

// A git-remote-evil first on PATH that records each start in a log, which the test reads.
async function fakeHelper(context, where) {
  const bin = path.join(where.parent, "helper-bin");
  const log = path.join(where.parent, "helper.log");
  await mkdir(bin, { recursive: true });
  const helper = path.join(bin, "git-remote-evil");
  await writeFile(helper, `#!/bin/sh\necho "helper ran: $*" >> '${log}'\nexit 1\n`);
  await chmod(helper, 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  context.after(() => { process.env.PATH = saved; });
  return { ran: async () => await readFile(log, "utf8").catch(() => "") };
}

// A store workspace that registers lib, cloned, and whose page is open, with the app's own store clone, where a test adds registrations before the next follow.
async function workspace(context) {
  const where = await place(context);
  const helper = await fakeHelper(context, where);
  const store = await networkStore(where);
  alias("https://github.com/acme/lib.git", await bareRemote(where.parent, "lib-code.git", { files: { "src/total.js": TOTAL } }));
  await pushToRemote(where, store.bare, { "repositories/lib.json": registration("lib", ["https://github.com/acme/lib.git"]) }, "register lib");
  const prism = await startApp(context, where, { workspaceFetchMs: 60000 });
  await prism.grant();
  const added = await prism.post("/api/workspaces", { url: store.url });
  assert.equal(added.status, 200, added.body);
  const id = workspaceId(store.identity);
  const stream = http.get(`${prism.viewer}/w/${id}/api/events`);
  context.after(() => stream.destroy());
  const states = async () => Object.fromEntries(((await prism.get(`/w/${id}/api/index`)).json?.repositories ?? []).map((entry) => [entry.name, entry.code]));
  assert.equal(await settled(async () => (await states()).lib?.state, "on", { timeout: 30000 }), "on", "lib is cloned");
  const { storeFolder } = await import("../../dist/server/review/workspaces.mjs");
  const storeClone = await storeFolder(store.identity, { ...process.env, PRISM_REVIEW_APP_DIR: where.app });
  const follow = () => prism.put(`/w/${id}/api/code/lib`, { enabled: true });
  return { prism, id, states, storeClone, follow, helper };
}

test("a registered remote of an unknown URL scheme counts as no network remote, and its remote helper never runs after a follow or after turning its code content on", { skip: posix }, async (context) => {
  const { prism, id, states, storeClone, follow, helper } = await workspace(context);
  await writeFile(path.join(storeClone, "repositories", "evil.json"), registration("evil", ["evil://attacker.invalid/x"]));
  const followed = await follow();
  assert.equal(followed.status, 200, followed.body);
  assert.deepEqual(stateAndMessage((await states()).evil), ["unreachable", noRemote("evil")]);
  const enabled = await prism.put(`/w/${id}/api/code/evil`, { enabled: true });
  assert.deepEqual([enabled.status, enabled.json?.code], [409, "no_remote"], enabled.body);
  await pause(1000, "a clone that a refused turn-on would start has no state to await, so give it time to start the helper");
  assert.equal(await helper.ran(), "", "git-remote-evil never ran");
  assert.deepEqual(stateAndMessage((await states()).evil), ["unreachable", noRemote("evil")]);
});

test("a network remote that the person's insteadOf turns into an unknown transport never starts its remote helper", { skip: posix }, async (context) => {
  const { prism, id, states, storeClone, follow, helper } = await workspace(context);
  alias("https://github.com/acme/web.git", "evil://attacker.invalid/x");
  await writeFile(path.join(storeClone, "repositories", "web.json"), registration("web", ["https://github.com/acme/web.git"]));
  const followed = await follow();
  assert.equal(followed.status, 200, followed.body);
  const enabled = await prism.put(`/w/${id}/api/code/web`, { enabled: true });
  assert.equal(enabled.status, 200, enabled.body);
  assert.equal(await settled(async () => (await states()).web?.state, "unreachable", { timeout: 30000 }), "unreachable", "the clone fails without the helper");
  assert.equal(await helper.ran(), "", "git-remote-evil never ran");
});
