import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { heldServer } from "./fixtures/held-git-server.mjs";
import { bareRemote, commitFiles, git, isolateGit } from "./fixtures/workspace-view.mjs";
import { pause, settled } from "./fixtures/wait.mjs";

// How a code clone's fetches and its branch reads share time: no read starts while a fetch runs, a fetch that moves the tips starts their read,
// and a request waits for a fetch and a read together no longer than the longer of its two waits.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const { createCodeClones } = await import("../../dist/server/review/code-clones.mjs");

const names = (model) => (model?.branches ?? []).map((branch) => branch.name).sort();

// A clone of a remote served through a server that can hold each request, read once, with a work checkout that pushes to the remote.
async function heldClone(context) {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-code-fetches-")));
  context.after(() => rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const bare = await bareRemote(parent, "repo.git", { files: { "src/total.js": "export const total = 1;\n" } });
  const remote = await heldServer(context, parent);
  const code = await createCodeClones({ directory: path.join(parent, "app") });
  context.after(() => code.close());
  assert.equal((await code.enable("w1", "api", `${remote.url}/repo.git`)).state, "on");
  assert.deepEqual(names(await settled(() => code.branches("w1", "api"), (model) => model?.state !== "preparing")), ["main"]);
  const work = `${bare}.work`;
  const push = async (branch) => {
    git(work, "checkout", "-q", "-b", branch, "main");
    await commitFiles(work, { [`src/${branch.replace("/", "-")}.js`]: "export const pushed = true;\n" }, branch);
    git(work, "push", "-q", "origin", branch);
    git(work, "checkout", "-q", "main");
  };
  return { code, remote, push };
}

// A slow machine or remote makes a workspace's fetches follow each other at once, since the next one is due as soon as the last one ends.
test("a branch pushed before a fetch is answered while the next fetch runs, with no request between the two fetches", async (context) => {
  const { code, remote, push } = await heldClone(context);
  await push("team/late");
  assert.equal(await code.fetchAll("w1"), true, "the fetch moved the tips");
  // The next fetch starts at once and the remote holds it, so every request below arrives while a fetch runs.
  remote.hold();
  const next = code.fetchAll("w1");
  try {
    assert.ok(await settled(() => remote.state.waiting.length > 0), "the next fetch reached the remote, which holds it");
    const during = await settled(() => code.branches("w1", "api"), (model) => model?.state !== "preparing");
    assert.deepEqual(names(during), ["main", "team/late"], "the read of the moved tips ran while the next fetch was held");
  } finally {
    remote.release();
    await next;
  }
});

test("a request whose fetch outlasts its read wait answers preparing once the fetch ends rather than waiting for the read as well", async (context) => {
  const { code, remote, push } = await heldClone(context);
  await push("team/held");
  remote.hold();
  // The remote answers the fetch only after the request's whole wait has passed, a pace the test sets so that no wait is left for the read.
  const released = pause(1500, "the held fetch ends after the request's 1000 ms wait, which no event marks").then(() => remote.release());
  const answer = await code.branches("w1", "api", [], { freshMs: 0, waitMs: 1000 });
  await released;
  assert.deepEqual(answer, { state: "preparing" }, "the request did not wait for the read past its own wait");
  assert.deepEqual(names(await settled(() => code.branches("w1", "api"), (model) => model?.state !== "preparing")), ["main", "team/held"], "the read it started ends on its own");
});
