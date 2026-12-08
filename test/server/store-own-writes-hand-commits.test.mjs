import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isolateGit } from "./fixtures/workspace-artifacts.mjs";

// A commit on the store's branch that no sync of a release that pushes only its own writes made, such as one a person or an agent made with Git in the store,
// is never pushed: the sync takes it off the branch, keeps every file on disk, and its changes then take the branch's version like any other unexplained difference.
const environment = await isolateGit();
const { cancelRecordSyncs, configureRecordSync, syncRecordStoreNow } = await import("../../dist/server/workflow/record-store-sync.mjs");
configureRecordSync({ debounceMs: 3600000, pullIntervalMs: 1e15 });
test.after(async () => { cancelRecordSyncs(); await rm(environment, { recursive: true, force: true }); });

const STATE = "initiatives/reports/state.json";
const ROADMAP = "roadmap.json";
const rec = (value) => `${JSON.stringify(value)}\n`;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["pipe", "pipe", "pipe"] }).toString().trim();
const remoteText = (remote, file) => { try { return `${git(remote, ["show", `main:${file}`])}\n`; } catch { return null; } };
const diskText = (store, file) => readFile(path.join(store, ...file.split("/")), "utf8").catch(() => null);

async function put(root, files) {
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(root, ...file.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
}

function commit(root, message) {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", message]);
}

async function ownWrite(store, file, bytes) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await put(store, { [`.prism-sync/own-writes/${stamp}-${randomBytes(4).toString("hex")}.json`]: rec({ schemaVersion: 1, files: [{ path: file, sha256: sha256(bytes) }] }) });
  await put(store, { [file]: bytes });
}

async function stores(context) {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-hand-commits-")));
  context.after(() => rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  git(parent, ["init", "-q", "--bare", "-b", "main", "remote.git"]);
  const remote = path.join(parent, "remote.git");
  git(parent, ["clone", "-q", remote, "other"]);
  const other = path.join(parent, "other");
  git(other, ["checkout", "-q", "-b", "main"]);
  await put(other, { [ROADMAP]: rec({ initiatives: [] }), [STATE]: rec({ step: 1 }) });
  commit(other, "records");
  git(other, ["push", "-q", "origin", "main"]);
  git(parent, ["clone", "-q", remote, "mine"]);
  const mine = path.join(parent, "mine");
  assert.equal((await syncRecordStoreNow(mine)).state, "ok");
  return { remote, other, mine };
}

test("§1 §2 §3 a commit made by hand in the store is never pushed: the branch drops it, the disk takes the remote's version, and its bytes are saved", async (context) => {
  const { remote, mine } = await stores(context);
  const before = git(remote, ["rev-parse", "main"]);
  await put(mine, { [STATE]: rec({ step: "committed by hand" }) });
  commit(mine, "a change made with Git");
  const status = await syncRecordStoreNow(mine);
  assert.equal(status.state, "ok", status.message);
  assert.equal(git(remote, ["rev-parse", "main"]), before, "the remote's branch did not move");
  assert.equal(remoteText(remote, STATE), rec({ step: 1 }));
  assert.equal(git(mine, ["rev-parse", "HEAD"]), before, "the store's branch no longer holds the commit made by hand");
  assert.equal(await diskText(mine, STATE), rec({ step: 1 }));
  assert.deepEqual(status.setAside.map((item) => item.path), [STATE]);
  assert.equal(await diskText(mine, status.setAside[0].savedAs), rec({ step: "committed by hand" }));
});

test("§1 a write of Prism's made after a commit by hand is still pushed, while the commit by hand is not", async (context) => {
  const { remote, mine } = await stores(context);
  await put(mine, { [STATE]: rec({ step: "committed by hand" }) });
  commit(mine, "a change made with Git");
  const roadmap = rec({ initiatives: ["mine"] });
  await ownWrite(mine, ROADMAP, roadmap);
  const status = await syncRecordStoreNow(mine);
  assert.equal(status.state, "ok", status.message);
  assert.equal(remoteText(remote, ROADMAP), roadmap, "Prism's own write reaches the remote");
  assert.equal(remoteText(remote, STATE), rec({ step: 1 }), "the change committed by hand does not");
  assert.deepEqual(status.setAside.map((item) => item.path), [STATE]);
});

test("§1 §8 a merge that git pull made by hand is never pushed, while the upstream's changes it brought stay", async (context) => {
  const { remote, other, mine } = await stores(context);
  await put(other, { [ROADMAP]: rec({ initiatives: ["other"] }) });
  commit(other, "other roadmap");
  git(other, ["push", "-q", "origin", "main"]);
  const upstream = git(remote, ["rev-parse", "main"]);
  await put(mine, { [STATE]: rec({ step: "committed by hand" }) });
  commit(mine, "a change made with Git");
  git(mine, ["pull", "-q", "--no-rebase", "--no-edit", "origin", "main"]);
  const status = await syncRecordStoreNow(mine);
  assert.equal(status.state, "ok", status.message);
  assert.equal(git(remote, ["rev-parse", "main"]), upstream, "nothing made by hand was pushed");
  assert.equal(await diskText(mine, ROADMAP), rec({ initiatives: ["other"] }), "the upstream's change stays on disk");
  assert.equal(await diskText(mine, STATE), rec({ step: 1 }));
  assert.deepEqual(status.setAside.map((item) => item.path), [STATE]);
});

test("§1 commits that this release's syncs made but could not push yet are pushed by a later sync", async (context) => {
  const { remote, mine } = await stores(context);
  const bytes = rec({ step: 5 });
  await ownWrite(mine, STATE, bytes);
  // The remote cannot be reached once, as when the network drops, so the sync's own commit waits on the branch.
  const away = `${remote}-away`;
  await rename(remote, away);
  const refused = await syncRecordStoreNow(mine);
  await rename(away, remote);
  assert.notEqual(refused.state, "ok");
  assert.notEqual(git(mine, ["rev-parse", "HEAD"]), git(remote, ["rev-parse", "main"]), "the sync's own commit waits on the branch");
  const status = await syncRecordStoreNow(mine);
  assert.equal(status.state, "ok", status.message);
  assert.equal(remoteText(remote, STATE), bytes);
  assert.equal(status.setAside, undefined, JSON.stringify(status.setAside));
});
