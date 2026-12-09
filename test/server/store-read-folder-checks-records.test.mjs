import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Requirements: docs/requirements/store-read-performance.md §10, §11.
// Folder checks of records read through a record key: a checkout's results last one read scope, a check that a drop overtook records nothing,
// and a record of an external store passes the same link checks as a store artifact.

const calls = [];
// While set, called with each lstat or realpath target before the call runs, as a change made while a check is in flight.
let during = null;
for (const name of ["lstat", "realpath"]) {
  const original = fs.promises[name];
  fs.promises[name] = function (target, ...rest) {
    calls.push({ name, target: String(target) });
    during?.(name, String(target));
    return original.call(this, target, ...rest);
  };
}
syncBuiltinESMExports();
const data = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-record-checks-data-")));
process.env.PLUGIN_DATA = data;
delete process.env.CLAUDE_PLUGIN_DATA;
const { forgetMigrations, locateRecord, readRecord, storePathsChanged, withRecordReads, writeRecord } = await import("../../dist/server/workflow/record-store.mjs");
test.after(() => rm(data, { recursive: true, force: true }));

const noLinks = process.platform === "win32" ? "creating a symlink needs a privilege Windows runners do not grant" : false;
const KEY = { kind: "format-migration", id: "run-0123456789abcdef" };
const RECORD = "format-migrations/run-0123456789abcdef.json";

async function workspace(context, { external = true } = {}) {
  const parent = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-record-checks-")));
  context.after(() => rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, "project");
  const store = path.join(parent, "store");
  await mkdir(path.join(root, ".prism"), { recursive: true });
  await mkdir(store);
  const config = "## Paths\n- Plans (scratch): docs/plans/\n- Roadmap: docs/roadmap.md\n";
  await writeFile(path.join(root, ".prism/workflow.md"), external ? `${config}\n## Workspace\n- Store: ../store\n- Repository: project\n` : config);
  forgetMigrations();
  await writeRecord(root, KEY, "{\"inside\":true}\n");
  return { parent, root, store, base: external ? store : path.join(root, ".prism") };
}

const read = (root) => withRecordReads(() => readRecord(root, KEY));

test("a checkout record folder that a pull replaces with a link outside the project is refused in the next read scope", { skip: noLinks }, async (context) => {
  const { parent, root, base } = await workspace(context, { external: false });
  assert.equal((await read(root)).bytes.toString("utf8"), "{\"inside\":true}\n");
  const folder = path.join(base, "format-migrations");
  await mkdir(path.join(parent, "outside"));
  await writeFile(path.join(parent, "outside", "run-0123456789abcdef.json"), "{\"outside\":true}\n");
  await rm(folder, { recursive: true });
  await symlink(path.join(parent, "outside"), folder);
  await assert.rejects(read(root), { code: "invalid_path" });
});

test("a folder check that a drop of its path overtakes records nothing, so the next read scope checks the folder again", async (context) => {
  const { root, base } = await workspace(context);
  const folder = path.join(base, "format-migrations");
  during = (name, target) => { if (target === folder) storePathsChanged([folder]); };
  try { await read(root); } finally { during = null; }
  calls.length = 0;
  await read(root);
  assert.ok(calls.some((call) => call.name === "lstat" && call.target === folder), "the folder's link check is made again");
  assert.ok(calls.some((call) => call.name === "realpath" && call.target === folder), "the folder's containment check is made again");
  calls.length = 0;
  await read(root);
  assert.deepEqual(calls.filter((call) => call.target === folder), [], "a check that no drop overtook is kept");
});

test("a store record replaced by a symbolic link is refused at the next read, naming the file", { skip: noLinks }, async (context) => {
  const { root, store } = await workspace(context);
  await read(root);
  const leaf = path.join(store, RECORD);
  await writeFile(path.join(store, "copy.json"), await readFile(leaf));
  await rm(leaf);
  await symlink(path.join(store, "copy.json"), leaf);
  const message = `The store file ${RECORD} is a symbolic link, which Prism does not follow.`;
  await assert.rejects(read(root), { code: "invalid_path", message });
  await assert.rejects(withRecordReads(() => locateRecord(root, KEY)), { code: "invalid_path", message });
});

test("a store record folder that is a link, also one that resolves inside the store, is refused, naming the folder", { skip: noLinks }, async (context) => {
  const { root, store } = await workspace(context);
  await rename(path.join(store, "format-migrations"), path.join(store, "elsewhere"));
  await symlink(path.join(store, "elsewhere"), path.join(store, "format-migrations"));
  const refused = (error) => error.code === "invalid_path" && error.message.startsWith("The store folder format-migrations ");
  await assert.rejects(read(root), refused);
  await assert.rejects(withRecordReads(() => locateRecord(root, KEY)), refused);
  await assert.rejects(readRecord(root, KEY), refused);
});
