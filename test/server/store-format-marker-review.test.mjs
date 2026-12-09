import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkout, commitFiles, exists, git, isolateGit, ok, server, workspace } from "./fixtures/workspace-artifacts.mjs";

// The store format guard's edges: a Git store whose branch Git cannot read, a store-format.json that is no regular file, and writes that only remove records.
const environment = await isolateGit();
test.after(() => rm(environment, { recursive: true, force: true }));
const { beforeStoreWrite, checkStoreFormat, noteStoreFormat } = await import("../../dist/server/workflow/store-format.mjs");
const { removeInitiativeRecords, removeRecord } = await import("../../dist/server/workflow/record-store.mjs");
const RELEASE = JSON.parse(await readFile(new URL("../../.claude-plugin/plugin.json", import.meta.url), "utf8")).version;
const MARKER = "store-format.json";
const OLDER = { env: { PRISM_STORE_FORMAT: "0" } };
const marker = (store) => readFile(path.join(store, MARKER), "utf8").then(JSON.parse, () => null);
const create = (prism, slug) => prism.call("update_initiative", { initiative: slug, expectedRevision: null, operations: [{ op: "create", slug, title: "Reports", requirements: ["r.md#1"] }] });

async function withoutGit(action) {
  const saved = process.env.PATH;
  process.env.PATH = path.join(os.tmpdir(), "prism-no-git-here");
  try { return await action(); } finally { process.env.PATH = saved; }
}

test("a Git store whose branch Git cannot read is of an unknown format, and an empty repository is of format 0", async (context) => {
  const store = await mkdtemp(path.join(os.tmpdir(), "prism-format-git-"));
  context.after(() => rm(store, { recursive: true, force: true }));
  git(store, "init", "-q", "-b", "main");
  assert.equal((await checkStoreFormat(store)).storeFormat, 0, "a repository without commits holds no format at its tip");
  await commitFiles(store, { [MARKER]: `${JSON.stringify({ schemaVersion: 1, format: 2, release: "9.0.0" })}\n` }, "newer format");
  await rm(path.join(store, MARKER));
  assert.equal((await checkStoreFormat(store)).storeFormat, 2);
  const check = await withoutGit(() => checkStoreFormat(store));
  assert.equal(check.refused, true);
  assert.equal(check.lower, false, "no marker is queued for a store whose branch was not read");
  assert.equal(check.storeFormat, null);
  assert.equal(await exists(path.join(store, MARKER)), false);
});

test("a store-format.json that is a FIFO reads as an unknown format without waiting for a writer", { skip: process.platform === "win32" }, async (context) => {
  const store = await mkdtemp(path.join(os.tmpdir(), "prism-format-fifo-"));
  context.after(() => rm(store, { recursive: true, force: true }));
  execFileSync("mkfifo", [path.join(store, MARKER)]);
  let timer;
  const check = await Promise.race([checkStoreFormat(store), new Promise((resolve) => { timer = setTimeout(() => resolve("timed out"), 5000); })]);
  clearTimeout(timer);
  assert.notEqual(check, "timed out", "the check settles");
  assert.equal(check.refused, true);
  assert.equal(check.storeFormat, null);
});

test("removing an initiative's records from a store of an older format records this process's format first", async (context) => {
  const machine = await workspace(context);
  const root = await checkout(machine, "api");
  ok(await create(await server(context, machine, root, OLDER), "reports"));
  assert.equal(await exists(path.join(machine.store, MARKER)), false);
  await removeInitiativeRecords(root, "reports");
  assert.deepEqual(await marker(machine.store), { schemaVersion: 1, format: 1, release: RELEASE });
  assert.equal(await exists(path.join(machine.store, "initiatives/reports/initiative.json")), false);
});

test("removing one record from a store of an older format records this process's format first", async (context) => {
  const machine = await workspace(context);
  const root = await checkout(machine, "api");
  ok(await create(await server(context, machine, root, OLDER), "reports"));
  assert.equal(await exists(path.join(machine.store, MARKER)), false);
  assert.equal(await removeRecord(root, { kind: "initiative", initiative: "reports" }), true);
  assert.deepEqual(await marker(machine.store), { schemaVersion: 1, format: 1, release: RELEASE });
  assert.equal(await exists(path.join(machine.store, "initiatives/reports/initiative.json")), false);
});

// Windows refuses a rename while another process holds the target, and the marker's rename is then retried; these tests play that refusal on every platform.
async function asWindows(action) {
  const saved = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...saved, value: "win32" });
  try { return await action(); } finally { Object.defineProperty(process, "platform", saved); }
}
const busy = () => Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
const lowerCheck = { refused: false, lower: true, storeFormat: 0, format: 1, release: null, heldChanges: 0 };

test("a marker that another release writes while this process retries its busy rename stays as that release wrote it", async (context) => {
  const store = await mkdtemp(path.join(os.tmpdir(), "prism-format-retry-"));
  context.after(() => rm(store, { recursive: true, force: true }));
  const other = { schemaVersion: 1, format: 2, release: "99.0.0" };
  let renames = 0;
  noteStoreFormat(store, lowerCheck);
  await asWindows(() => beforeStoreWrite(store, {
    renameFile: async (from, to) => {
      renames += 1;
      if (renames === 1) {
        // The other release's process writes its marker and still holds it when this process's first rename runs.
        await writeFile(path.join(store, MARKER), `${JSON.stringify(other)}\n`);
        throw busy();
      }
      return rename(from, to);
    },
  }));
  assert.equal(renames, 1, "no retry follows once a marker is on disk");
  assert.deepEqual(await marker(store), other);
  assert.deepEqual(await readdir(store), [MARKER], "the temporary marker is removed");
});

test("a busy rename of the marker is retried while no marker appears", async (context) => {
  const store = await mkdtemp(path.join(os.tmpdir(), "prism-format-retry-"));
  context.after(() => rm(store, { recursive: true, force: true }));
  let renames = 0;
  noteStoreFormat(store, lowerCheck);
  await asWindows(() => beforeStoreWrite(store, {
    renameFile: async (from, to) => {
      renames += 1;
      if (renames < 3) throw busy();
      return rename(from, to);
    },
  }));
  assert.equal(renames, 3);
  assert.deepEqual(await marker(store), { schemaVersion: 1, format: 1, release: RELEASE });
  assert.deepEqual(await readdir(store), [MARKER]);
});
