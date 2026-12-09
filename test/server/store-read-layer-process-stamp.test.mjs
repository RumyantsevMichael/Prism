import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Requirements: docs/requirements/store-read-performance.md §7, §8, §9.
// The store read layer hands each caller bytes of its own, answers current() after its check of the store's HEAD and write token,
// and moves its revision when another process replaces the write token, without moving it for a write of its own a second time.
// It never opens a HEAD that is a link, a special file, or too large to be Git's, and treats it as unknown, and it follows a .git file to the Git directory it names.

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

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" }).toString().trim();

// An unknown HEAD drops every entry at each check, so each check after the first moves the revision.
async function assertUnknownHead(layer) {
  assert.equal((await layer.file("a.json", 100)).bytes.toString("utf8"), "A");
  const first = await layer.current();
  const second = await layer.current();
  assert.notEqual(second, first, "an unknown HEAD moves the revision at each check");
  assert.equal((await layer.file("a.json", 100)).bytes.toString("utf8"), "A");
}

for (const kind of ["pipe", "link"]) {
  test(`a HEAD that is a ${kind} is never opened, so every read of the store answers at once`, { skip: process.platform === "win32" && "Windows makes neither pipes nor links here" }, async (context) => {
    const base = await store(context);
    await writeFile(path.join(base, "a.json"), "A");
    await mkdir(path.join(base, ".git"));
    const head = path.join(base, ".git", "HEAD");
    if (kind === "pipe") execFileSync("mkfifo", [head]);
    else await symlink("/dev/zero", head);
    await assertUnknownHead(storeReads(base));
  });
}

test("a HEAD too large to be Git's is never read and counts as unknown", async (context) => {
  const base = await store(context);
  await writeFile(path.join(base, "a.json"), "A");
  await mkdir(path.join(base, ".git"));
  await writeFile(path.join(base, ".git", "HEAD"), `ref: refs/heads/main${" ".repeat(8192)}\n`);
  await assertUnknownHead(storeReads(base));
});

test("in a store whose .git is a file, as in a worktree, a HEAD that moves drops the folders the layer checked", async (context) => {
  const root = await store(context);
  const main = path.join(root, "main");
  await mkdir(path.join(main, "d"), { recursive: true });
  git(main, "init", "-q", "-b", "main");
  await writeFile(path.join(main, "d", "f"), "1");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "one");
  const base = path.join(root, "worktree");
  git(main, "worktree", "add", "-q", "-b", "side", base);
  const layer = storeReads(base);
  assert.equal((await layer.file("d/f", 100)).bytes.toString("utf8"), "1");
  const folder = path.join(base, "d");
  layer.folders.folders.add(folder);
  const before = await layer.current();
  assert.equal(await layer.current(), before, "an unchanged worktree keeps its revision");
  await writeFile(path.join(base, "d", "f"), "2");
  git(base, "commit", "-q", "-am", "two");
  assert.notEqual(await layer.current(), before, "a commit in the worktree moves the revision");
  assert.equal(layer.folders.folders.has(folder), false, "the folder table no longer holds the changed folder");
  assert.equal((await layer.file("d/f", 100)).bytes.toString("utf8"), "2");
});
