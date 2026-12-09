import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Requirements: docs/requirements/store-read-performance.md §7, §8, §9.
// The store read layer hands each caller bytes of its own, answers current() after its check of the store's HEAD and write token,
// and moves its revision when another process replaces the write token, without moving it for a write of its own a second time.

const data = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-layer-stamp-data-")));
process.env.PLUGIN_DATA = data;
delete process.env.CLAUDE_PLUGIN_DATA;
const { storeReads, withStoreReadScope } = await import("../../dist/server/workflow/store-reads.mjs");
test.after(() => rm(data, { recursive: true, force: true }));

async function store(context) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "prism-layer-stamp-")));
  context.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

test("a caller that changes the bytes it got changes no later read of the unchanged file", async (context) => {
  const base = await store(context);
  await writeFile(path.join(base, "record.md"), "secret-A");
  const layer = storeReads(base);
  const first = await layer.file("record.md", 1024);
  first.bytes[0] = 0x58;
  const second = await layer.file("record.md", 1024);
  assert.equal(second.bytes.toString("utf8"), "secret-A");
  second.bytes[1] = 0x58;
  assert.equal((await layer.file("record.md", 1024)).bytes.toString("utf8"), "secret-A");
});

test("a write token that another process replaces moves the revision at the next check, and an own write moves it once", async (context) => {
  const base = await store(context);
  const layer = storeReads(base);
  const start = await layer.current();
  assert.equal(await layer.current(), start, "an unchanged store keeps its revision");
  await layer.write("a.md", "a");
  const written = await layer.current();
  assert.notEqual(written, start);
  assert.equal(await layer.current(), written, "the layer's own token does not move it again");
  let computed = 0;
  assert.equal(await layer.derived("count", () => ++computed), 1);
  assert.equal(await layer.derived("count", () => ++computed), 1);
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/server/workflow/store-reads.mjs");
  const script = `const { storeReads } = await import(${JSON.stringify(new URL(`file://${dist}`).href)}); await storeReads(${JSON.stringify(base)}).write("b.md", "b");`;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: process.env });
  assert.notEqual(await layer.current(), written, "another process's write moves the revision");
  assert.equal(await layer.derived("count", () => ++computed), 2, "a derived value is computed again after it");
});

test("a read scope checks the stamp once, so a token replaced inside it shows in the next scope", async (context) => {
  const base = await store(context);
  const layer = storeReads(base);
  await layer.current();
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/server/workflow/store-reads.mjs");
  const script = `const { storeReads } = await import(${JSON.stringify(new URL(`file://${dist}`).href)}); storeReads(${JSON.stringify(base)}).changed([]);`;
  const [inside, after] = await withStoreReadScope(async () => {
    const before = await layer.current();
    execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: process.env });
    return [before, await layer.current()];
  });
  assert.equal(after, inside, "one scope checks once");
  assert.notEqual(await layer.current(), inside, "the next call checks again");
});
