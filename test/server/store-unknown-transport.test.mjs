import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { exists, isolateGit } from "./fixtures/workspace-view.mjs";

// A store value of a transport that Git does not know starts the remote helper of its name, so Prism names no store by it and its Git commands allow only the transports a store may name.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const { isRemoteStore, managedStoreId, publicRemote, remoteLabel, storeIdentity, unknownTransport } = await import("../../dist/server/workflow/remote-url.mjs");
const { runGit } = await import("../../dist/server/workflow/record-store-sync.mjs");
const { forgetMigrations, recordStoreOf } = await import("../../dist/server/workflow/record-store.mjs");

const UNKNOWN = ["evil://host/x", "evil://git@host:22/x.git", "foo+bar://host/x", "codecommit://repo", "Evil.v2://host/x"];

// A folder with a stub git-remote-evil on PATH that records each run in a marker file.
async function stubHelper(context) {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-unknown-transport-")));
  const bin = path.join(parent, "bin");
  const marker = path.join(parent, "helper-ran");
  await mkdir(bin);
  await writeFile(path.join(bin, "git-remote-evil"), `#!/bin/sh\necho "$@" >> '${marker}'\nexit 1\n`);
  await chmod(path.join(bin, "git-remote-evil"), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  context.after(async () => { process.env.PATH = before; await rm(parent, { recursive: true, force: true }); });
  return { parent, marker };
}

test("a URL of a transport Git does not know names no network store", async () => {
  for (const value of UNKNOWN) {
    assert.equal(isRemoteStore(value), false, value);
    assert.equal(await managedStoreId(value), null, value);
    assert.equal(await storeIdentity(value), null, value);
    assert.equal(publicRemote(value), null, value);
    assert.equal(remoteLabel(value), null, value);
    assert.equal(unknownTransport(value), value.slice(0, value.indexOf(":")), value);
  }
  for (const value of ["https://h.example/store.git", "http://h.example/store", "ssh://git@h.example/store", "git://h.example/store", "file:///srv/store.git", "git@h.example:team/store.git", "h.example:/srv/store.git", "../store", "C:store"]) {
    assert.equal(unknownTransport(value), null, value);
  }
  for (const value of ["git@h.example:team/store.git", "h.example:/srv/store.git"]) assert.equal(isRemoteStore(value), true, value);
});

test("a record store named by an unknown transport is refused and no helper runs", { skip: process.platform === "win32" }, async (context) => {
  const { parent, marker } = await stubHelper(context);
  try { execFileSync("git", ["ls-remote", "evil://host/x"], { stdio: "pipe" }); } catch { /* The stub fails after it records that it ran. */ }
  assert.equal(await exists(marker), true, "Git itself starts the stub helper for this value");
  await rm(marker);
  const root = path.join(parent, "project");
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await writeFile(path.join(root, ".prism/workflow.md"), "## Workspace\n- Store: evil://token@host/x\n- Repository: project\n");
  forgetMigrations();
  await assert.rejects(recordStoreOf(root), (error) => {
    assert.equal(error.code, "store_unavailable");
    assert.match(error.message, /evil transport, which Prism does not reach/);
    assert.doesNotMatch(error.message, /token/);
    return true;
  });
  assert.equal(await exists(marker), false, "no helper ran");
});

test("store Git commands refuse every transport but the ones a store may name, whatever the environment allows", { skip: process.platform === "win32" }, async (context) => {
  const { parent, marker } = await stubHelper(context);
  const before = process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL = "evil:ext";
  context.after(() => { if (before === undefined) delete process.env.GIT_ALLOW_PROTOCOL; else process.env.GIT_ALLOW_PROTOCOL = before; });
  for (const url of ["evil://host/x", "evil::anything", "ext::sh -c true"]) {
    const listed = await runGit(parent, ["-c", "protocol.allow=always", "ls-remote", url]);
    assert.equal(listed.ok, false, url);
    assert.match(listed.stderr, /not allowed/, url);
  }
  assert.equal(await exists(marker), false, "no helper ran");
  const bare = path.join(parent, "store.git");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  for (const url of [bare, pathToFileURL(bare).href]) assert.equal((await runGit(parent, ["ls-remote", url])).ok, true, url);
});
