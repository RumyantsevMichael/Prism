import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pause } from "./fixtures/wait.mjs";

// A registration that is a FIFO or a link to a device is unreadable: reading a store folder's registrations neither waits on it nor reads it without bound,
// and still reads every regular registration beside it.
const { readRegistrations } = await import("../../dist/server/review/workspaces.mjs");

const fifoMade = (target) => {
  try { execFileSync("mkfifo", [target], { stdio: "ignore" }); return true; } catch { return false; }
};
const linkMade = async (from, target) => {
  try { await symlink(from, target); return true; } catch { return false; }
};
// The read, or a failure once it has not answered within the limit.
const promptly = (promise, ms = 5000) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
};

async function storeWith(context) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "prism-registrations-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(path.join(folder, "repositories"));
  await writeFile(path.join(folder, "repositories", "ok.json"), JSON.stringify({ remotes: ["https://example.com/acme/ok.git"] }));
  return folder;
}

test("a FIFO registration is unreadable and holds up no read of the registrations", { skip: process.platform === "win32" && "Windows has no FIFO" }, async (context) => {
  const folder = await storeWith(context);
  if (!fifoMade(path.join(folder, "repositories", "wait.json"))) return context.skip("mkfifo is not available");
  const read = await promptly(readRegistrations(folder));
  assert.deepEqual([...read.unreadable], ["wait"]);
  assert.deepEqual([...read.remotes], [["ok", ["https://example.com/acme/ok.git"]]]);
  // A second read, as each Code request makes, answers the same.
  assert.deepEqual([...(await promptly(readRegistrations(folder))).unreadable], ["wait"]);
});

test("a registration linked to /dev/zero is unreadable and is never read", { skip: process.platform === "win32" && "Windows has no /dev/zero" }, async (context) => {
  const folder = await storeWith(context);
  const links = Array.from({ length: 16 }, (_, index) => `zero-${index}`);
  for (const name of links) {
    if (!(await linkMade("/dev/zero", path.join(folder, "repositories", `${name}.json`)))) return context.skip("symbolic links are not available");
  }
  const before = process.memoryUsage().rss;
  const read = await promptly(readRegistrations(folder));
  assert.deepEqual([...read.unreadable].sort(), [...links].sort());
  assert.deepEqual([...read.remotes], [["ok", ["https://example.com/acme/ok.git"]]]);
  // Sixteen reads of /dev/zero at once would take gigabytes; the process stays up and far below that.
  assert.ok(process.memoryUsage().rss - before < 64 * 1024 * 1024, "the reads did not grow the process by 64 MiB");
});

test("a link to a regular registration is unreadable, since the store's own reader never follows one", { skip: process.platform === "win32" && "links need privileges on Windows" }, async (context) => {
  const folder = await storeWith(context);
  if (!(await linkMade(path.join(folder, "repositories", "ok.json"), path.join(folder, "repositories", "alias.json")))) return context.skip("symbolic links are not available");
  const read = await promptly(readRegistrations(folder));
  assert.deepEqual([...read.unreadable], ["alias"]);
  assert.deepEqual([...read.remotes], [["ok", ["https://example.com/acme/ok.git"]]]);
});

test("a registration that reads empty while a store sync writes it is read again, and gives its remotes once written", async (context) => {
  const folder = await storeWith(context);
  const target = path.join(folder, "repositories", "late.json");
  await writeFile(target, "");
  const reading = promptly(readRegistrations(folder));
  await pause(50, "the first read takes well under 50 ms and a read again waits 100 ms, so the file is written in full between the two, which no event shows; on a slower machine the first read finds it whole");
  await writeFile(target, JSON.stringify({ remotes: ["https://example.com/acme/late.git"] }));
  const read = await reading;
  assert.deepEqual([...read.unreadable], []);
  assert.deepEqual([...read.remotes].sort(), [["late", ["https://example.com/acme/late.git"]], ["ok", ["https://example.com/acme/ok.git"]]]);
});

test("a registration that stays cut short is unreadable after the reads again", async (context) => {
  const folder = await storeWith(context);
  await writeFile(path.join(folder, "repositories", "cut.json"), "{\"remotes\": [");
  const read = await promptly(readRegistrations(folder));
  assert.deepEqual([...read.unreadable], ["cut"]);
  assert.deepEqual([...read.remotes], [["ok", ["https://example.com/acme/ok.git"]]]);
});
