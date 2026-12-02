import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { heldServer } from "./fixtures/held-git-server.mjs";
import { bareRemote, isolateGit } from "./fixtures/workspace-view.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// Closing the review app ends its Git work first: a workspace's fetch timer and the code clones answer their close only once the fetch under way has ended,
// and the clones start no fetch after it, so no Git process of a closed app still holds a file or folder that its caller removes next, which Windows refuses with EBUSY.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const { createCodeClones } = await import("../../dist/server/review/code-clones.mjs");
const { watchWorkspace } = await import("../../dist/server/review/workspace-sync.mjs");

test("closing the code clones waits for the fetch under way to end, and no fetch starts after it", async (context) => {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-code-close-")));
  context.after(() => rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  await bareRemote(parent, "repo.git", { files: { "src/total.js": "export const total = 1;\n" } });
  const remote = await heldServer(context, parent);
  const code = await createCodeClones({ directory: path.join(parent, "app") });
  assert.equal((await code.enable("w1", "api", `${remote.url}/repo.git`)).state, "on");
  remote.hold();
  const before = remote.state.requests;
  const order = [];
  const fetched = code.fetchAll("w1").then(() => order.push("fetch"));
  assert.ok(await settled(() => remote.state.waiting.length > 0), "the fetch reached the remote, which holds it");
  const closed = code.close().then(() => order.push("close"));
  await pause(300, "closing must not end while the fetch it waits for is held, which no event can show");
  assert.deepEqual(order, [], "close has not answered while the fetch runs");
  remote.release();
  await Promise.all([fetched, closed]);
  assert.deepEqual(order, ["fetch", "close"], "close answers only after the fetch ended");
  const counted = remote.state.requests;
  assert.ok(counted > before);
  assert.equal(await code.fetchAll("w1"), false, "a closed clone set fetches nothing");
  assert.equal(remote.state.requests, counted, "no request reached the remote after close");
});

test("stopping a workspace's fetch timer answers once the fetch under way has ended", async () => {
  let release;
  const order = [];
  const sync = () => new Promise((resolve) => { release = () => resolve({ state: "ok" }); });
  const watch = watchWorkspace({ base: async () => "/clone", label: () => "store", intervalMs: 10000, sync, fetchCode: async () => { order.push("code"); } });
  watch.viewers(1);
  assert.ok(await settled(() => typeof release === "function"), "the first page starts a fetch");
  const stopped = watch.stop().then(() => order.push("stopped"));
  await pause(100, "stopping must not end while the held sync runs, which no event can show");
  assert.deepEqual(order, []);
  release();
  await stopped;
  assert.deepEqual(order, ["code", "stopped"], "stop answers after the sync and the code fetch that follows it");
});
